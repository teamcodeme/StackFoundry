/**
 * Lowering: dialect-neutral syntax tree -> canonical IR, with name resolution and semantic validation.
 * Rule: every construct the parser accepted is either represented in the IR or reported as a diagnostic.
 */
import type {
  AnnotationNode, ConstraintNode, Dialect, EntityNode, FieldNode, Literal, MemberNode, Name, OptionNode, RelationshipNode,
  RelationshipSideNode, SchemaDocument, TypeRefNode,
} from './ast.js';
import type { Diagnostic, DiagnosticCode, SourceSpan } from './diagnostics.js';
import { GDL_TYPES, JDL_TYPES } from './scalar-types.js';
import type {
  Constraints, CrudAction, DefaultValue, EntityFeatures, EnumDef, Field, FieldType, Relationship, RelationshipKind, ScalarKind, SchemaIR,
} from './ir.js';

export const MAX_OBJECT_DEPTH = 8;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CRUD: readonly CrudAction[] = ['read', 'create', 'update', 'delete'];
const RELATIONSHIP_KINDS: readonly RelationshipKind[] = ['OneToOne', 'OneToMany', 'ManyToOne', 'ManyToMany'];

const NUMERIC: ReadonlySet<ScalarKind> = new Set(['integer', 'long', 'float', 'double', 'decimal']);
const INTEGRAL: ReadonlySet<ScalarKind> = new Set(['integer', 'long']);
const BINARY: ReadonlySet<ScalarKind> = new Set(['blob', 'imageBlob', 'text']);

/** Shared table for entity annotations (`@Audited`), JDL options (`dto * with mapstruct`) and GDL directives (`softDelete *`). */
type Setting =
  | { readonly kind: 'flag'; readonly apply: (e: MutableEntity) => void }
  | { readonly kind: 'value'; readonly values: readonly string[]; readonly apply: (e: MutableEntity, v: string) => void }
  | { readonly kind: 'ignored'; readonly takesValue: boolean; readonly reason: string }
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'open' };

const flag = (apply: (e: MutableEntity) => void): Setting => ({ kind: 'flag', apply });
const feature = (key: keyof EntityFeatures) => flag(e => { (e.features as Record<string, unknown>)[key] = true; });

export const SETTINGS: Readonly<Record<string, Setting>> = {
  // GDL native
  document: flag(e => { e.storage = 'document'; }),
  isdocument: flag(e => { e.storage = 'document'; }),
  embed: flag(e => { e.embedded = true; }),
  searchable: feature('searchable'),
  federated: feature('federated'),
  audited: feature('audited'),
  draftable: feature('draftable'),
  softdelete: feature('softDelete'),
  trackviews: feature('trackViews'),
  archivestatus: feature('archiveStatus'),
  archived: feature('archiveStatus'),
  activestatus: feature('activeStatus'),
  isactive: feature('activeStatus'),
  delete: feature('markedForDeletion'),
  open: { kind: 'open' },
  // JDL native
  embedded: flag(e => { e.embedded = true; }),
  readonly: feature('readOnly'),
  filter: feature('filterable'),
  skipclient: feature('skipClient'),
  skipserver: feature('skipServer'),
  search: { kind: 'value', values: ['elasticsearch'], apply: e => { e.features.searchable = true; } },
  paginate: { kind: 'value', values: ['pagination', 'infinite-scroll'], apply: (e, v) => { e.features.pagination = v as 'pagination'; } },
  pagination: { kind: 'value', values: ['pagination', 'infinite-scroll'], apply: (e, v) => { e.features.pagination = v as 'pagination'; } },
  dto: { kind: 'value', values: ['mapstruct'], apply: e => { e.features.dto = 'mapstruct'; } },
  service: { kind: 'value', values: ['serviceClass', 'serviceImpl'], apply: (e, v) => { e.features.service = v as 'serviceImpl'; } },
  nofluentmethod: { kind: 'ignored', takesValue: false, reason: 'Java-specific (JHipster fluent setters)' },
  angularsuffix: { kind: 'ignored', takesValue: true, reason: 'JHipster Angular naming option' },
  clientrootfolder: { kind: 'ignored', takesValue: true, reason: 'JHipster client folder option' },
  changelogdate: { kind: 'ignored', takesValue: true, reason: 'JHipster Liquibase changelog option' },
  microservice: { kind: 'unsupported', reason: 'microservice assignment arrives with Phase 5 (microservices and infrastructure)' },
  // Stackestra extension (both dialects)
  tenancy: { kind: 'value', values: ['tenant', 'global', 'system'], apply: (e, v) => { e.tenancy = v as 'tenant'; } },
};

