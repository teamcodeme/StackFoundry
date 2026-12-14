/**
 * IR -> JDL / GDL text (`stackfoundry convert`). Loss-aware: whatever the target dialect cannot express, even with
 * StackFoundry extensions, is reported as NK6001 and the conversion fails unless `allowLoss` is set. Constructs that
 * need a StackFoundry extension are reported once each as NK6002 warnings, because JHipster or go-duck will not
 * read them.
 */
import type { Dialect } from '../parser/ast.js';
import type { Diagnostic, SourceSpan } from '../validator/diagnostics.js';
import { GDL_TYPES } from '../ir/scalar-types.js';
import type { ConfigValue, DefaultValue, Entity, Field, FieldType, Relationship, SchemaIR } from '../ir/schema.js';

export interface EmitOptions {
  readonly allowLoss?: boolean;
  /** First line comment; omitted when empty. */
  readonly header?: string;
}

export type EmitResult =
  | { readonly ok: true; readonly text: string; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

const JDL_SCALAR: Record<string, string> = {
  string: 'String', text: 'TextBlob', integer: 'Integer', long: 'Long', float: 'Float', double: 'Double', decimal: 'BigDecimal',
  boolean: 'Boolean', date: 'LocalDate', time: 'LocalTime', instant: 'Instant', zonedDateTime: 'ZonedDateTime',
  duration: 'Duration', uuid: 'UUID', json: 'Json', blob: 'Blob', imageBlob: 'ImageBlob',
};
const GDL_SCALAR: Record<string, string> = {
  string: 'string', text: 'text', integer: 'int', long: 'long', float: 'float', double: 'double', decimal: 'bigdecimal',
  boolean: 'bool', date: 'date', time: 'time', instant: 'datetime', zonedDateTime: 'zoneddatetime', duration: 'duration',
  uuid: 'uuid', json: 'jsonb', blob: 'blob', imageBlob: 'imageblob',
};

/** Entity settings: [IR key, JDL spelling, GDL spelling, native dialect]. */
const FLAG_SETTINGS: readonly [keyof Entity['features'], string, string, Dialect][] = [
  ['audited', '@Audited', '@Audited', 'gdl'],
  ['federated', '@Federated', '@Federated', 'gdl'],
  ['draftable', '@Draftable', '@Draftable', 'gdl'],
  ['softDelete', '@SoftDelete', '@SoftDelete', 'gdl'],
  ['trackViews', '@TrackViews', '@TrackViews', 'gdl'],
  ['archiveStatus', '@ArchiveStatus', '@ArchiveStatus', 'gdl'],
  ['activeStatus', '@ActiveStatus', '@ActiveStatus', 'gdl'],
  ['markedForDeletion', '@Delete', '@Delete', 'gdl'],
  ['readOnly', '@readOnly', '@readOnly', 'jdl'],
  ['filterable', '@filter', '@filter', 'jdl'],
  ['skipClient', '@skipClient', '@skipClient', 'jdl'],
  ['skipServer', '@skipServer', '@skipServer', 'jdl'],
];

export function emitSchema(ir: SchemaIR, target: Dialect, options: EmitOptions = {}): EmitResult {
  const diagnostics: Diagnostic[] = [];
  const extensions = new Set<string>();
  const lose = (what: string, span?: SourceSpan, whenAllowed = 'it was left out') => {
    diagnostics.push({ code: 'NK6001', severity: options.allowLoss ? 'warning' : 'error', message: `${target.toUpperCase()} cannot express ${what}${options.allowLoss ? `; ${whenAllowed}` : ''}.`, ...(span ? { span } : {}) });
  };
  const ext = (spelling: string) => {
    const what = spelling.split('(')[0]!;
    if (extensions.has(what)) return;
    extensions.add(what);
    diagnostics.push({ code: 'NK6002', severity: 'warning', message: `Output uses the StackFoundry extension ${what}; ${target === 'jdl' ? 'JHipster' : 'go-duck'} will not accept it.` });
  };
  const nativeOrExt = (native: Dialect, spelling: string) => { if (native !== target) ext(spelling); return spelling; };

  const lines: string[] = [];
  if (options.header) lines.push(`// ${options.header}`, '');

  for (const en of ir.enums) {
    pushDoc(lines, en.doc, '');
    const values = en.values.map(v => `${v.name}${v.value !== undefined ? ` (${literal(v.value)})` : ''}`);
    if (target === 'gdl' && en.values.some(v => v.value !== undefined)) ext('enum values with custom values');
    lines.push(`enum ${en.name} {`, ...values.map((v, i) => `  ${v}${i < values.length - 1 ? ',' : ''}`), '}', '');
  }

  for (const e of ir.entities) {
    const annotations: string[] = [];
    if (e.storage === 'document') annotations.push(nativeOrExt('gdl', '@Document'));
    if (e.embedded) annotations.push(target === 'jdl' ? '@embedded' : '@Embed');
    if (e.tenancy !== 'inherit') { ext('@tenancy'); annotations.push(`@tenancy(${e.tenancy})`); }
    if (e.features.searchable) annotations.push(target === 'jdl' ? '@search(elasticsearch)' : '@Searchable');
    for (const [key, jdl, gdl, native] of FLAG_SETTINGS) if (e.features[key]) annotations.push(nativeOrExt(native, target === 'jdl' ? jdl : gdl));
    if (e.features.pagination) annotations.push(nativeOrExt('jdl', `@paginate(${e.features.pagination})`));
    if (e.features.dto) annotations.push(nativeOrExt('jdl', `@dto(${e.features.dto})`));
    if (e.features.service) annotations.push(nativeOrExt('jdl', `@service(${e.features.service})`));
    if (e.publicActions.length && target === 'jdl') { ext('@open'); annotations.push(`@open(${e.publicActions.join(', ')})`); }

    pushDoc(lines, e.doc, '');
    for (const a of annotations) lines.push(a);
    let head = `entity ${e.name}`;
    if (e.tableName) {
      if (target === 'jdl') head += ` (${e.tableName})`;
      else lose(`the table name '${e.tableName}' of '${e.name}'`, e.span);
    }
    if (target === 'jdl' && e.fields.length === 0) { lines.push(head, ''); continue; }
    lines.push(`${head} {`);
    emitFields(e.fields, '  ', e.name);
    lines.push('}', '');
  }

  function emitFields(fields: readonly Field[], indent: string, owner: string) {
    for (const f of fields) {
      pushDoc(lines, f.doc, indent);
      if (f.type.kind === 'object') {
        if (target === 'jdl') { lose(`the nested object field '${owner}.${f.name}'`, f.span); continue; }
        lines.push(`${indent}${f.name} {`);
        emitFields(f.type.fields, `${indent}  `, `${owner}.${f.name}`);
        lines.push(`${indent}}`);
        continue;
      }
      if (target === 'gdl' && f.type.kind === 'enum' && GDL_TYPES[f.name.toLowerCase()] !== undefined) {
        lose(`the field '${owner}.${f.name}': its name is a GDL type keyword and would be read as the type`, f.span);
        continue;
      }
      const type = typeText(f.type, f, owner);
      if (type === undefined) continue;
      const parts: string[] = [];
      if (f.required) parts.push('required');
      if (f.unique) parts.push('unique');
      const c = f.constraints;
      const sized = target === 'gdl' && f.type.kind === 'scalar' && f.type.scalar === 'string' && c.maxLength !== undefined;
      const validation = (text: string) => { if (target === 'gdl') ext('JDL-style validations in GDL'); parts.push(text); };
      if (c.minLength !== undefined) validation(`minlength(${c.minLength})`);
      if (c.maxLength !== undefined && !sized) validation(`maxlength(${c.maxLength})`);
      if (c.min !== undefined) validation(`min(${c.min})`);
      if (c.max !== undefined) validation(`max(${c.max})`);
      if (c.minBytes !== undefined) validation(`minbytes(${c.minBytes})`);
      if (c.maxBytes !== undefined) validation(`maxbytes(${c.maxBytes})`);
      if (c.pattern !== undefined) validation(target === 'jdl' && !c.pattern.includes('/') ? `pattern(/${c.pattern}/)` : `pattern(${quote(c.pattern)})`);
      if (f.default) {
        if (target === 'jdl') lose(`the default value of '${owner}.${f.name}'`, f.span);
        else parts.push(`default=${defaultText(f.default)}`);
      }
      const annotation = f.version ? (target === 'jdl' ? (ext('@Version on JDL fields'), '@Version ') : '@Version ') : '';
      const body = target === 'jdl' ? `${f.name} ${type}` : `${type} ${f.name}`;
      lines.push(`${indent}${annotation}${body}${parts.length ? ` ${parts.join(' ')}` : ''}`);
    }
  }

  function typeText(t: FieldType, f: Field, owner: string): string | undefined {
    if (t.kind === 'enum') return t.enum;
    if (t.kind === 'list') {
      if (target === 'jdl') { lose(`the list field '${owner}.${f.name}'`, f.span); return undefined; }
      const inner = typeText(t.element, f, owner);
      return inner === undefined ? undefined : `[${inner}]`;
    }
    if (t.kind === 'object') { lose(`the nested object in '${owner}.${f.name}'`, f.span); return undefined; }
    if (target === 'jdl') {
      if (t.scalar === 'json' || t.scalar === 'time') ext(JDL_SCALAR[t.scalar]!);
      return JDL_SCALAR[t.scalar];
    }
    const base = GDL_SCALAR[t.scalar]!;
    return t.scalar === 'string' && f.constraints.maxLength !== undefined && f.type === t ? `${base}(${f.constraints.maxLength})` : base;
  }

  const byKind = new Map<string, Relationship[]>();
  for (const r of ir.relationships) byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);
  for (const [kind, rels] of byKind) {
    lines.push(`relationship ${kind} {`);
    for (const r of rels) {
      if (target === 'gdl' && r.to.field === undefined) {
        lose(`the unidirectional relationship ${r.from.entity}.${r.from.field ?? '?'} -> ${r.to.entity} (GDL always adds an inverse field)`, r.span, 'GDL will add the inverse field');
        if (!options.allowLoss) continue;
      }
      pushDoc(lines, r.doc, '  ');
      lines.push(`  ${side(r.from)} to ${side(r.to)}`);
    }
    lines.push('}', '');
  }

  if (target === 'gdl') {
    for (const e of ir.entities) {
      if (e.publicActions.length) lines.push(`open ${e.name}(${e.publicActions.join(', ')})`);
    }
  }

  // Applications, deployments and service owners (JDL only; ADR 0027).
  const owned = ir.entities.filter(e => e.service !== undefined);
  if (target === 'gdl') {
    for (const a of ir.applications ?? []) lose(`the application block '${a.name}'`, a.span);
    for (const d of ir.deployments ?? []) lose(`the ${d.type} deployment block`, d.span);
    if (!ir.applications?.length) for (const e of owned) lose(`the service owner of '${e.name}' (${e.service})`, e.span);
  } else if (ir.applications?.length || ir.deployments?.length) {
    for (const a of ir.applications ?? []) {
      lines.push('', 'application {', '  config {', ...Object.entries(a.config).map(([k, v]) => `    ${k} ${configText(v)}`), '  }');
      if (a.entities.length) lines.push(`  entities ${a.entities.join(', ')}`);
      lines.push('}');
    }
    for (const d of ir.deployments ?? []) {
      lines.push('', 'deployment {', ...Object.entries(d.config).map(([k, v]) => `  ${k} ${configText(v)}`), '}');
    }
  } else if (owned.length) {
    const byService = new Map<string, string[]>();
    for (const e of owned) byService.set(e.service!, [...(byService.get(e.service!) ?? []), e.name]);
    lines.push('');
    for (const [service, names] of byService) lines.push(`microservice ${names.join(', ')} with ${service}`);
  }

  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const failed = diagnostics.some(d => d.severity === 'error');
  if (failed) return { ok: false, diagnostics };
  return { ok: true, text: `${lines.join('\n')}\n`, diagnostics };
}

