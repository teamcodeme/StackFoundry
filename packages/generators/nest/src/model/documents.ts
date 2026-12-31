/**
 * Document entities (ADR 0044): `@Document` entities stored in MongoDB. Builds their view model and refuses what
 * part 1 does not support, with a reason, instead of generating something half-wired.
 */
import type { EnumDef, Field, FieldType, ProjectConfig } from '@teamcodeme/stackfoundry-compiler';
import type { nest } from '@teamcodeme/stackfoundry-templates';
import { camel, kebab, plural, snake } from './naming.js';
import { entityPolicy } from './policies.js';

type DocumentFieldModel = nest.DocumentFieldModel;
type CrudAction = nest.CrudAction;
type FilterOp = nest.FilterOp;

/** Nesting deeper than this is refused (the compiler already caps it at 8). */
const MAX_DEPTH = 5;
/** Names the generated documents use themselves. */
const RESERVED = new Set(['_id', 'id', 'tenantId', 'ownerSubject', 'createdBy', 'createdDate', 'lastModifiedBy', 'lastModifiedDate', 'version', 'deletedAt', 'isDraft', 'draftOfId']);
const SCALARS = new Set(['string', 'text', 'integer', 'long', 'float', 'double', 'boolean', 'date', 'instant', 'uuid']);
const FILTERS: Readonly<Record<string, readonly FilterOp[]>> = {
  string: ['equals', 'notEquals', 'in', 'contains', 'specified'],
  text: ['contains', 'specified'],
  integer: ['equals', 'notEquals', 'in', 'gt', 'gte', 'lt', 'lte', 'specified'],
  long: ['equals', 'notEquals', 'in', 'gt', 'gte', 'lt', 'lte', 'specified'],
  float: ['gt', 'gte', 'lt', 'lte', 'specified'],
  double: ['gt', 'gte', 'lt', 'lte', 'specified'],
  boolean: ['equals', 'specified'],
  date: ['equals', 'gt', 'gte', 'lt', 'lte', 'specified'],
  instant: ['gt', 'gte', 'lt', 'lte', 'specified'],
  uuid: ['equals', 'notEquals', 'in', 'specified'],
  enum: ['equals', 'notEquals', 'in', 'specified'],
};
const LIST_KIND: Readonly<Record<string, string>> = {
  string: 'string', text: 'string', integer: 'integer', long: 'integer', float: 'number', double: 'number',
  boolean: 'boolean', date: 'date', instant: 'instant', uuid: 'uuid', enum: 'enum',
};

const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const pascal = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function example(kind: string, f: Field, en: EnumDef | undefined, second: boolean): string {
  const c = f.constraints;
  const num = (lo: number, hi: number) => {
    const min = c.min !== undefined ? Number(c.min) : lo;
    const max = c.max !== undefined ? Number(c.max) : hi;
    const v = second ? Math.min(max, min + 1) : min;
    return String(kind === 'integer' || kind === 'long' ? Math.ceil(v) : v);
  };
  switch (kind) {
    case 'string': case 'text': {
      const min = c.minLength ?? 1;
      const max = c.maxLength ?? 255;
      const base = (second ? 'second-' : 'sample-') + f.name.toLowerCase();
      const v = base.length >= min ? base.slice(0, max) : base.padEnd(min, 'x');
      return lit(v);
    }
    case 'integer': case 'long': return num(1, 1000);
    case 'float': case 'double': return num(1.5, 1000);
    case 'boolean': return second ? 'false' : 'true';
    case 'date': return second ? "'2026-02-02'" : "'2026-01-01'";
    case 'instant': return second ? "'2026-02-02T10:00:00.000Z'" : "'2026-01-01T09:00:00.000Z'";
    case 'uuid': return second ? "'00000000-0000-4000-8000-000000000002'" : "'00000000-0000-4000-8000-000000000001'";
    case 'enum': return lit(en!.values[second && en!.values.length > 1 ? 1 : 0]!.name);
  }
  return "''";
}