interface MutableEntity {
  node: EntityNode;
  dialect: Dialect;
  storage: 'relational' | 'document';
  embedded: boolean;
  tenancy: 'inherit' | 'tenant' | 'global' | 'system';
  publicActions: Set<CrudAction>;
  features: EntityFeatures;
  fields: Field[];
}

export interface LowerResult {
  readonly ir?: SchemaIR;
  readonly diagnostics: readonly Diagnostic[];
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const goDuckPlural = (s: string) => (s.endsWith('y') ? `${s.slice(0, -1)}ies` : s.endsWith('s') ? s : `${s}s`);

export function lower(docs: readonly SchemaDocument[]): LowerResult {
  const diagnostics: Diagnostic[] = [];
  const report = (code: DiagnosticCode, message: string, span?: SourceSpan, hint?: string, severity: 'error' | 'warning' = 'error') => {
    diagnostics.push({ code, severity, message, ...(span ? { span } : {}), ...(hint ? { hint } : {}) });
  };
  const checkName = (name: Name, what: string): boolean => {
    if (IDENTIFIER.test(name.text)) return true;
    report('NK3011', `Invalid ${what} name '${name.text}'; use letters, digits and underscores, starting with a letter.`, name.span);
    return false;
  };

  // 1. Enums
  const enums = new Map<string, EnumDef>();
  const enumKeys = new Map<string, string>(); // lower-case -> declared
  for (const doc of docs) {
    for (const en of doc.enums) {
      if (!checkName(en.name, 'enum')) continue;
      const key = en.name.text.toLowerCase();
      if (enumKeys.has(key)) {
        report('NK3002', `Enum '${en.name.text}' is declared more than once (names are compared case-insensitively).`, en.name.span);
        continue;
      }
      const seen = new Set<string>();
      const values: { name: string; value?: string; doc?: string }[] = [];
      for (const v of en.values) {
        if (!checkName(v.name, 'enum value')) continue;
        if (seen.has(v.name.text)) { report('NK3010', `Enum value '${v.name.text}' is repeated in '${en.name.text}'.`, v.name.span); continue; }
        seen.add(v.name.text);
        const value = v.value === undefined ? undefined : v.value.kind === 'boolean' ? String(v.value.value) : v.value.value;
        values.push({ name: v.name.text, ...(value !== undefined ? { value } : {}), ...(v.doc ? { doc: v.doc } : {}) });
      }
      if (values.length === 0) { report('NK3013', `Enum '${en.name.text}' has no values.`, en.name.span); continue; }
      enumKeys.set(key, en.name.text);
      enums.set(en.name.text, { name: en.name.text, values, ...(en.doc ? { doc: en.doc } : {}), span: en.span });
    }
  }

  // 2. Entities (names)
  const entities = new Map<string, MutableEntity>();
  const entityKeys = new Map<string, string>();
  for (const doc of docs) {
    for (const node of doc.entities) {
      if (!checkName(node.name, 'entity')) continue;
      const key = node.name.text.toLowerCase();
      if (entityKeys.has(key)) {
        report('NK3001', `Entity '${node.name.text}' is declared more than once (names are compared case-insensitively).`, node.name.span);
        continue;
      }
      if (enumKeys.has(key)) {
        report('NK3003', `'${node.name.text}' is declared both as an entity and as an enum.`, node.name.span);
        continue;
      }
      if (node.tableName && !TABLE_NAME.test(node.tableName.text)) {
        report('NK3011', `Invalid table name '${node.tableName.text}'.`, node.tableName.span);
      }
      entityKeys.set(key, node.name.text);
      entities.set(node.name.text, {
        node, dialect: doc.dialect, storage: 'relational', embedded: false, tenancy: 'inherit', publicActions: new Set(), features: {}, fields: [],
      });
    }
  }

  // 3. Settings from annotations, options and directives
  const applySetting = (entity: MutableEntity, rawName: Name, value: Name | Literal | undefined, extraArgs: number, actions: readonly Name[]) => {
    const key = rawName.text.toLowerCase();
    const setting = SETTINGS[key];
    if (!setting) {
      report('NK4002', `Unknown annotation, option or directive '${rawName.text}'.`, rawName.span, 'see docs/language/compatibility-matrix.md for the supported list');
      return;
    }
    const valueText = value === undefined ? undefined : 'text' in value ? value.text : String(value.value);
    const valueSpan = value?.span ?? rawName.span;
    if (extraArgs > 0) { report('NK3013', `'${rawName.text}' takes at most one argument.`, rawName.span); return; }
    if (setting.kind !== 'open' && actions.length > 0) { report('NK3013', `'${rawName.text}' does not take per-entity arguments.`, actions[0]!.span); return; }
    switch (setting.kind) {
      case 'flag':
        if (valueText !== undefined) { report('NK3013', `'${rawName.text}' does not take a value.`, valueSpan); return; }
        setting.apply(entity);
        return;
      case 'value':
        if (valueText === undefined || !setting.values.includes(valueText)) {
          report('NK3013', `'${rawName.text}' expects one of: ${setting.values.join(', ')}.`, valueSpan);
          return;
        }
        setting.apply(entity, valueText);
        return;
      case 'ignored':
        report('NK4101', `'${rawName.text}' is accepted but ignored: ${setting.reason}.`, rawName.span, undefined, 'warning');
        return;
      case 'unsupported':
        report('NK4001', `'${rawName.text}' is not supported yet: ${setting.reason}.`, rawName.span);
        return;
      case 'open': {
        if (valueText !== undefined) { report('NK3013', `'open' takes actions in parentheses, e.g. open Car(read).`, valueSpan); return; }
        // `open Staff(none)` (go-duck sample): explicitly no public actions.
        if (actions.length === 1 && actions[0]!.text.toLowerCase() === 'none') return;
        const list = actions.length === 0 ? CRUD : actions.map(a => a.text.toLowerCase());
        for (let i = 0; i < list.length; i++) {
          const action = list[i] as CrudAction;
          if (!CRUD.includes(action)) { report('NK3013', `Unknown action '${list[i]}'; expected read, create, update, delete or none.`, actions[i]?.span ?? rawName.span, list[i] === 'list' ? "go-duck silently ignores 'list'; 'read' already covers listing" : undefined); continue; }
          entity.publicActions.add(action);
        }
      }
    }
  };

  for (const entity of entities.values()) {
    for (const a of entity.node.annotations) applyAnnotation(entity, a);
  }
  function applyAnnotation(entity: MutableEntity, a: AnnotationNode) {
    if (a.name.text.toLowerCase() === 'open') {
      const actions = a.args.map(l => ({ text: String(l.value), span: l.span }));
      applySetting(entity, a.name, undefined, 0, actions);
      return;
    }
    applySetting(entity, a.name, a.args[0], Math.max(0, a.args.length - 1), []);
  }

  const resolveEntity = (name: Name): MutableEntity | undefined => {
    const exact = entities.get(name.text);
    if (exact) return exact;
    const ci = entityKeys.get(name.text.toLowerCase());
    report('NK3009', `Unknown entity '${name.text}'.`, name.span, ci ? `did you mean '${ci}'?` : undefined);
    return undefined;
  };

  for (const doc of docs) {
    for (const opt of doc.options) applyOption(opt);
    for (const block of doc.unsupported) {
      report('NK4001', `'${block.keyword.text}' blocks are not supported yet; the block was not compiled.`, block.span, 'application and deployment config arrive with the config schema in a later Phase 1 step');
    }
  }
  function applyOption(opt: OptionNode) {
    if (!SETTINGS[opt.name.text.toLowerCase()]) {
      report('NK4002', `Unknown option or directive '${opt.name.text}'.`, opt.name.span, 'see docs/language/compatibility-matrix.md for the supported list');
      return;
    }
    const excluded = new Set<string>();
    for (const ex of opt.excepts) if (resolveEntity(ex)) excluded.add(ex.text);
    const targets: { entity: MutableEntity; actions: readonly Name[] }[] = [];
    for (const item of opt.targets) {
      if (item.name.text === '*' || item.name.text.toLowerCase() === 'all') {
        if (item.args.length > 0) { report('NK3013', 'A wildcard target cannot take arguments.', item.span); continue; }
        for (const e of entities.values()) targets.push({ entity: e, actions: [] });
      } else {
        const e = resolveEntity(item.name);
        if (e) targets.push({ entity: e, actions: item.args });
      }
    }
    const done = new Set<string>();
    for (const { entity, actions } of targets) {
      const key = entity.node.name.text;
      if (excluded.has(key)) continue;
      if (done.has(key) && actions.length === 0) continue;
      done.add(key);
      applySetting(entity, opt.name, opt.value, 0, actions);
    }
  }

  // 4. Fields
  const lowerType = (entity: MutableEntity, t: TypeRefNode, dialect: Dialect): FieldType | undefined => {
    if (t.element) {
      if (t.name.text.toLowerCase() !== 'list') { report('NK3005', `'${t.name.text}' does not take a type argument; only List(...) / [ ... ] does.`, t.span); return undefined; }
      const element = lowerType(entity, t.element, dialect);
      return element ? { kind: 'list', element } : undefined;
    }
    const text = t.name.text;
    const scalar = dialect === 'jdl' ? JDL_TYPES[text] : GDL_TYPES[text.toLowerCase()];
    if (scalar) {
      if (t.size !== undefined) {
        if (scalar === 'integer') {
          if (t.size === 64) return { kind: 'scalar', scalar: 'long' };
          if (t.size !== 32) { report('NK3007', `int(${t.size}) is not supported; use int(32) or int(64)/long.`, t.span); return undefined; }
        } else if (scalar !== 'string') {
          report('NK3006', `Type '${text}' does not take a size.`, t.span);
          return undefined;
        } else if (t.size < 1) {
          report('NK3007', 'String size must be at least 1.', t.span);
          return undefined;
        }
      }
      return { kind: 'scalar', scalar };
    }
    const enumName = enums.has(text) ? text : dialect === 'gdl' ? enumKeys.get(text.toLowerCase()) : undefined;
    if (enumName && enums.has(enumName)) {
      if (t.size !== undefined) { report('NK3006', `Enum type '${text}' does not take a size.`, t.span); return undefined; }
      return { kind: 'enum', enum: enumName };
    }
    if (entities.has(text) || entityKeys.has(text.toLowerCase())) {
      report('NK3014', `Entity '${text}' cannot be used as a field type.`, t.span, 'declare a relationship instead');
      return undefined;
    }
    const known = dialect === 'jdl' ? Object.keys(JDL_TYPES).find(k => k.toLowerCase() === text.toLowerCase()) : undefined;
    const enumCi = enumKeys.get(text.toLowerCase());
    report('NK3005', `Unknown type '${text}'.`, t.span, known ? `JDL types are case-sensitive; did you mean '${known}'?` : enumCi ? `did you mean enum '${enumCi}'?` : undefined);
    return undefined;
  };

  const lowerMembers = (entity: MutableEntity, members: readonly MemberNode[], depth: number): Field[] => {
    const out: Field[] = [];
    const names = new Set<string>();
    for (const m of members) {
      if (!checkName(m.name, 'field')) continue;
      if (depth === 0 && m.name.text.toLowerCase() === 'id') {
        report('NK3011', `'id' is implicit and cannot be declared as a field.`, m.name.span);
        continue;
      }
      const key = m.name.text.toLowerCase();
      if (names.has(key)) { report('NK3004', `Field '${m.name.text}' is declared more than once in '${entity.node.name.text}'.`, m.name.span); continue; }
      names.add(key);
      if (m.kind === 'object') {
        if (depth + 1 > MAX_OBJECT_DEPTH) { report('NK3015', `Nested objects are limited to ${MAX_OBJECT_DEPTH} levels.`, m.name.span); continue; }
        const fields = lowerMembers(entity, m.members, depth + 1);
        out.push({ name: m.name.text, type: { kind: 'object', fields }, required: false, unique: false, version: false, constraints: {}, ...(m.doc ? { doc: m.doc } : {}), span: m.span });
        continue;
      }
      const f = lowerField(entity, m);
      if (f) out.push(f);
    }
    return out;
  };

  const lowerField = (entity: MutableEntity, node: FieldNode): Field | undefined => {
    let m = node;
    if (m.order === 'unclear') {
      report('NK3005', `Cannot tell the field name from the type in '${m.type.name.text} ${m.name.text}'.`, m.span, 'write the type first, e.g. string(50) name');
      return undefined;
    }
    if (m.order === 'ambiguous') {
      // `Status status` vs `status Status`: both words are plain names, so let declared enums decide.
      const isEnum = (t: string) => enums.has(t) || enumKeys.has(t.toLowerCase());
      if (!isEnum(m.type.name.text) && isEnum(m.name.text)) {
        m = { ...m, name: { text: m.type.name.text, span: m.type.name.span }, type: { name: m.name, span: m.name.span } };
      }
    }
    const type = lowerType(entity, m.type, entity.dialect);
    if (!type) return undefined;
    const constraints: Record<string, unknown> = {};
    let required = false;
    let unique = false;
    let version = false;
    let def: DefaultValue | undefined;
    const scalar = type.kind === 'scalar' ? type.scalar : undefined;
    if (scalar === 'string' && m.type.size !== undefined) constraints.maxLength = m.type.size;
    const seen = new Set<string>();
    for (const c of m.constraints) {
      if (seen.has(c.name)) { report('NK3007', `'${c.name}' is declared more than once on '${m.name.text}'.`, c.span); continue; }
      seen.add(c.name);
      switch (c.name) {
        case 'required': required = true; break;
        case 'unique':
          if (type.kind === 'list' || type.kind === 'object' || scalar === 'json' || scalar === 'blob' || scalar === 'imageBlob') {
            report('NK3006', `'unique' is not supported on this field type.`, c.span);
          } else unique = true;
          break;
        case 'minlength': case 'maxlength': {
          if (scalar !== 'string' && scalar !== 'text') { report('NK3006', `'${c.name}' applies only to string fields.`, c.span); break; }
          const n = intArg(c, c.name === 'maxlength' ? 1 : 0);
          const key = c.name === 'minlength' ? 'minLength' : 'maxLength';
          if (n !== undefined && constraints[key] !== undefined && constraints[key] !== n) {
            report('NK3007', `maxlength(${n}) contradicts the declared size string(${String(constraints[key])}).`, c.span);
          } else if (n !== undefined) constraints[key] = n;
          break;
        }
        case 'minbytes': case 'maxbytes': {
          if (!scalar || !BINARY.has(scalar)) { report('NK3006', `'${c.name}' applies only to blob fields.`, c.span); break; }
          const n = intArg(c, c.name === 'maxbytes' ? 1 : 0);
          if (n !== undefined) constraints[c.name === 'minbytes' ? 'minBytes' : 'maxBytes'] = n;
          break;
        }
        case 'min': case 'max': {
          if (!scalar || !NUMERIC.has(scalar)) { report('NK3006', `'${c.name}' applies only to numeric fields.`, c.span); break; }
          if (c.arg?.kind !== 'number' || (INTEGRAL.has(scalar) && c.arg.value.includes('.'))) { report('NK3007', `'${c.name}' needs a ${INTEGRAL.has(scalar) ? 'whole' : ''} number.`, c.span); break; }
          constraints[c.name] = c.arg.value;
          break;
        }
        case 'pattern':
          if (scalar !== 'string') { report('NK3006', `'pattern' applies only to String fields.`, c.span); break; }
          if (c.arg?.kind !== 'regex' && c.arg?.kind !== 'string') { report('NK3007', `'pattern' needs a regular expression, e.g. pattern(/^[A-Z]+$/).`, c.span); break; }
          try { new RegExp(c.arg.value, 'u'); } catch { report('NK3007', `'pattern' is not a valid regular expression.`, c.span); break; }
          constraints.pattern = c.arg.value;
          break;
        case 'default':
          def = defaultFor(type, c);
          break;
        default:
          report('NK4002', `Unknown validation '${c.name}'.`, c.span);
      }
    }
    for (const a of m.annotations) {
      if (a.name.text.toLowerCase() === 'version' && a.args.length === 0) {
        if (!scalar || !INTEGRAL.has(scalar)) report('NK3006', `@Version needs an integer or long field.`, a.span);
        else version = true;
      } else {
        report('NK4002', `Unknown field annotation '@${a.name.text}'.`, a.span);
      }
    }
    if (constraints.minLength !== undefined && constraints.maxLength !== undefined && (constraints.minLength as number) > (constraints.maxLength as number)) {
      report('NK3007', `minlength is greater than maxlength on '${m.name.text}'.`, m.span);
    }
    if (constraints.min !== undefined && constraints.max !== undefined && Number(constraints.min) > Number(constraints.max)) {
      report('NK3007', `min is greater than max on '${m.name.text}'.`, m.span);
    }
    if (constraints.minBytes !== undefined && constraints.maxBytes !== undefined && (constraints.minBytes as number) > (constraints.maxBytes as number)) {
      report('NK3007', `minbytes is greater than maxbytes on '${m.name.text}'.`, m.span);
    }
    return {
      name: m.name.text, type, required, unique, version, constraints: constraints as Constraints,
      ...(def ? { default: def } : {}), ...(m.doc ? { doc: m.doc } : {}), span: m.span,
    };
  };

  function intArg(c: ConstraintNode, min: number): number | undefined {
    if (c.arg?.kind !== 'number' || !/^\d+$/.test(c.arg.value) || Number(c.arg.value) < min || !Number.isSafeInteger(Number(c.arg.value))) {
      report('NK3007', `'${c.name}' needs a whole number of at least ${min}.`, c.span);
      return undefined;
    }
    return Number(c.arg.value);
  }

  function dialectOf(c: ConstraintNode): Dialect {
    return docs.find(d => d.file === c.span.file)?.dialect ?? 'gdl';
  }

  function defaultFor(type: FieldType, c: ConstraintNode): DefaultValue | undefined {
    const arg = c.arg;
    if (!arg) return undefined;
    const bad = (why: string) => { report('NK3008', `Default value does not match the field type: ${why}.`, arg.span); return undefined; };
    if (type.kind === 'enum') {
      const value = arg.kind === 'identifier' || arg.kind === 'string' ? arg.value : undefined;
      const en = enums.get(type.enum);
      if (!value || !en?.values.some(v => v.name === value)) return bad(`expected a value of enum ${type.enum}`);
      return { kind: 'enum', value };
    }
    if (type.kind !== 'scalar') return bad('lists and objects cannot have defaults');
    const s = type.scalar;
    if (s === 'string' || s === 'text') {
      if (arg.kind === 'string') return { kind: 'string', value: arg.value };
      report('NK3008', 'Default value does not match the field type: expected a quoted string.', arg.span, `write default="${arg.kind === 'boolean' ? String(arg.value) : arg.value}"`);
      return undefined;
    }
    if (s === 'boolean') {
      if (arg.kind === 'boolean') return { kind: 'boolean', value: arg.value };
      // go-duck samples write TRUE/FALSE; GDL keywords are case-insensitive.
      if (dialectOf(c) === 'gdl' && arg.kind === 'identifier' && /^(true|false)$/i.test(arg.value)) return { kind: 'boolean', value: arg.value.toLowerCase() === 'true' };
      return bad('expected true or false');
    }
    if (NUMERIC.has(s)) {
      if (arg.kind !== 'number') return bad('expected a number');
      if (INTEGRAL.has(s) && arg.value.includes('.')) return bad('expected a whole number');
      return { kind: 'number', value: arg.value };
    }
    return bad(`defaults are not supported for ${s} fields yet`);
  }

  for (const entity of entities.values()) {
    entity.fields = lowerMembers(entity, entity.node.members, 0);
    const hasObject = entity.fields.some(f => f.type.kind === 'object');
    if (hasObject && entity.storage !== 'document' && !entity.embedded) {
      const obj = entity.node.members.find(m => m.kind === 'object');
      report('NK3012', `Nested object fields need a document entity ('${entity.node.name.text}' is relational).`, obj?.span ?? entity.node.name.span, 'add @Document, or use a json field');
    }
    if (entity.embedded && entity.publicActions.size > 0) {
      report('NK3012', `Embedded entity '${entity.node.name.text}' has no API of its own, so it cannot be 'open'.`, entity.node.name.span);
    }
  }

  // 5. Relationships
  const relationships: Relationship[] = [];
  const navNames = new Map<string, Map<string, SourceSpan>>(); // entity -> nav field (lower) -> span
  for (const doc of docs) {
    for (const r of doc.relationships) {
      const rel = lowerRelationship(r, doc.dialect);
      if (rel) relationships.push(rel);
    }
  }
  function claim(entity: MutableEntity, field: string, span: SourceSpan): boolean {
    const own = entity.fields.some(f => f.name.toLowerCase() === field.toLowerCase());
    const map = navNames.get(entity.node.name.text) ?? new Map<string, SourceSpan>();
    navNames.set(entity.node.name.text, map);
    if (own || map.has(field.toLowerCase())) {
      report('NK3004', `'${entity.node.name.text}' already has a field or relationship named '${field}'.`, span);
      return false;
    }
    map.set(field.toLowerCase(), span);
    return true;
  }
  function lowerRelationship(r: RelationshipNode, dialect: Dialect): Relationship | undefined {
    const kind = RELATIONSHIP_KINDS.find(k => k === r.kind.text);
    if (!kind) {
      const ci = RELATIONSHIP_KINDS.find(k => k.toLowerCase() === r.kind.text.toLowerCase());
      report('NK4001', `Unknown relationship type '${r.kind.text}'.`, r.kind.span, ci ? `did you mean '${ci}'?` : 'use OneToOne, OneToMany, ManyToOne or ManyToMany');
      return undefined;
    }
    if (r.withOption) {
      report('NK4001', `Relationship option 'with ${r.withOption.text}' is not supported yet.`, r.withOption.span);
      return undefined;
    }
    const from = resolveEntity(r.from.entity);
    const to = resolveEntity(r.to.entity);
    if (!from || !to) return undefined;
    const many = (k: RelationshipKind, side: 'from' | 'to') => (side === 'from' ? k === 'OneToMany' || k === 'ManyToMany' : k === 'ManyToOne' || k === 'ManyToMany');
    const defaultName = (side: 'from' | 'to'): string | undefined => {
      const other = side === 'from' ? to.node.name.text : from.node.name.text;
      if (dialect === 'jdl') return side === 'from' ? lowerFirst(other) : undefined;
      const base = lowerFirst(other);
      return many(kind, side) ? goDuckPlural(base) : base;
    };
    const end = (side: RelationshipSideNode, entity: MutableEntity, other: MutableEntity, which: 'from' | 'to') => {
      if (side.field && !checkName(side.field, 'relationship field')) return undefined;
      const field = side.field?.text ?? defaultName(which);
      if (field !== undefined && !claim(entity, field, side.field?.span ?? side.span)) return undefined;
      if (side.displayField) {
        if (!other.fields.some(f => f.name === side.displayField!.text)) {
          report('NK3016', `'${other.node.name.text}' has no field '${side.displayField.text}' to display.`, side.displayField.span);
          return undefined;
        }
      }
      const required = side.required || (which === 'from' && r.trailingRequired);
      return { entity: entity.node.name.text, ...(field ? { field } : {}), ...(side.displayField ? { displayField: side.displayField.text } : {}), required };
    };
    const fromEnd = end(r.from, from, to, 'from');
    const toEnd = end(r.to, to, from, 'to');
    if (!fromEnd || !toEnd) return undefined;
    return { kind, from: fromEnd, to: toEnd, ...(r.doc ? { doc: r.doc } : {}), span: r.span };
  }

  if (diagnostics.some(d => d.severity === 'error')) return { diagnostics };

  const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const ir: SchemaIR = {
    irVersion: 1,
    sources: docs.map(d => ({ file: d.file, dialect: d.dialect })),
    enums: [...enums.values()].sort(byName),
    entities: [...entities.values()].map(e => ({
      name: e.node.name.text,
      ...(e.node.tableName ? { tableName: e.node.tableName.text } : {}),
      storage: e.storage,
      embedded: e.embedded,
      tenancy: e.tenancy,
      publicActions: CRUD.filter(a => e.publicActions.has(a)),
      features: sortKeys(e.features),
      fields: e.fields,
      ...(e.node.doc ? { doc: e.node.doc } : {}),
      span: e.node.span,
    })).sort(byName),
    relationships: relationships.sort((a, b) => {
      const ka = `${a.from.entity}\u0000${a.from.field ?? ''}\u0000${a.to.entity}\u0000${a.to.field ?? ''}\u0000${a.kind}`;
      const kb = `${b.from.entity}\u0000${b.from.field ?? ''}\u0000${b.to.entity}\u0000${b.to.field ?? ''}\u0000${b.kind}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    }),
  };
  return { ir, diagnostics };
}

function sortKeys<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))) as T;
}