function side(s: Relationship['from']): string {
  if (s.field === undefined) return s.entity;
  return `${s.entity}{${s.field}${s.displayField ? `(${s.displayField})` : ''}${s.required ? ' required' : ''}}`;
}

function pushDoc(lines: string[], doc: string | undefined, indent: string) {
  if (!doc) return;
  const body = doc.replace(/\*\//g, '*\\/').split('\n');
  if (body.length === 1) lines.push(`${indent}/** ${body[0]} */`);
  else lines.push(`${indent}/**`, ...body.map(l => `${indent} *${l ? ` ${l}` : ''}`), `${indent} */`);
}

function configText(v: ConfigValue): string {
  if (Array.isArray(v)) return `[${v.map(configText).join(', ')}]`;
  if (typeof v !== 'string') return String(v);
  return /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$/.test(v) && !['true', 'false', 'config', 'entities', 'application', 'deployment'].includes(v) ? v : quote(v);
}

function quote(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function literal(s: string): string {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(s) && !['true', 'false', 'required', 'unique', 'default', 'entity', 'enum', 'relationship'].includes(s) ? s : quote(s);
}

function defaultText(d: DefaultValue): string {
  switch (d.kind) {
    case 'string': return quote(d.value);
    case 'number': return d.value;
    case 'boolean': return String(d.value);
    case 'enum': return d.value;
  }
}