function mapDocField(f: Field, enums: readonly EnumDef[], owner: string, path: string, depth: number, errors: string[]): DocumentFieldModel | undefined {
  const where = `${path}.${f.name}`;
  if (f.name.startsWith('$') || f.name.includes('.')) { errors.push(`${where}: field names may not start with $ or contain a dot`); return undefined; }
  if (f.version && (depth > 0 || f.type.kind !== 'scalar' || (f.type.scalar !== 'integer' && f.type.scalar !== 'long'))) errors.push(`${where}: @Version needs a top-level integer or long field`);
  if (f.default !== undefined && (depth > 0 || f.type.kind === 'object' || f.type.kind === 'list')) errors.push(`${where}: default values are supported on top-level scalar and enum fields of document entities only`);
  if (f.default !== undefined && f.version) errors.push(`${where}: a @Version field cannot have a default`);
  const tsDefault = f.default === undefined || depth > 0 ? undefined
    : f.default.kind === 'boolean' ? String(f.default.value)
      : f.default.kind === 'number' ? f.default.value
        : `'${f.default.value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const base = {
    name: f.name, required: f.version ? true : f.required, unique: f.unique, ...(f.version ? { version: true } : {}),
    minLength: f.constraints.minLength, maxLength: f.constraints.maxLength,
    min: f.constraints.min !== undefined ? Number(f.constraints.min) : undefined,
    max: f.constraints.max !== undefined ? Number(f.constraints.max) : undefined,
    pattern: f.constraints.pattern, doc: f.doc, ...(tsDefault !== undefined ? { tsDefault } : {}),
  };
  const t: FieldType = f.type;
  if (t.kind === 'object') {
    if (depth >= MAX_DEPTH) { errors.push(`${where}: documents may nest at most ${MAX_DEPTH} levels`); return undefined; }
    if (f.unique) errors.push(`${where}: a nested object cannot be unique`);
    const className = owner + pascal(f.name);
    const fields = t.fields.map(x => mapDocField(x, enums, className, where, depth + 1, errors)).filter((x): x is DocumentFieldModel => x !== undefined);
    if (!fields.length) errors.push(`${where}: a nested object needs at least one field`);
    const obj = (second: boolean) => `{ ${fields.filter(x => x.required || !second).map(x => `${x.name}: ${second ? x.example2 : x.example}`).join(', ')} }`;
    return { ...base, kind: 'object', fields, className, example: obj(false), example2: obj(true) };
  }
  if (t.kind === 'list') {
    if (f.unique) errors.push(`${where}: a list cannot be unique`);
    const el = t.element;
    if (el.kind === 'object') {
      // A list of nested objects (OneToMany to an @Embed entity, ADR 0052): one class for the entries.
      if (depth >= MAX_DEPTH) { errors.push(`${where}: documents may nest at most ${MAX_DEPTH} levels`); return undefined; }
      const entry = mapDocField({ ...f, type: el, required: true, unique: false }, enums, owner, path, depth, errors);
      if (!entry) return undefined;
      const element: DocumentFieldModel = { ...entry, required: true, unique: false, doc: undefined };
      return { ...base, kind: 'list', element, example: `[${element.example}]`, example2: `[${element.example2}]` };
    }
    const kind = el.kind === 'enum' ? 'enum' : el.kind === 'scalar' ? el.scalar : el.kind;
    if (el.kind !== 'enum' && !(el.kind === 'scalar' && SCALARS.has(el.scalar))) { errors.push(`${where}: lists of ${kind} are not supported on document entities yet`); return undefined; }
    const en = el.kind === 'enum' ? enums.find(e => e.name === el.enum) : undefined;
    const elField: Field = { ...f, type: el, required: true, unique: false };
    const element: DocumentFieldModel = {
      name: f.name, kind: kind as DocumentFieldModel['kind'], required: true, unique: false, enumName: en?.name, enumValues: en?.values.map(v => v.name),
      minLength: f.constraints.minLength, maxLength: f.constraints.maxLength,
      example: example(kind, elField, en, false), example2: example(kind, elField, en, true),
    };
    return { ...base, kind: 'list', element, example: `[${element.example}]`, example2: `[${element.example2}]` };
  }
  const kind = t.kind === 'enum' ? 'enum' : t.scalar;
  if (kind !== 'enum' && !SCALARS.has(kind)) { errors.push(`${where}: ${kind} fields are not supported on document entities yet`); return undefined; }
  const en = t.kind === 'enum' ? enums.find(e => e.name === t.enum) : undefined;
  if (t.kind === 'enum' && !en) { errors.push(`${where}: unknown enum ${t.enum}`); return undefined; }
  return {
    ...base, kind: kind as DocumentFieldModel['kind'], enumName: en?.name, enumValues: en?.values.map(v => v.name),
    example: example(kind, f, en, false), example2: example(kind, f, en, true),
  };
}

export interface DocumentInput {
  readonly entity: { readonly name: string; readonly tableName?: string | undefined; readonly doc?: string | undefined; readonly fields: readonly Field[];
    readonly publicActions: readonly CrudAction[]; readonly features: Readonly<Record<string, unknown>> };
  readonly scope: 'tenant' | 'global';
  readonly shared: boolean;
  readonly platformRole: string;
  readonly enums: readonly EnumDef[];
  readonly policyConfig: NonNullable<ProjectConfig['security']['policies']>[string] | undefined;
  readonly domain: string;
  /** integrations.search is set. */
  readonly search?: boolean;
}

const UNSUPPORTED_FEATURES: readonly [string, string][] = [
  ['trackViews', '@TrackViews'],
  ['archiveStatus', '@ArchiveStatus'], ['activeStatus', '@ActiveStatus'], ['federated', '@Federated'],
];

export function buildDocumentEntity(input: DocumentInput, errors: string[]): nest.DocumentEntityModel | undefined {
  const e = input.entity;
  for (const [key, label] of UNSUPPORTED_FEATURES) if (e.features[key] === true) errors.push(`${e.name}: ${label} is not supported on document entities yet`);
  const before = errors.length;
  const fields = e.fields.map(f => mapDocField(f, input.enums, e.name, e.name, 0, errors)).filter((x): x is DocumentFieldModel => x !== undefined);
  for (const f of fields) if (RESERVED.has(f.name)) errors.push(`${e.name}.${f.name}: the name is reserved in generated documents; rename the field`);
  if (errors.length > before) return undefined;
  const readOnly = e.features['readOnly'] === true;
  const draftable = e.features['draftable'] === true;
  if (draftable && readOnly) errors.push(`${e.name}: @Draftable needs a writable entity (drafts are written)`);
  const actions: CrudAction[] = readOnly ? ['read'] : ['read', 'create', 'update', 'delete'];
  const publicActions = [...e.publicActions].filter(a => actions.includes(a)).sort((a, b) => actions.indexOf(a) - actions.indexOf(b));
  // Field policies apply to top-level fields (a nested object is hidden or protected as a whole).
  const policyFields = fields.map(f => ({ name: f.name, version: f.version === true, required: f.required, unique: f.unique, tsDefault: f.tsDefault, kind: f.kind }));
  for (const [name, policy] of Object.entries(input.policyConfig?.fields ?? {})) {
    if (policy.personal) errors.push(`security.policies.${e.name}.fields.${name}.personal: anonymizing MongoDB documents is not supported yet`);
  }
  const access = entityPolicy({ name: e.name, scope: input.scope, actions, publicActions, fields: policyFields as never, relations: [] }, input.policyConfig, { shared: input.shared, platformRole: input.platformRole }, errors);
  const accessOf = new Map((access.fields as readonly { name: string; access?: DocumentFieldModel['access'] }[]).filter(f => f.access).map(f => [f.name, f.access!]));
  const versions = fields.filter(f => f.version);
  if (versions.length > 1) errors.push(`${e.name}: only one @Version field is allowed`);
  const filters = [
    ...fields.filter(f => FILTERS[f.kind] && !f.version).map(f => ({ name: f.name, kind: LIST_KIND[f.kind]!, ops: FILTERS[f.kind]!, enumValues: f.enumValues })),
    // Drafts are listed only when asked for: isDraft.equals=true or draftOfId.equals=<id>.
    ...(draftable ? [{ name: 'isDraft', kind: 'boolean', ops: ['equals'] as FilterOp[], enumValues: undefined }, { name: 'draftOfId', kind: 'uuid', ops: ['equals'] as FilterOp[], enumValues: undefined }] : []),
  ];
  const sortable = ['id', ...fields.filter(f => f.kind !== 'object' && f.kind !== 'list' && f.kind !== 'text').map(f => f.name), ...(e.features['audited'] === true ? ['createdDate', 'lastModifiedDate'] : [])];
  return {
    name: e.name, kebab: kebab(e.name), camel: camel(e.name), scope: input.scope, resource: plural(kebab(e.name)),
    collection: e.tableName ?? snake(e.name), doc: e.doc, actions, publicActions, policy: access.policy,
    audited: e.features['audited'] === true, ...(e.features['softDelete'] === true ? { softDelete: true } : {}), ...(draftable ? { draftable: true } : {}), ...(e.features['searchable'] === true && input.search ? { searchable: true } : {}), versionField: versions[0]?.name, fields: fields.map(f => accessOf.has(f.name) ? { ...f, access: accessOf.get(f.name) } : f), filters, sortable,
    dir: `apps/api/src/modules/${input.domain}/documents/${kebab(e.name)}`,
  };
}
