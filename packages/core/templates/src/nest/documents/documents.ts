/**
 * Document entities (P5, ADR 0044): `@Document` entities stored in MongoDB next to the relational entities in
 * PostgreSQL. Each collection gets a `$jsonSchema` validator generated from the schema (strict, no extra properties),
 * so the server refuses what the API would refuse too. The REST API follows the relational conventions: the same
 * permissions and row policies, the same list query (`page`, `size`, `sort`, `field.op=value`), problem+json errors,
 * and the audit log in PostgreSQL. Queries are built only from typed, whitelisted values: no request value can become
 * a query operator.
 */
import type { DocumentEntityModel, DocumentFieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { documentSearchFields, searchableDocuments } from '../search/search.js';
import { rootFields } from '../graphql/graphql.js';
import { grpcContract } from '../grpc/grpc.js';

const SRC_FROM_DOC = '../../../../../';
/** The database of the documents, unless MONGO_DATABASE names another. */
export const documentDatabase = (m: Pick<ProjectModel, 'name'>): string => m.name.replace(/[^A-Za-z0-9_-]/g, '_');
const docs = (m: ProjectModel): readonly DocumentEntityModel[] => m.documents?.entities ?? [];
/** Writes carry pending events in the document (ADR 0044 parts 10 and 11): for messaging, or to queue search updates. */
export const tracked = (m: ProjectModel, d: DocumentEntityModel): boolean => !!m.messaging || (!!m.search && searchableDocuments(m).includes(d));
/** Some document entity carries events: the DocumentEvents service is generated. */
export const anyTracked = (m: ProjectModel): boolean => docs(m).some(d => tracked(m, d));
/** Each document belongs to a tenant. */
export const tenantScoped = (m: ProjectModel, d: DocumentEntityModel): boolean => m.tenancy.mode !== 'single' && d.scope === 'tenant';
const UP = (d: DocumentEntityModel) => d.name.toUpperCase();
const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
export const MAX_LIST = 1000;

/** Every nested object class of a document, deepest first (so each class is declared before it is used). */
export function objectClasses(fields: readonly DocumentFieldModel[]): DocumentFieldModel[] {
  const out: DocumentFieldModel[] = [];
  const walk = (fs: readonly DocumentFieldModel[]) => {
    for (const f of fs) {
      const obj = f.kind === 'object' ? f : f.kind === 'list' && f.element!.kind === 'object' ? f.element! : undefined;
      if (obj) { walk(obj.fields!); out.push(obj); }
    }
  };
  walk(fields);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// $jsonSchema validators
// ---------------------------------------------------------------------------------------------------------------

function scalarSchema(f: DocumentFieldModel): Record<string, unknown> {
  switch (f.kind) {
    case 'string': case 'text': return {
      bsonType: 'string', ...(f.minLength !== undefined ? { minLength: f.minLength } : {}), maxLength: f.maxLength ?? (f.kind === 'text' ? 65535 : 255),
      ...(f.pattern ? { pattern: f.pattern } : {}),
    };
    case 'integer': case 'long': return { bsonType: ['int', 'long', 'double'], multipleOf: 1, ...(f.min !== undefined ? { minimum: f.min } : {}), ...(f.max !== undefined ? { maximum: f.max } : {}) };
    case 'float': case 'double': return { bsonType: ['double', 'int', 'long'], ...(f.min !== undefined ? { minimum: f.min } : {}), ...(f.max !== undefined ? { maximum: f.max } : {}) };
    case 'boolean': return { bsonType: 'bool' };
    case 'date': return { bsonType: 'string', pattern: DATE_PATTERN };
    case 'instant': return { bsonType: 'date' };
    case 'uuid': return { bsonType: 'string', pattern: UUID_PATTERN };
    case 'enum': return { enum: [...(f.enumValues ?? [])] };
    case 'list': return { bsonType: 'array', maxItems: MAX_LIST, items: scalarSchema(f.element!) };
    case 'object': return objectSchema(f.fields!, {});
  }
}

function objectSchema(fields: readonly DocumentFieldModel[], extra: Record<string, unknown>, extraRequired: readonly string[] = []): Record<string, unknown> {
  const required = [...extraRequired, ...fields.filter(f => f.required).map(f => f.name)];
  return {
    bsonType: 'object',
    ...(required.length ? { required } : {}),
    additionalProperties: false,
    properties: { ...extra, ...Object.fromEntries(fields.map(f => [f.name, scalarSchema(f)])) },
  };
}

/** The collection's validator: every stored property, nothing else. */
export function documentValidator(d: DocumentEntityModel, m: ProjectModel): Record<string, unknown> {
  const extra: Record<string, unknown> = { _id: { bsonType: 'string', pattern: UUID_PATTERN } };
  const req = ['_id'];
  if (tenantScoped(m, d)) { extra['tenantId'] = { bsonType: 'string', pattern: UUID_PATTERN }; req.push('tenantId'); }
  if (d.policy.rows === 'owner') { extra['ownerSubject'] = { bsonType: 'string', maxLength: 255 }; req.push('ownerSubject'); }
  if (d.audited) {
    extra['createdBy'] = { bsonType: ['string', 'null'], maxLength: 255 };
    extra['createdDate'] = { bsonType: 'date' };
    extra['lastModifiedBy'] = { bsonType: ['string', 'null'], maxLength: 255 };
    extra['lastModifiedDate'] = { bsonType: 'date' };
    req.push('createdDate', 'lastModifiedDate');
  }
  // Not required: documents written before @SoftDelete was added have no deletedAt, and MongoDB treats missing as null.
  if (d.softDelete) extra['deletedAt'] = { bsonType: ['date', 'null'] };
  // Not required either: the store fills isDraft/draftOfId on documents written before @Draftable at start-up.
  // Change events (ADR 0044 part 10): pending events ride in the document until they reach the outbox.
  if (tracked(m, d)) { extra['_events'] = { bsonType: 'array', items: { bsonType: 'object', required: ['eventId', 'action', 'occurredAt'], additionalProperties: false, properties: { eventId: { bsonType: 'string', pattern: UUID_PATTERN }, action: { enum: ['created', 'updated', 'deleted'] }, occurredAt: { bsonType: 'date' } } } }; extra['_deleting'] = { bsonType: 'bool' }; }
  if (d.draftable) { extra['isDraft'] = { bsonType: 'bool' }; extra['draftOfId'] = { bsonType: ['string', 'null'], pattern: UUID_PATTERN }; }
  return { $jsonSchema: objectSchema(d.fields, extra, req) };
}

/** Indexes: unique fields (per tenant in shared tenancy; only documents that have the value and, with @SoftDelete, only live ones), tenant and owner. */
export function documentIndexes(d: DocumentEntityModel, m: ProjectModel): { name: string; key: Record<string, 1>; unique?: true; partialFilterExpression?: Record<string, unknown> }[] {
  const tenant = tenantScoped(m, d);
  const out: { name: string; key: Record<string, 1>; unique?: true; partialFilterExpression?: Record<string, unknown> }[] = [];
  if (tenant) out.push({ name: 'tenant', key: { tenantId: 1 } });
  if (d.policy.rows === 'owner') out.push({ name: 'owner', key: tenant ? { tenantId: 1, ownerSubject: 1 } : { ownerSubject: 1 } });
  for (const f of d.fields.filter(x => x.unique)) {
    // Drafts copy their original's values, so only published documents (isDraft false) count for uniqueness.
    out.push({ name: `unique_${f.name}`, key: tenant ? { tenantId: 1, [f.name]: 1 } : { [f.name]: 1 }, unique: true, ...(f.required && !d.softDelete && !d.draftable ? {} : { partialFilterExpression: { ...(f.required ? {} : { [f.name]: { $exists: true } }), ...(d.softDelete ? { deletedAt: null } : {}), ...(d.draftable ? { isDraft: false } : {}) } }) });
  }
  if (d.draftable) out.push({ name: 'drafts', key: tenant ? { tenantId: 1, draftOfId: 1 } : { draftOfId: 1 } });
  return out;
}

/** Properties that a later schema added get these values at start-up, in documents that lack them. */
export const documentBackfill = (d: DocumentEntityModel): Readonly<Record<string, unknown>> | undefined => (d.draftable ? { isDraft: false, draftOfId: null } : undefined);

/** apps/api/src/documents/collections.generated.ts — collections, validators and indexes. */
export function documentCollections(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    "import type { Document, IndexDescription } from 'mongodb';",
    '',
    'export interface CollectionSpec {',
    '  readonly name: string;',
    '  readonly validator: Document;',
    '  readonly indexes: readonly (IndexDescription & { readonly name: string })[];',
    '  /** Values set at start-up on documents that lack them (properties added by a later schema, e.g. @Draftable). */',
    '  readonly backfill?: Readonly<Record<string, unknown>>;',
    '  /** The entity name change events carry (as the outbox trigger records relational ones); set with messaging. */',
    '  readonly events?: string;',
    '}',
    '',
    '/** One entry per @Document entity. The store applies them at start-up (create, or collMod when they changed). */',
    'export const DOCUMENT_COLLECTIONS: readonly CollectionSpec[] = [',
    ...docs(m).map(d => `  { name: ${q(d.collection)}, validator: ${JSON.stringify(documentValidator(d, m))}, indexes: ${JSON.stringify(documentIndexes(d, m))}${d.draftable ? ", backfill: { isDraft: false, draftOfId: null }" : ''}${tracked(m, d) ? `, events: ${q(d.name)}` : ''} },`),
    '];',
  ));
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

/** apps/api/src/documents/mongo-store.generated.ts — the MongoDB client, collection set-up and error mapping. */
export function mongoStore(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { BadRequestException, ConflictException, Injectable, Logger, ServiceUnavailableException, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { MongoClient, MongoServerError, type Collection, type Db, type Document } from 'mongodb';
import { loadConfig } from '../config/configuration.generated.js';
import { DOCUMENT_COLLECTIONS } from './collections.generated.js';

/** Thrown for a write that breaks a unique index. */
const DUPLICATE_KEY = 11000;
/** Thrown when a document breaks the collection's validator (the DTOs should have caught it). */
const DOCUMENT_VALIDATION_FAILURE = 121;

@Injectable()
export class MongoStore implements OnModuleInit, OnApplicationShutdown {
  private readonly config = loadConfig().documents;
  private readonly logger = new Logger('MongoStore');
  readonly client = new MongoClient(this.config.url, {
    appName: ${q(m.name + '-api')},
    serverSelectionTimeoutMS: this.config.timeoutMs,
    connectTimeoutMS: this.config.timeoutMs,
    socketTimeoutMS: this.config.timeoutMs * 6,
    maxPoolSize: this.config.maxPoolSize,
    retryWrites: true,
    // DTO classes declare every optional property; an absent value is left out, never stored as null.
    ignoreUndefined: true,
    // Acknowledged by a majority and journaled: a write the API confirms survives a node failure.
    writeConcern: { w: 'majority', journal: true },
    ...(this.config.caFile ? { tlsCAFile: this.config.caFile } : {}),
  });

  get db(): Db {
    return this.client.db(this.config.database);
  }

  collection<T extends Document>(name: string): Collection<T> {
    return this.db.collection<T>(name);
  }

  /** Connects and brings every collection's validator and indexes up to date. The API does not start without it. */
  async onModuleInit(): Promise<void> {
    await this.client.connect();
    const existing = new Set((await this.db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
    for (const spec of DOCUMENT_COLLECTIONS) {
      if (existing.has(spec.name)) {
        await this.db.command({ collMod: spec.name, validator: spec.validator, validationLevel: 'strict', validationAction: 'error' });
      } else {
        await this.db.createCollection(spec.name, { validator: spec.validator, validationLevel: 'strict', validationAction: 'error' });
      }
      // Before the indexes: a partial unique index on isDraft must see every published document.
      for (const [key, value] of Object.entries(spec.backfill ?? {})) {
        await this.db.collection(spec.name).updateMany({ [key]: { $exists: false } }, { $set: { [key]: value } });
      }
      if (spec.indexes.length) await this.db.collection(spec.name).createIndexes([...spec.indexes]);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }

  /** Readiness: the server answers. */
  async ping(): Promise<boolean> {
    try {
      await this.db.command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }

  /** Maps driver errors to API errors: duplicates to 409, an unreachable server to 503. Others propagate (500). */
  translate(err: unknown): never {
    if (err instanceof MongoServerError && err.code === DUPLICATE_KEY) throw new ConflictException('A record with the same unique value already exists.');
    if (err instanceof MongoServerError && err.code === DOCUMENT_VALIDATION_FAILURE) throw new BadRequestException('The document does not match the schema.');
    const name = (err as { name?: string } | undefined)?.name ?? '';
    if (/^Mongo(ServerSelection|Network|NetworkTimeout|NotConnected|Topology)/.test(name)) {
      this.logger.warn(\`MongoDB unavailable: \${name}\`);
      throw new ServiceUnavailableException('The document store is not available.');
    }
    throw err;
  }
}

/** Shape of the fields that hold instants (stored as BSON dates, sent as ISO strings), for nested conversion. */
export type InstantShape = { readonly [field: string]: true | 'list' | InstantShape };

/** Converts the ISO strings of \`shape\` to Dates, in place. */
export function toDates(value: Record<string, unknown>, shape: InstantShape): Record<string, unknown> {
  for (const [key, s] of Object.entries(shape)) {
    const v = value[key];
    if (v === undefined || v === null) continue;
    if (s === true && typeof v === 'string') value[key] = new Date(v);
    else if (s === 'list' && Array.isArray(v)) value[key] = v.map(x => (typeof x === 'string' ? new Date(x) : x));
    else if (typeof s === 'object' && Array.isArray(v)) for (const x of v) { if (x && typeof x === 'object') toDates(x as Record<string, unknown>, s); }
    else if (typeof s === 'object' && typeof v === 'object') toDates(v as Record<string, unknown>, s);
  }
  return value;
}

/** Fills schema defaults into a create or PUT body where the property is missing (undefined). */
export function withDefaults(value: Record<string, unknown>, defaults: Readonly<Record<string, unknown>>): Record<string, unknown> {
  for (const [key, fallback] of Object.entries(defaults)) if (value[key] === undefined) value[key] = fallback;
  return value;
}

/** A stored document as plain JSON: Dates become ISO strings, \`_id\` becomes \`id\`. */
export function toJson(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k === '_id' ? 'id' : k] = toJson(v);
    return out;
  }
  return value;
}
`);
}

// ---------------------------------------------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------------------------------------------

function tsType(f: DocumentFieldModel): string {
  switch (f.kind) {
    case 'string': case 'text': case 'date': case 'instant': case 'uuid': return 'string';
    case 'integer': case 'long': case 'float': case 'double': return 'number';
    case 'boolean': return 'boolean';
    case 'enum': return f.enumValues!.map(v => q(v)).join(' | ');
    case 'list': return `(${tsType(f.element!)})[]`;
    case 'object': return f.className!;
  }
}

function openapi(f: DocumentFieldModel): string {
  const base = (x: DocumentFieldModel): string => {
    switch (x.kind) {
      case 'string': case 'text': return `type: 'string'${x.minLength !== undefined ? `, minLength: ${x.minLength}` : ''}, maxLength: ${x.maxLength ?? (x.kind === 'text' ? 65535 : 255)}${x.pattern ? `, pattern: ${q(x.pattern)}` : ''}`;
      case 'integer': case 'long': return `type: 'integer'${x.min !== undefined ? `, minimum: ${x.min}` : ''}${x.max !== undefined ? `, maximum: ${x.max}` : ''}`;
      case 'float': case 'double': return `type: 'number'${x.min !== undefined ? `, minimum: ${x.min}` : ''}${x.max !== undefined ? `, maximum: ${x.max}` : ''}`;
      case 'boolean': return "type: 'boolean'";
      case 'date': return "type: 'string', format: 'date'";
      case 'instant': return "type: 'string', format: 'date-time'";
      case 'uuid': return "type: 'string', format: 'uuid'";
      case 'enum': return `enum: [${x.enumValues!.map(q).join(', ')}]`;
      default: return '';
    }
  };
  const doc = f.doc ? `, description: ${q(f.doc)}` : '';
  if (f.kind === 'object') return `type: () => ${f.className}${doc}`;
  if (f.kind === 'list' && f.element!.kind === 'object') return `type: () => [${f.element!.className}], maxItems: ${MAX_LIST}${doc}`;
  if (f.kind === 'list') return `type: 'array', maxItems: ${MAX_LIST}, items: { ${base(f.element!)} }${doc}`;
  return base(f) + doc;
}

function validators(f: DocumentFieldModel, each = false): string[] {
  const e = each ? '{ each: true }' : '';
  const opt = (x: string) => (each ? (x ? `, ${x}` : '') : x);
  const out: string[] = [];
  switch (f.kind) {
    case 'string': case 'text':
      out.push(`@v.IsString(${e})`);
      if (f.minLength !== undefined) out.push(`@v.MinLength(${f.minLength}${opt(e)})`);
      out.push(`@v.MaxLength(${f.maxLength ?? (f.kind === 'text' ? 65535 : 255)}${opt(e)})`);
      if (f.pattern) out.push(`@v.Matches(new RegExp(${q(f.pattern)})${opt(e)})`);
      break;
    case 'integer': case 'long': out.push(`@v.IsInt(${e})`); break;
    case 'float': case 'double': out.push(`@v.IsNumber({ allowNaN: false, allowInfinity: false }${opt(e)})`); break;
    case 'boolean': out.push(`@v.IsBoolean(${e})`); break;
    case 'date': out.push(`@v.Matches(/${DATE_PATTERN.replace(/\//g, '\\/')}/${opt(e)})`, `@v.IsDateString({ strict: true }${opt(e)})`); break;
    case 'instant': out.push(`@v.IsISO8601({ strict: true }${opt(e)})`); break;
    case 'uuid': out.push(`@v.IsUUID('all'${opt(e)})`); break;
    case 'enum': out.push(`@v.IsIn([${f.enumValues!.map(q).join(', ')}]${opt(e)})`); break;
    case 'list':
      out.push('@v.IsArray()', `@v.ArrayMaxSize(${MAX_LIST})`, ...(f.element!.kind === 'object'
        ? ['@v.IsObject({ each: true })', '@v.ValidateNested({ each: true })', `@Type(() => ${f.element!.className})`]
        : validators(f.element!, true)));
      break;
    case 'object':
      out.push('@v.IsObject()', '@v.ValidateNested()', `@Type(() => ${f.className})`);
      break;
  }
  if (!each && (f.kind === 'integer' || f.kind === 'long' || f.kind === 'float' || f.kind === 'double')) {
    if (f.min !== undefined) out.push(`@v.Min(${f.min})`);
    if (f.max !== undefined) out.push(`@v.Max(${f.max})`);
  }
  return out;
}

function property(f: DocumentFieldModel, optional: boolean, withDefault = false): string[] {
  const required = f.required && !optional;
  return [
    `  @api.${required ? 'ApiProperty' : 'ApiPropertyOptional'}({ ${openapi(f)}${withDefault && f.tsDefault !== undefined ? `, default: ${f.tsDefault}` : ''} })`,
    // PATCH may leave a required field out but never clear it; optional fields accept null (removes the value).
    required ? '  @v.IsDefined()' : f.required ? '  @v.ValidateIf((_o: unknown, value: unknown) => value !== undefined)' : '  @v.IsOptional()',
    ...validators(f).map(x => `  ${x}`),
    `  ${f.name}${required ? '!' : '?'}: ${tsType(f)};`,
  ];
}

function responseProperty(f: DocumentFieldModel): string[] {
  return [`  @api.${f.required ? 'ApiProperty' : 'ApiPropertyOptional'}({ ${openapi(f)} })`, `  ${f.name}${f.required ? '!' : '?'}: ${tsType(f)};`];
}

/** modules/core/documents/<entity>/dto/<entity>.dto.generated.ts — request, response and page DTOs. */
export function documentDto(d: DocumentEntityModel, m: ProjectModel): string {
  const classes = objectClasses(d.fields);
  return file(lines(
    GENERATED_TS,
    "import * as api from '@nestjs/swagger';",
    classes.length ? "import { Type } from 'class-transformer';" : undefined,
    "import * as v from 'class-validator';",
    '',
    ...classes.flatMap(c => [
      `/** ${c.doc ?? `Nested object ${c.name} of ${d.name}.`} Unknown properties are refused. */`,
      `export class ${c.className} {`,
      ...c.fields!.flatMap(f => property(f, false)),
      '}',
      '',
    ]),
    `/** Body of POST and PUT: the whole document. */`,
    `export class Create${d.name}Dto {`,
    ...d.fields.filter(f => !f.version).flatMap(f => property(f, f.tsDefault !== undefined, true)),
    '}',
    '',
    '/** Body of PATCH: the top-level fields to change. A nested object is replaced as a whole. */',
    `export class Update${d.name}Dto {`,
    ...d.fields.filter(f => !f.version).flatMap(f => property(f, true)),
    ...(d.versionField ? [
      '  /** Optimistic lock: the version you last read. A stale version is rejected with 409. */',
      "  @api.ApiProperty({ type: 'integer', minimum: 1 })",
      '  @v.IsInt()',
      '  @v.Min(1)',
      `  ${d.versionField}!: number;`,
    ] : []),
    '}',
    '',
    `export class ${d.name}ResponseDto {`,
    "  @api.ApiProperty({ type: 'string', format: 'uuid' })",
    '  id!: string;',
    ...d.fields.flatMap(responseProperty),
    ...(d.draftable ? [
      "  @api.ApiProperty({ type: 'boolean', description: 'A draft (@Draftable): not listed unless asked for; publish it to apply it' })", '  isDraft!: boolean;',
      "  @api.ApiPropertyOptional({ type: 'string', format: 'uuid', nullable: true, description: 'The document this draft changes' })", '  draftOfId?: string | null;',
    ] : []),
    ...(d.audited ? [
      "  @api.ApiPropertyOptional({ type: 'string', nullable: true })", '  createdBy?: string | null;',
      "  @api.ApiProperty({ type: 'string', format: 'date-time' })", '  createdDate!: string;',
      "  @api.ApiPropertyOptional({ type: 'string', nullable: true })", '  lastModifiedBy?: string | null;',
      "  @api.ApiProperty({ type: 'string', format: 'date-time' })", '  lastModifiedDate!: string;',
    ] : []),
    '}',
    '',
    `export class ${d.name}PageDto {`,
    `  @api.ApiProperty({ type: () => [${d.name}ResponseDto] })`,
    `  items!: ${d.name}ResponseDto[];`,
    "  @api.ApiProperty({ type: 'integer' })",
    '  page!: number;',
    "  @api.ApiProperty({ type: 'integer' })",
    '  size!: number;',
    "  @api.ApiProperty({ type: 'integer' })",
    '  total!: number;',
    '}',
    '',
    '/** Fields that hold instants, at every depth (stored as BSON dates). */',
    `export const ${UP(d)}_INSTANTS = ${instantShape(d.fields)} as const;`,
    ...(d.fields.some(f => f.tsDefault !== undefined) ? [
      '',
      '/** Schema defaults, applied when a create or a PUT leaves the property out. */',
      `export const ${UP(d)}_DEFAULTS: Readonly<Record<string, unknown>> = { ${d.fields.filter(f => f.tsDefault !== undefined).map(f => `${f.name}: ${f.tsDefault}`).join(', ')} };`,
    ] : []),
    '',
    `export const ${UP(d)}_PERMISSIONS = {`,
    ...d.actions.map(a => `  ${a}: ${q(`${d.kebab}:${a}`)},`),
    '} as const;',
    '',
    `export const ${UP(d)}_COLLECTION = ${q(d.collection)};`,
    `export const ${UP(d)}_RESOURCE = ${q(d.resource)};`,
    `/** Key of this entity in the access policies (security/policies/policies.generated.ts). */`,
    `export const ${UP(d)}_POLICY = ${q(d.kebab)};`,
    `export const ${UP(d)}_LIST_SPEC = {`,
    `  alias: ${q(d.camel)},`,
    '  filters: {',
    "    id: { column: '_id', kind: 'uuid', ops: ['equals', 'in'] },",
    ...d.filters.map(f => `    ${f.name}: { column: ${q(f.name)}, kind: ${q(f.kind)}, ops: [${f.ops.map(q).join(', ')}]${f.enumValues ? `, enumValues: [${f.enumValues.map(q).join(', ')}]` : ''} },`),
    '  },',
    `  sortable: { ${d.sortable.map(s => `${s}: ${q(s === 'id' ? '_id' : s)}`).join(', ')} },`,
    "  defaultSort: 'id',",
    `  maxPageSize: ${m.security.maxPageSize},`,
    '} as const;',
  ));
}

function instantShape(fields: readonly DocumentFieldModel[]): string {
  const parts = fields.flatMap(f => {
    if (f.kind === 'instant') return [`${f.name}: true`];
    if (f.kind === 'list' && f.element!.kind === 'instant') return [`${f.name}: 'list'`];
    if (f.kind === 'list' && f.element!.kind === 'object') { const inner = instantShape(f.element!.fields!); return inner === '{}' ? [] : [`${f.name}: ${inner}`]; }
    if (f.kind === 'object') { const inner = instantShape(f.fields!); return inner === '{}' ? [] : [`${f.name}: ${inner}`]; }
    return [];
  });
  return parts.length ? `{ ${parts.join(', ')} }` : '{}';
}

// ---------------------------------------------------------------------------------------------------------------
// Service and controller
// ---------------------------------------------------------------------------------------------------------------

/** modules/core/documents/<entity>/services/<entity>.service.generated.ts */
/** The relational modules whose services document references check against. */
export function referencedModules(m: ProjectModel): { name: string; kebab: string }[] {
  const seen = new Map<string, string>();
  for (const d of docs(m)) for (const f of d.fields) if (f.reference && !f.reference.document) seen.set(f.reference.entity, f.reference.kebab);
  return [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([name, kebab]) => ({ name, kebab }));
}

/** The stored values of a create or PUT body: DTO class fields are defined (as undefined), so defaults fill those in. */
const values = (d: DocumentEntityModel): string => d.fields.some(f => f.tsDefault !== undefined) ? `withDefaults({ ...dto }, ${UP(d)}_DEFAULTS)` : '{ ...dto }';

const refService = (r: NonNullable<DocumentFieldModel['reference']>): string => r.document ? `${r.entity}DocumentService` : `${r.entity}Service`;

/**
 * Relations a document read can expand with `?include=` (ADR 0049): its references, named without the `Id` suffix
 * (`clinicId` -> `clinic`). Only writable documents, whose services already hold the target services for the
 * reference checks. Each maps to the target's read permission, or null where reading the target is public.
 */
export function documentIncludes(d: DocumentEntityModel, m: ProjectModel): { name: string; field: DocumentFieldModel; permission: string | null }[] {
  if (!d.actions.includes('create')) return [];
  return d.fields.filter(f => f.reference && f.name.endsWith('Id') && f.name.length > 2).map(f => {
    const r = f.reference!;
    const target = r.document ? m.documents?.entities.find(x => x.name === r.entity) : m.entities.find(x => x.name === r.entity);
    const open = !!target && target.publicActions.includes('read');
    return { name: f.name.slice(0, -2), field: f, permission: open ? null : `${r.kebab}:read` };
  });
}

export function documentService(d: DocumentEntityModel, m: ProjectModel): string {
  const tenant = tenantScoped(m, d);
  const owner = d.policy.rows === 'owner';
  const writes = d.actions.includes('create');
  const refs = writes ? d.fields.filter(f => f.reference) : [];
  const targets = [...new Map(refs.map(f => [f.reference!.entity, f.reference!])).values()];
  const checks = (from: string) => refs.length ? `    await this.checkReferences(${from});` : undefined;
  const fieldPolicy = d.fields.some(f => f.access);
  // Change events (ADR 0044 part 10): each write carries its event in the document; flush hands it to the outbox.
  const ev = tracked(m, d) && writes;
  const searched = !!m.search && searchableDocuments(m).includes(d);
  const push = (action: string) => ev ? `, $push: { _events: this.events.pending('${action}') as never }` : '';
  const flush = (id: string) => ev ? `    await this.events.flush(${UP(d)}_COLLECTION, ${q(d.name)}, ${id});` : undefined;
  const guardWrite = (action: 'create' | 'update') => fieldPolicy && writes ? `    dto = await this.writable(dto, '${action}');` : undefined;
  return file(lines(
    GENERATED_TS,
    `import { ${refs.length || (d.draftable && writes) ? 'BadRequestException, ' : ''}${d.versionField && writes ? 'ConflictException, ' : ''}Injectable, NotFoundException${searched ? ', ServiceUnavailableException' : ''} } from '@nestjs/common';`,
    searched ? `import { SearchClient } from '${SRC_FROM_DOC}search/search-client.generated.js';` : undefined,
    ...targets.map(r => r.document
      ? `import { ${refService(r)} } from '../../${r.kebab}/services/${r.kebab}.service.generated.js';`
      : `import { ${refService(r)} } from '${SRC_FROM_DOC}modules/${m.domain}/entities/${r.kebab}/services/${r.kebab}.service.js';`),
    "import { randomUUID } from 'node:crypto';",
    "import type { Filter, Sort } from 'mongodb';",
    ev ? `import { DocumentEvents } from '${SRC_FROM_DOC}documents/document-events.generated.js';` : undefined,
    `import { MongoStore, toDates, toJson${writes && d.fields.some(f => f.tsDefault !== undefined) ? ', withDefaults' : ''} } from '${SRC_FROM_DOC}documents/mongo-store.generated.js';`,
    `import { MAX_AGGREGATE_GROUPS, type AggregateQuery, type ListQuery, type Page } from '${SRC_FROM_DOC}common/query/list-query.generated.js';`,
    `import { AuditService } from '${SRC_FROM_DOC}audit/audit.service.generated.js';`,
    tenant || owner || d.audited ? `import { currentContext } from '${SRC_FROM_DOC}common/request-context/request-context.generated.js';` : undefined,
    owner || fieldPolicy ? `import { ${[fieldPolicy ? 'currentRoles' : '', owner ? 'currentRowOwner' : '', fieldPolicy ? 'hiddenFields' : '', fieldPolicy && writes ? 'readOnlyFields' : '', fieldPolicy ? 'redact' : '', fieldPolicy && writes ? 'writable' : ''].filter(Boolean).join(', ')} } from '${SRC_FROM_DOC}security/policies/policies.generated.js';` : undefined,
    writes ? `import type { Create${d.name}Dto, Update${d.name}Dto } from '../dto/${d.kebab}.dto.generated.js';` : undefined,
    `import { ${UP(d)}_COLLECTION, ${writes && d.fields.some(f => f.tsDefault !== undefined) ? `${UP(d)}_DEFAULTS, ` : ''}${UP(d)}_INSTANTS, ${owner ? `${UP(d)}_POLICY, ` : ''}${UP(d)}_RESOURCE, type ${d.name}ResponseDto } from '../dto/${d.kebab}.dto.generated.js';`,
    '',
    'type Stored = { _id: string } & Record<string, unknown>;',
    '',
    'const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\\]\\\\]/g, \'\\\\$&\');',
    '',
    '/** Translates a parsed list query (typed, whitelisted values) to a MongoDB filter. */',
    "function toFilter(where: ListQuery['where']): Filter<Stored> {",
    '  const and: Record<string, unknown>[] = [];',
    '  for (const w of where) {',
    '    const c = w.column;',
    '    switch (w.op) {',
    "      case 'equals': and.push({ [c]: { $eq: w.value } }); break;",
    "      case 'notEquals': and.push({ [c]: { $ne: w.value } }); break;",
    "      case 'in': and.push({ [c]: { $in: w.value as unknown[] } }); break;",
    "      case 'contains': and.push({ [c]: { $regex: escapeRegex(String(w.value)), $options: 'i' } }); break;",
    "      case 'gt': and.push({ [c]: { $gt: w.value } }); break;",
    "      case 'gte': and.push({ [c]: { $gte: w.value } }); break;",
    "      case 'lt': and.push({ [c]: { $lt: w.value } }); break;",
    "      case 'lte': and.push({ [c]: { $lte: w.value } }); break;",
    "      case 'specified': and.push(w.value ? { [c]: { $exists: true, $ne: null } } : { $or: [{ [c]: { $exists: false } }, { [c]: null }] }); break;",
    '    }',
    '  }',
    '  return (and.length ? { $and: and } : {}) as Filter<Stored>;',
    '}',
    '',
    `const VISIBLE = (doc: Stored): ${d.name}ResponseDto => {`,
    `  const { ${[tenant ? 'tenantId' : '', owner ? 'ownerSubject' : '', d.softDelete ? 'deletedAt' : '', tracked(m, d) ? '_events' : '', tracked(m, d) ? '_deleting' : ''].filter(Boolean).map(k => `${k}: _${k.replace(/^_/, '')}`).join(', ')}${tenant || owner || d.softDelete || tracked(m, d) ? ', ' : ''}...rest } = doc;`,
    fieldPolicy
      ? `  // Field policies: fields the caller may not read are left out of every response.\n  return redact(toJson(rest) as ${d.name}ResponseDto, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)})));`
      : `  return toJson(rest) as ${d.name}ResponseDto;`,
    '};',
    '',
    '@Injectable()',
    `export class ${d.name}DocumentService {`,
    `  constructor(private readonly store: MongoStore, private readonly audit: AuditService${ev ? ', private readonly events: DocumentEvents' : ''}${searched ? ', private readonly searchEngine: SearchClient' : ''}${targets.map(r => `, private readonly ${r.entity[0]!.toLowerCase() + r.entity.slice(1)}Refs: ${refService(r)}`).join('')}) {}`,
    '',
    '  private get collection() {',
    `    return this.store.collection<Stored>(${UP(d)}_COLLECTION);`,
    '  }',
    '',
    `  /** Every query is limited to ${[tenant ? 'the request\'s tenant' : '', owner ? 'the caller\'s own documents (unless a bypass role applies)' : '', d.softDelete ? 'documents that are not deleted' : ''].filter(Boolean).join(' and ') || 'the collection'}. */`,
    "  private scope(action: 'read' | 'create' | 'update' | 'delete'): Record<string, unknown> {",
    tenant ? lines(
      '    const tenantId = currentContext()?.tenant?.id;',
      "    // Fail closed: without a tenant nothing matches (the tenant guard refuses such requests earlier).",
      "    if (!tenantId) throw new NotFoundException('Not found.');",
    ) : undefined,
    owner ? `    const ownerSubject = currentRowOwner(${UP(d)}_POLICY, action);` : '    void action;',
    `    return { ${[tenant ? 'tenantId' : '', owner ? '...(ownerSubject !== undefined ? { ownerSubject } : {})' : '', d.softDelete ? 'deletedAt: null' : '', tracked(m, d) ? '_deleting: { $exists: false }' : ''].filter(Boolean).join(', ')} };`,
    '  }',
    '',
    `  async findAll(query: ListQuery): Promise<Page<${d.name}ResponseDto>> {`,
    d.draftable
      ? "    // Drafts (@Draftable) are listed only when asked for: isDraft.equals=true or draftOfId.equals=<id>.\n    const drafts = query.where.some(w => w.column === 'isDraft' || w.column === 'draftOfId');\n    const filter = { ...toFilter(query.where), ...this.scope('read'), ...(drafts ? {} : { isDraft: false }) } as Filter<Stored>;"
      : "    const filter = { ...toFilter(query.where), ...this.scope('read') } as Filter<Stored>;",
    "    const order = query.sort.map(s => [s.column, s.direction === 'ASC' ? 1 : -1] as [string, 1 | -1]);",
    "    // Pages need one order: _id decides last, unless the caller chose an order by id.",
    "    const sort: Sort = Object.fromEntries(order.some(([column]) => column === '_id') ? order : [...order, ['_id', 1]]);",
    '    try {',
    '      const [items, total] = await Promise.all([',
    '        this.collection.find(filter).sort(sort).skip(query.page * query.size).limit(query.size).toArray(),',
    '        this.collection.countDocuments(filter),',
    '      ]);',
    '      return { items: items.map(VISIBLE), page: query.page, size: query.size, total };',
    '    } catch (err) { return this.store.translate(err); }',
    '  }',
    '',
    '  /**',
    '   * Count, sum, average, minimum or maximum (ADR 0047) over the documents the caller could list with the same',
    '   * filters, as one $match + $group pipeline. Field names come only from the list whitelist; values are typed.',
    '   */',
    `  async aggregate(query: AggregateQuery): Promise<{ fn: string; field: string | null; groupBy: string | null; value?: number | string | null; groups?: { key: unknown; value: number | string | null }[]; truncated?: boolean }> {`,
    d.draftable
      ? "    const drafts = query.where.some(w => w.column === 'isDraft' || w.column === 'draftOfId');\n    const filter = { ...toFilter(query.where), ...this.scope('read'), ...(drafts ? {} : { isDraft: false }) } as Filter<Stored>;"
      : "    const filter = { ...toFilter(query.where), ...this.scope('read') } as Filter<Stored>;",
    "    const measure = query.fn === 'count' ? { $sum: 1 } : { ['$' + query.fn]: '$' + query.field!.column };",
    "    const pipeline: Record<string, unknown>[] = [{ $match: filter }, { $group: { _id: query.groupBy ? '$' + query.groupBy.column : null, value: measure } }];",
    '    // Largest first (MongoDB sorts null lowest, so empty values come last), one extra to tell when there were more.',
    '    if (query.groupBy) pipeline.push({ $sort: { value: -1, _id: 1 } }, { $limit: MAX_AGGREGATE_GROUPS + 1 });',
    '    let rows: { _id: unknown; value: unknown }[];',
    '    try { rows = await this.collection.aggregate<{ _id: unknown; value: unknown }>(pipeline).toArray(); } catch (err) { return this.store.translate(err); }',
    "    // As for relational entities: counts and plain measures are numbers, averages are strings.",
    "    const value = (raw: unknown): number | string | null => raw === null || raw === undefined ? null : query.fn === 'avg' ? String(raw) : Number(raw);",
    '    const head = { fn: query.fn, field: query.field?.name ?? null, groupBy: query.groupBy?.name ?? null };',
    "    if (!query.groupBy) return { ...head, value: rows.length ? value(rows[0]!.value) : query.fn === 'count' ? 0 : null };",
    '    const groups = rows.slice(0, MAX_AGGREGATE_GROUPS).map(r => ({ key: toJson(r._id ?? null), value: value(r.value) }));',
    '    return { ...head, groups, truncated: rows.length > MAX_AGGREGATE_GROUPS };',
    '  }',
    '',
    `  async findOne(id: string): Promise<${d.name}ResponseDto> {`,
    '    let doc: Stored | null;',
    "    try { doc = await this.collection.findOne({ _id: id, ...this.scope('read') } as Filter<Stored>); } catch (err) { return this.store.translate(err); }",
    "    if (!doc) throw new NotFoundException('Not found.');",
    '    return VISIBLE(doc);',
    '  }',
    ...(documentIncludes(d, m).length ? [
      '',
      '  /**',
      '   * ?include= (ADR 0049): each named reference comes back in full, read through its own service, so the',
      '   * target\'s row scope and field policies apply. A reference the caller cannot see (or that is gone) is null.',
      '   */',
      `  async expand(items: readonly ${d.name}ResponseDto[], include: readonly string[]): Promise<Record<string, unknown>[]> {`,
      '    const out = items.map(item => ({ ...item }) as Record<string, unknown>);',
      '    for (const name of include) {',
      ...documentIncludes(d, m).flatMap(inc => [
        `      if (name === ${q(inc.name)}) {`,
        `        const ids = [...new Set(out.map(item => item[${q(inc.field.name)}]).filter((v): v is string => typeof v === 'string'))];`,
        `        const found = ids.length ? (await this.${inc.field.reference!.entity[0]!.toLowerCase() + inc.field.reference!.entity.slice(1)}Refs.findAll({ page: 0, size: ids.length, sort: [], where: [{ column: ${q(inc.field.reference!.document ? '_id' : 'id')}, op: 'in', value: ids }] } as unknown as ListQuery)).items as readonly { id: string }[] : [];`,
        '        const byId = new Map(found.map(x => [x.id, x]));',
        `        for (const item of out) item[${q(inc.name)}] = typeof item[${q(inc.field.name)}] === 'string' ? byId.get(item[${q(inc.field.name)}] as string) ?? null : null;`,
        '      }',
      ]),
      '    }',
      '    return out;',
      '  }',
    ] : []),
    ...(searched ? [
      '',
      "  /** Full-text search (ADR 0044 part 11): the engine ranks ids in the caller's scope; the documents come through findAll, so every read rule applies. */",
      `  async search(text: string, page: number, size: number): Promise<Page<${d.name}ResponseDto>> {`,
      "    if (!this.searchEngine.configured) throw new ServiceUnavailableException('Search is not available.');",
      `    const scope = { ${[tenant ? 'tenant: currentContext()?.tenant?.id' : '', owner ? `owner: currentRowOwner(${UP(d)}_POLICY, 'read')` : ''].filter(Boolean).join(', ')} };`,
      `    const hits = await this.searchEngine.find(${q(d.kebab)}, text, scope, page, size).catch(() => {`,
      "      throw new ServiceUnavailableException('Search is not available.');",
      '    });',
      '    if (hits.ids.length === 0) return { items: [], page, size, total: hits.total };',
      "    const found = await this.findAll({ page: 0, size: hits.ids.length, sort: [], where: [{ column: '_id', op: 'in', value: hits.ids }] } as unknown as ListQuery);",
      '    const byId = new Map(found.items.map(item => [item.id, item]));',
      '    return { items: hits.ids.flatMap(id => byId.get(id) ?? []), page, size, total: hits.total };',
      '  }',
    ] : []),
    ...(writes ? [
      '',
      `  async create(dto: Create${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      guardWrite('create'),
      checks('dto'),
      '    const id = randomUUID();',
      d.audited ? "    const now = new Date();\n    const actor = currentContext()?.principal?.subject ?? null;" : undefined,
      '    const doc: Stored = {',
      '      _id: id,',
      `      ...toDates(structuredClone(${values(d)}) as Record<string, unknown>, ${UP(d)}_INSTANTS),`,
      tenant ? "      tenantId: currentContext()!.tenant!.id," : undefined,
      owner ? "      ownerSubject: currentContext()?.principal?.subject ?? '',"  : undefined,
      d.versionField ? `      ${d.versionField}: 1,` : undefined,
      d.softDelete ? '      deletedAt: null,' : undefined,
      d.draftable ? '      isDraft: false, draftOfId: null,' : undefined,
      d.audited ? '      createdBy: actor, createdDate: now, lastModifiedBy: actor, lastModifiedDate: now,' : undefined,
      ev ? "      _events: [this.events.pending('created')]," : undefined,
      '    };',
      "    try { await this.collection.insertOne(doc); } catch (err) { return this.store.translate(err); }",
      flush('id'),
      `    await this.audit.change('create', ${UP(d)}_RESOURCE, id);`,
      '    return VISIBLE(doc);',
      '  }',
      '',
      '  /**',
      '   * POST bulk (ADR 0048): every item is checked first (field policies, references), then all are inserted in one',
      '   * ordered insertMany. MongoDB here runs without multi-document transactions, so if an insert fails the ones already',
      '   * written are removed again before the error is returned: all of them, or none.',
      '   */',
      `  async createMany(dtos: readonly Create${d.name}Dto[]): Promise<${d.name}ResponseDto[]> {`,
      '    const docs: Stored[] = [];',
      '    for (const item of dtos) {',
      fieldPolicy ? "      const dto = await this.writable(item, 'create');" : '      const dto = item;',
      refs.length ? '      await this.checkReferences(dto);' : undefined,
      '        const id = randomUUID();',
      d.audited ? "      const now = new Date();\n      const actor = currentContext()?.principal?.subject ?? null;" : undefined,
      '      docs.push({',
      '        _id: id,',
      `        ...toDates(structuredClone(${values(d)}) as Record<string, unknown>, ${UP(d)}_INSTANTS),`,
      tenant ? "      tenantId: currentContext()!.tenant!.id," : undefined,
      owner ? "      ownerSubject: currentContext()?.principal?.subject ?? '',"  : undefined,
      d.versionField ? `      ${d.versionField}: 1,` : undefined,
      d.softDelete ? '      deletedAt: null,' : undefined,
      d.draftable ? '      isDraft: false, draftOfId: null,' : undefined,
      d.audited ? '      createdBy: actor, createdDate: now, lastModifiedBy: actor, lastModifiedDate: now,' : undefined,
      ev ? "      _events: [this.events.pending('created')]," : undefined,
      '      });',
      '    }',
      '    try { await this.collection.insertMany(docs, { ordered: true }); } catch (err) {',
      "      await this.collection.deleteMany({ _id: { $in: docs.map(x => x._id) } } as Filter<Stored>).catch(() => undefined);",
      '      return this.store.translate(err);',
      '    }',
      '    for (const doc of docs) {',
      ev ? `      await this.events.flush(${UP(d)}_COLLECTION, ${q(d.name)}, doc._id);` : undefined,
      `      await this.audit.change('create', ${UP(d)}_RESOURCE, doc._id);`,
      '    }',
      '    return docs.map(VISIBLE);',
      '  }',
      '',
      '  /** POST bulk-delete (ADR 0048): 404 and nothing deleted unless every id is one the caller may delete. */',
      '  async removeMany(ids: readonly string[]): Promise<void> {',
      '    let found: number;',
      "    try { found = await this.collection.countDocuments({ _id: { $in: [...ids] }, ...this.scope('delete') } as Filter<Stored>); } catch (err) { return this.store.translate(err); }",
      "    if (found !== ids.length) throw new NotFoundException('Not found.');",
      '    for (const id of ids) await this.remove(id);',
      '  }',
      '',
      `  /** PUT: replaces the document's fields (id${tenant ? ', tenant' : ''}${owner ? ', owner' : ''}${d.audited ? ' and creation stamps' : ''} are kept). */`,
      `  async replace(id: string, dto: Create${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      "    const current = await this.load(id, 'update');",
      guardWrite('update'),
      checks('dto'),
      `    const next: Stored = { _id: id, ...toDates(structuredClone(${values(d)}) as Record<string, unknown>, ${UP(d)}_INSTANTS)${tenant ? ', tenantId: current[\'tenantId\']' : ''}${owner ? ', ownerSubject: current[\'ownerSubject\']' : ''}${d.audited ? ", createdBy: current['createdBy'], createdDate: current['createdDate'], lastModifiedBy: currentContext()?.principal?.subject ?? null, lastModifiedDate: new Date()" : ''}${d.versionField ? `, ${d.versionField}: (current[${q(d.versionField)}] as number) + 1` : ''}${d.softDelete ? ', deletedAt: null' : ''}${d.draftable ? ", isDraft: current['isDraft'] === true, draftOfId: current['draftOfId'] ?? null" : ''} };`,
      fieldPolicy ? `    // Fields the caller may not set keep their stored value: they are neither cleared nor reset to a default.\n    for (const k of readOnlyFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:update`)}))) { if (current[k] === undefined) delete next[k]; else next[k] = current[k]; }` : undefined,
      ev ? "    next['_events'] = [...((current['_events'] as unknown[] | undefined) ?? []), this.events.pending('updated')];" : undefined,
      "    try { await this.collection.replaceOne({ _id: id, ...this.scope('update') } as Filter<Stored>, next); } catch (err) { return this.store.translate(err); }",
      flush('id'),
      `    await this.audit.change('update', ${UP(d)}_RESOURCE, id);`,
      '    return VISIBLE(next);',
      '  }',
      '',
      '  /** PATCH: sets the top-level fields given; null removes an optional field. */',
      `  async update(id: string, dto: Update${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      guardWrite('update'),
      d.versionField ? `    const current = await this.load(id, 'update');\n    const { ${d.versionField}: expected, ...changes } = dto;\n    if (expected !== current[${q(d.versionField)}]) throw new ConflictException('The record was changed by someone else; reload it and retry.');` : "    await this.load(id, 'update');",
      checks('dto'),
      '    const set: Record<string, unknown> = {};',
      '    const unset: Record<string, true> = {};',
      `    for (const [k, value] of Object.entries(toDates(structuredClone({ ...${d.versionField ? 'changes' : 'dto'} }) as Record<string, unknown>, ${UP(d)}_INSTANTS))) {`,
      '      if (value === undefined) continue;',
      '      if (value === null) unset[k] = true; else set[k] = value;',
      '    }',
      d.audited ? "    set['lastModifiedBy'] = currentContext()?.principal?.subject ?? null;\n    set['lastModifiedDate'] = new Date();" : undefined,
      '    let doc: Stored | null;',
      '    try {',
      d.versionField
        ? `      set[${q(d.versionField)}] = expected + 1;\n      // The version in the filter makes the check and the change one atomic step: a concurrent change loses.\n      doc = await this.collection.findOneAndUpdate({ _id: id, ${d.versionField}: expected, ...this.scope('update') } as Filter<Stored>, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {})${push('updated')} }, { returnDocument: 'after' });`
        : `      doc = await this.collection.findOneAndUpdate({ _id: id, ...this.scope('update') } as Filter<Stored>, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {})${push('updated')} }, { returnDocument: 'after' });`,
      '    } catch (err) { return this.store.translate(err); }',
      d.versionField ? "    if (!doc) throw new ConflictException('The record was changed by someone else; reload it and retry.');" : "    if (!doc) throw new NotFoundException('Not found.');",
      flush('id'),
      `    await this.audit.change('update', ${UP(d)}_RESOURCE, id);`,
      '    return VISIBLE(doc);',
      '  }',
      '',
      ...(d.softDelete ? [
        '  /** Soft delete: the document stays (backups, tenant export and restore keep it) but every read leaves it out. */',
        '  async remove(id: string): Promise<void> {',
        '    let deleted: number;',
        `    try { deleted = (await this.collection.updateOne({ _id: id, ...this.scope('delete') } as Filter<Stored>, { $set: { deletedAt: new Date()${d.audited ? ", lastModifiedBy: currentContext()?.principal?.subject ?? null, lastModifiedDate: new Date()" : ''} }${push('updated')} })).modifiedCount; } catch (err) { return this.store.translate(err); }`,
        flush('id'),
        "    if (!deleted) throw new NotFoundException('Not found.');",
        d.draftable ? '    await this.dropDrafts(id);' : undefined,
        `    await this.audit.change('delete', ${UP(d)}_RESOURCE, id);`,
        '  }',
        '',
        '  /** Brings a deleted document back (delete permission). A unique value taken in the meantime answers 409. */',
        `  async restore(id: string): Promise<${d.name}ResponseDto> {`,
        '    let doc: Stored | null;',
        `    try { doc = await this.collection.findOneAndUpdate({ _id: id, ...this.scope('delete'), deletedAt: { $ne: null } } as Filter<Stored>, { $set: { deletedAt: null${d.audited ? ", lastModifiedBy: currentContext()?.principal?.subject ?? null, lastModifiedDate: new Date()" : ''} }${push('updated')} }, { returnDocument: 'after' }); } catch (err) { return this.store.translate(err); }`,
        "    if (!doc) throw new NotFoundException('Not found.');",
        flush('id'),
        `    await this.audit.change('restore', ${UP(d)}_RESOURCE, id);`,
        '    return VISIBLE(doc);',
        '  }',
      ] : [
        '  async remove(id: string): Promise<void> {',
        '    let deleted: number;',
        ev
          ? "    // Kept for a moment, invisible to every read, to carry its 'deleted' event; the flush removes it.\n    try { deleted = (await this.collection.updateOne({ _id: id, ...this.scope('delete') } as Filter<Stored>, { $set: { _deleting: true }, $push: { _events: this.events.pending('deleted') } } as never)).modifiedCount; } catch (err) { return this.store.translate(err); }"
          : "    try { deleted = (await this.collection.deleteOne({ _id: id, ...this.scope('delete') } as Filter<Stored>)).deletedCount; } catch (err) { return this.store.translate(err); }",
        "    if (!deleted) throw new NotFoundException('Not found.');",
        flush('id'),
        d.draftable ? '    await this.dropDrafts(id);' : undefined,
        `    await this.audit.change('delete', ${UP(d)}_RESOURCE, id);`,
        '  }',
      ]),
      '',
      ...(d.draftable ? [
        `  /** What a draft copies from its original and publishes back: the fields, not the id, version${owner ? ', owner' : ''} or stamps. */`,
        `  private static readonly CONTENT = [${d.fields.filter(f => !f.version).map(f => q(f.name)).join(', ')}] as const;`,
        '',
        `  /** Copies a document into a new draft owned by the caller (update permission). The original is unchanged until the draft is published. */`,
        `  async draft(id: string): Promise<${d.name}ResponseDto> {`,
        "    const original = await this.load(id, 'update');",
        `    if (original['isDraft'] === true) throw new BadRequestException(${q(`This ${d.name} is a draft already; change it or publish it.`)});`,
        d.audited ? "    const now = new Date();\n    const actor = currentContext()?.principal?.subject ?? null;" : undefined,
        '    const doc: Stored = {',
        '      _id: randomUUID(),',
        `      ...Object.fromEntries(${d.name}DocumentService.CONTENT.filter(k => original[k] !== undefined).map(k => [k, structuredClone(original[k])])),`,
        tenant ? "      tenantId: original['tenantId']," : undefined,
        owner ? "      ownerSubject: currentContext()?.principal?.subject ?? '',"  : undefined,
        d.versionField ? `      ${d.versionField}: 1,` : undefined,
        d.softDelete ? '      deletedAt: null,' : undefined,
        '      isDraft: true, draftOfId: id,',
        ev ? "      _events: [this.events.pending('created')]," : undefined,
        d.audited ? '      createdBy: actor, createdDate: now, lastModifiedBy: actor, lastModifiedDate: now,' : undefined,
        '    };',
        "    try { await this.collection.insertOne(doc); } catch (err) { return this.store.translate(err); }",
        flush('doc._id'),
        `    await this.audit.change('draft', ${UP(d)}_RESOURCE, doc._id);`,
        '    return VISIBLE(doc);',
        '  }',
        '',
        '  /**',
        "   * Publishes a draft: its fields replace the original's and the draft is removed. Fields the caller may not set",
        '   * keep their stored value. Without a transaction the two steps are separate: if removing the draft fails, it stays',
        '   * and publishing it again writes the same content.',
        '   */',
        `  async publish(id: string): Promise<${d.name}ResponseDto> {`,
        "    const draft = await this.load(id, 'update');",
        `    if (draft['isDraft'] !== true) throw new BadRequestException(${q(`This ${d.name} is not a draft.`)});`,
        "    const originalId = draft['draftOfId'] as string | null;",
        '    if (!originalId) {',
        `      try { await this.collection.updateOne({ _id: id, ...this.scope('update') } as Filter<Stored>, { $set: { isDraft: false${d.audited ? ", lastModifiedBy: currentContext()?.principal?.subject ?? null, lastModifiedDate: new Date()" : ''} }${push('updated')} }); } catch (err) { return this.store.translate(err); }`,
        ev ? `  ${flush('id')}` : undefined,
        `      await this.audit.change('publish', ${UP(d)}_RESOURCE, id);`,
        '      return this.findOne(id);',
        '    }',
        "    const original = await this.load(originalId, 'update');",
        fieldPolicy ? `    const keep = new Set<string>(readOnlyFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:update`)})));` : '    const keep = new Set<string>();',
        '    const next: Stored = { ...original };',
        `    for (const k of ${d.name}DocumentService.CONTENT) {`,
        '      if (keep.has(k)) continue;',
        '      if (draft[k] === undefined) delete next[k]; else next[k] = draft[k];',
        '    }',
        d.versionField ? `    next[${q(d.versionField)}] = (original[${q(d.versionField)}] as number) + 1;` : undefined,
        d.audited ? "    next['lastModifiedBy'] = currentContext()?.principal?.subject ?? null;\n    next['lastModifiedDate'] = new Date();" : undefined,
        ev ? "    next['_events'] = [...((original['_events'] as unknown[] | undefined) ?? []), this.events.pending('updated')];" : undefined,
        '    let matched: number;',
        d.versionField
          ? `    // The original's version in the filter: a change made to it since the draft was loaded wins, and this answers 409.\n    try { matched = (await this.collection.replaceOne({ _id: originalId, ${d.versionField}: original[${q(d.versionField)}], ...this.scope('update') } as Filter<Stored>, next)).matchedCount; } catch (err) { return this.store.translate(err); }\n    if (!matched) throw new ConflictException('The record was changed by someone else; reload it and retry.');`
          : "    try { matched = (await this.collection.replaceOne({ _id: originalId, ...this.scope('update') } as Filter<Stored>, next)).matchedCount; } catch (err) { return this.store.translate(err); }\n    if (!matched) throw new NotFoundException('Not found.');",
        ev
          ? "    try { await this.collection.updateOne({ _id: id, isDraft: true } as Filter<Stored>, { $set: { _deleting: true }, $push: { _events: this.events.pending('deleted') } } as never); } catch (err) { return this.store.translate(err); }"
          : "    try { await this.collection.deleteOne({ _id: id, isDraft: true } as Filter<Stored>); } catch (err) { return this.store.translate(err); }",
        flush('originalId'),
        flush('id'),
        `    await this.audit.change('publish', ${UP(d)}_RESOURCE, originalId);`,
        '    return VISIBLE(next);',
        '  }',
        '',
        "  /** Drafts of a deleted document go with it (whoever owns them): there is nothing left to publish them to. */",
        '  private async dropDrafts(id: string): Promise<void> {',
        ev ? lines(
          `    const filter = { draftOfId: id, isDraft: true, _deleting: { $exists: false }${tenant ? ", tenantId: currentContext()!.tenant!.id" : ''} } as Filter<Stored>;`,
          '    try {',
          '      // One by one: each draft carries its own deleted event.',
          '      for (const draft of await this.collection.find(filter, { projection: { _id: 1 } }).toArray()) {',
          "        await this.collection.updateOne({ _id: draft._id } as Filter<Stored>, { $set: { _deleting: true }, $push: { _events: this.events.pending('deleted') } } as never);",
          `        await this.events.flush(${UP(d)}_COLLECTION, ${q(d.name)}, draft._id);`,
          '      }',
          '    } catch (err) { return this.store.translate(err); }',
        ) : `    try { await this.collection.deleteMany({ draftOfId: id, isDraft: true${tenant ? ", tenantId: currentContext()!.tenant!.id" : ''} } as Filter<Stored>); } catch (err) { return this.store.translate(err); }`,
        '  }',
        '',
      ] : []),
      ...(refs.length ? [
        '  /** Each reference given must name a record the caller can read (same tenant, row and read policies); otherwise 400. */',
        `  private async checkReferences(dto: { ${refs.map(f => `readonly ${f.name}?: string | null`).join('; ')} }): Promise<void> {`,
        ...refs.flatMap(f => [
          `    if (typeof dto.${f.name} === 'string') {`,
          `      let target: unknown;`,
          `      try { target = await this.${f.reference!.entity[0]!.toLowerCase() + f.reference!.entity.slice(1)}Refs.findOne(dto.${f.name}); } catch (err) {`,
          `        if (err instanceof NotFoundException) throw new BadRequestException(${q(`${f.name}: no ${f.reference!.entity} with that id`)});`,
          '        throw err;',
          '      }',
          '      // A draft (@Draftable) is a working copy that publish replaces: references point at published records only.',
          `      if ((target as { isDraft?: unknown }).isDraft === true) throw new BadRequestException(${q(`${f.name}: that ${f.reference!.entity} is a draft; refer to the published record`)});`,
          '    }',
        ]),
        '  }',
        '',
      ] : []),
      ...(fieldPolicy ? [
        '  /** Drops the fields the caller may not set (field policies) and audits the attempt; the stored values are kept. */',
        "  private async writable<T extends object>(dto: T, action: 'create' | 'update'): Promise<T> {",
        `    const result = writable(dto, readOnlyFields(${q(d.kebab)}, currentRoles(\`${d.kebab}:\${action}\`)));`,
        `    if (result.ignored.length) await this.audit.security('policy.fields.ignored', 'failure', { resource: ${UP(d)}_RESOURCE, fields: result.ignored });`,
        '    return result.dto;',
        '  }',
        '',
      ] : []),
      "  private async load(id: string, action: 'update' | 'delete'): Promise<Stored> {",
      '    let doc: Stored | null;',
      '    try { doc = await this.collection.findOne({ _id: id, ...this.scope(action) } as Filter<Stored>); } catch (err) { return this.store.translate(err); }',
      "    if (!doc) throw new NotFoundException('Not found.');",
      '    return doc;',
      '  }',
    ] : []),
    '}',
  ));
}

/** modules/core/documents/<entity>/controllers/<entity>.controller.generated.ts */
export function documentController(d: DocumentEntityModel, m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const P = `${UP(d)}_PERMISSIONS`;
  const guard = (a: string) => d.publicActions.includes(a as never) ? '  @Public()' : `  @RequirePermission(${P}.${a})`;
  const writes = d.actions.includes('create');
  const resp = [
    "  @api.ApiBadRequestResponse({ description: 'Invalid input' })",
    ...(d.publicActions.length === d.actions.length ? [] : ["  @api.ApiUnauthorizedResponse({ description: 'Missing or invalid token' })", "  @api.ApiForbiddenResponse({ description: 'Not allowed' })"]),
    "  @api.ApiServiceUnavailableResponse({ description: 'Document store not available' })",
  ];
  const idPipe = "@Param('id', new ParseUUIDPipe()) id: string";
  const security = [d.publicActions.length ? 'Public' : '', d.publicActions.length < d.actions.length ? 'RequirePermission' : '', shared && d.scope === 'global' ? 'TenantScope' : ''].filter(Boolean).join(', ');
  const params = [
    "  @api.ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 0, default: 0 } })",
    `  @api.ApiQuery({ name: 'size', required: false, schema: { type: 'integer', minimum: 1, maximum: ${m.security.maxPageSize}, default: ${Math.min(20, m.security.maxPageSize)} } })`,
    `  @api.ApiQuery({ name: 'sort', required: false, isArray: true, description: ${q('field,asc|desc; sortable: ' + d.sortable.join(', '))} })`,
    ...d.filters.flatMap(f => f.ops.map(op => `  @api.ApiQuery({ name: ${q(`${f.name}.${op}`)}, required: false, schema: { type: 'string' } })`)),
  ];
  return file(lines(
    GENERATED_TS,
    `import { ${['Body', 'Controller', writes ? 'Delete' : '', documentIncludes(d, m).length ? 'ForbiddenException' : '', 'Get', writes ? 'HttpCode' : '', 'Param', 'ParseUUIDPipe', writes ? 'Patch' : '', writes ? 'Post' : '', writes ? 'Put' : '', 'Query'].filter(x => x && (writes || x !== 'Body')).join(', ')} } from '@nestjs/common';`,
    "import * as api from '@nestjs/swagger';",
    `import { ${security} } from '${SRC_FROM_DOC}security/decorators.generated.js';`,
    `import { parseAggregateQuery, ${documentIncludes(d, m).length ? 'parseInclude, ' : ''}parseListQuery, type ListSpec } from '${SRC_FROM_DOC}common/query/list-query.generated.js';`,
    m.search && searchableDocuments(m).includes(d) ? `import { parseSearchQuery } from '${SRC_FROM_DOC}search/search-client.generated.js';` : undefined,
    d.fields.some(f => f.access) || documentIncludes(d, m).length ? `import { ${['currentRoles', d.fields.some(f => f.access) ? 'hiddenFields' : '', documentIncludes(d, m).length ? 'isAllowed' : ''].filter(Boolean).join(', ')} } from '${SRC_FROM_DOC}security/policies/policies.generated.js';` : undefined,
    writes ? "import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsUUID, ValidateNested } from 'class-validator';\nimport { Type } from 'class-transformer';" : undefined,
    `import { ${d.name}DocumentService } from '../services/${d.kebab}.service.generated.js';`,
    `import { ${[writes ? `Create${d.name}Dto, Update${d.name}Dto, ` : '']}${d.name}PageDto, ${d.name}ResponseDto, ${UP(d)}_LIST_SPEC${d.publicActions.length < d.actions.length ? `, ${P}` : ''} } from '../dto/${d.kebab}.dto.generated.js';`,
    '',
    writes ? lines(
      `/** Body of POST /api/${d.resource}/bulk. Each item is checked like a single create (unknown properties refused). */`,
      `export class Bulk${d.name}CreateDto {`,
      `  @api.ApiProperty({ type: [Create${d.name}Dto], minItems: 1, maxItems: 100 })`,
      '  @IsArray()',
      '  @ArrayMinSize(1)',
      '  @ArrayMaxSize(100)',
      '  @ValidateNested({ each: true })',
      `  @Type(() => Create${d.name}Dto)`,
      `  items!: Create${d.name}Dto[];`,
      '}',
      '',
      `/** Body of POST /api/${d.resource}/bulk-delete. */`,
      `export class Bulk${d.name}DeleteDto {`,
      "  @api.ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 100, uniqueItems: true })",
      '  @IsArray()',
      '  @ArrayMinSize(1)',
      '  @ArrayMaxSize(100)',
      '  @ArrayUnique()',
      "  @IsUUID('all', { each: true })",
      '  ids!: string[];',
      '}',
      '',
    ) : undefined,
    `@api.ApiTags(${q(d.name)})`,
    d.publicActions.length === d.actions.length ? undefined : '@api.ApiBearerAuth()',
    shared ? (d.scope === 'global'
      ? `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: false, description: 'Tenant id; optional for shared reference data' })\n@TenantScope('global')`
      : `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: true, description: 'Tenant id (a tenant you are a member of)' })`) : undefined,
    `@Controller(${q(d.resource)})`,
    `export class ${d.name}DocumentController {`,
    `  constructor(private readonly service: ${d.name}DocumentService) {}`,
    '',
    '  @Get()',
    guard('read'),
    ...params,
    `  @api.ApiOkResponse({ type: ${d.name}PageDto })`,
    ...resp,
    ...(documentIncludes(d, m).length ? [
      `  @api.ApiQuery({ name: 'include', required: false, schema: { type: 'string' }, description: 'Comma-separated references to return in full: ${documentIncludes(d, m).map(i => i.name).join(', ')}' })`,
      "  @api.ApiForbiddenResponse({ description: 'Not allowed to read an included relation' })",
      `  async findAll(@Query() query: Record<string, unknown>): Promise<${d.name}PageDto> {`,
      '    const { include: rawInclude, ...rest } = query;',
      '    const include = this.includes(rawInclude);',
      d.fields.some(f => f.access)
        ? `    const page = await this.service.findAll(parseListQuery(rest, ${UP(d)}_LIST_SPEC as unknown as ListSpec, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)}))));`
        : `    const page = await this.service.findAll(parseListQuery(rest, ${UP(d)}_LIST_SPEC as unknown as ListSpec));`,
      `    return (include.length ? { ...page, items: await this.service.expand(page.items, include) } : page) as ${d.name}PageDto;`,
      '  }',
    ] : [
    `  findAll(@Query() query: Record<string, unknown>): Promise<${d.name}PageDto> {`,
    d.fields.some(f => f.access)
      ? `    // Fields hidden from the caller cannot be filtered or sorted on (that would reveal their values).\n    return this.service.findAll(parseListQuery(query, ${UP(d)}_LIST_SPEC as unknown as ListSpec, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)})))) as Promise<${d.name}PageDto>;`
      : `    return this.service.findAll(parseListQuery(query, ${UP(d)}_LIST_SPEC as unknown as ListSpec)) as Promise<${d.name}PageDto>;`,
    '  }',
    ]),
    '',
    "  @Get('aggregate')",
    guard('read'),
    "  @api.ApiOperation({ summary: 'Count, sum, avg, min or max over the documents a list with the same filters returns, optionally grouped' })",
    "  @api.ApiQuery({ name: 'fn', required: false, schema: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'], default: 'count' } })",
    "  @api.ApiQuery({ name: 'field', required: false, schema: { type: 'string' }, description: 'Numeric field to measure (not for count)' })",
    "  @api.ApiQuery({ name: 'groupBy', required: false, schema: { type: 'string' }, description: 'Field to group by (at most 100 groups, largest first)' })",
    "  @api.ApiOkResponse({ schema: { type: 'object', required: ['fn', 'field', 'groupBy'], properties: { fn: { type: 'string' }, field: { type: 'string', nullable: true }, groupBy: { type: 'string', nullable: true }, value: { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] }, truncated: { type: 'boolean' }, groups: { type: 'array', items: { type: 'object', properties: { key: {}, value: { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] } } } } } } })",
    ...resp,
    '  aggregate(@Query() query: Record<string, unknown>): Promise<unknown> {',
    d.fields.some(f => f.access)
      ? `    // Hidden fields can be neither filtered, measured nor grouped by.\n    return this.service.aggregate(parseAggregateQuery(query, ${UP(d)}_LIST_SPEC as unknown as ListSpec, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)}))));`
      : `    return this.service.aggregate(parseAggregateQuery(query, ${UP(d)}_LIST_SPEC as unknown as ListSpec));`,
    '  }',
    '',
    ...(m.search && searchableDocuments(m).includes(d) ? [
      "  @Get('search')",
      guard('read'),
      "  @api.ApiQuery({ name: 'q', required: true, schema: { type: 'string', maxLength: 200 }, description: 'Words to find (simple query syntax: quoted phrases, -word, prefix*)' })",
      "  @api.ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 0 } })",
      `  @api.ApiQuery({ name: 'size', required: false, schema: { type: 'integer', minimum: 1, maximum: ${Math.min(50, m.security.maxPageSize)} } })`,
      `  @api.ApiOkResponse({ type: ${d.name}PageDto })`,
      "  @api.ApiServiceUnavailableResponse({ description: 'Search engine not available' })",
      ...resp,
      `  search(@Query() query: Record<string, unknown>): Promise<${d.name}PageDto> {`,
      `    const { text, page, size } = parseSearchQuery(query, ${m.security.maxPageSize});`,
      `    return this.service.search(text, page, size) as Promise<${d.name}PageDto>;`,
      '  }',
      '',
    ] : []),
    "  @Get(':id')",
    guard('read'),
    `  @api.ApiOkResponse({ type: ${d.name}ResponseDto })`,
    "  @api.ApiNotFoundResponse({ description: 'Not found' })",
    ...resp,
    ...(documentIncludes(d, m).length ? [
      `  @api.ApiQuery({ name: 'include', required: false, schema: { type: 'string' }, description: 'Comma-separated references to return in full: ${documentIncludes(d, m).map(i => i.name).join(', ')}' })`,
      "  @api.ApiForbiddenResponse({ description: 'Not allowed to read an included relation' })",
      `  async findOne(${idPipe}, @Query('include') rawInclude?: unknown): Promise<${d.name}ResponseDto> {`,
      '    const include = this.includes(rawInclude);',
      '    const record = await this.service.findOne(id);',
      `    return include.length ? (await this.service.expand([record], include))[0] as unknown as ${d.name}ResponseDto : record;`,
      '  }',
      '',
      `  private static readonly INCLUDES: Readonly<Record<string, string | null>> = { ${documentIncludes(d, m).map(i => `${i.name}: ${i.permission === null ? 'null' : q(i.permission)}`).join(', ')} };`,
      '',
      '  /** Validates `include` and checks that the caller may read every target it names (403 otherwise). */',
      '  private includes(raw: unknown): string[] {',
      `    const include = parseInclude(raw, ${d.name}DocumentController.INCLUDES);`,
      '    for (const name of include) {',
      `      const permission = ${d.name}DocumentController.INCLUDES[name];`,
      "      if (permission && !isAllowed(currentRoles(permission), permission)) throw new ForbiddenException(`You do not have permission to read '${name}'.`);",
      '    }',
      '    return include;',
      '  }',
    ] : [
    `  findOne(${idPipe}): Promise<${d.name}ResponseDto> {`,
    '    return this.service.findOne(id);',
    '  }',
    ]),
    ...(writes ? [
      '',
      '  @Post()',
      guard('create'),
      `  @api.ApiCreatedResponse({ type: ${d.name}ResponseDto })`,
      "  @api.ApiConflictResponse({ description: 'Duplicate unique value' })",
      ...resp,
      `  create(@Body() dto: Create${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      '    return this.service.create(dto);',
      '  }',
      '',
      "  @Post('bulk')",
      guard('create'),
      "  @api.ApiOperation({ summary: 'Create up to 100 documents: all of them, or none' })",
      `  @api.ApiCreatedResponse({ type: [${d.name}ResponseDto] })`,
      "  @api.ApiConflictResponse({ description: 'Duplicate unique value; nothing was created' })",
      ...resp,
      `  createMany(@Body() body: Bulk${d.name}CreateDto): Promise<${d.name}ResponseDto[]> {`,
      '    return this.service.createMany(body.items);',
      '  }',
      '',
      "  @Post('bulk-delete')",
      guard('delete'),
      '  @HttpCode(204)',
      "  @api.ApiOperation({ summary: 'Delete up to 100 documents: all of them, or none (404 if one is not found)' })",
      "  @api.ApiNoContentResponse({ description: 'Deleted' })",
      "  @api.ApiNotFoundResponse({ description: 'One of the documents was not found; nothing was deleted' })",
      ...resp,
      `  async removeMany(@Body() body: Bulk${d.name}DeleteDto): Promise<void> {`,
      '    await this.service.removeMany(body.ids);',
      '  }',
      '',
      "  @Put(':id')",
      guard('update'),
      `  @api.ApiOkResponse({ type: ${d.name}ResponseDto })`,
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      "  @api.ApiConflictResponse({ description: 'Duplicate unique value' })",
      ...resp,
      `  replace(${idPipe}, @Body() dto: Create${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      '    return this.service.replace(id, dto);',
      '  }',
      '',
      "  @Patch(':id')",
      guard('update'),
      `  @api.ApiOkResponse({ type: ${d.name}ResponseDto })`,
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      "  @api.ApiConflictResponse({ description: 'Duplicate unique value' })",
      ...resp,
      `  update(${idPipe}, @Body() dto: Update${d.name}Dto): Promise<${d.name}ResponseDto> {`,
      '    return this.service.update(id, dto);',
      '  }',
      '',
      "  @Delete(':id')",
      guard('delete'),
      '  @HttpCode(204)',
      "  @api.ApiNoContentResponse({ description: 'Deleted' })",
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      ...resp,
      `  remove(${idPipe}): Promise<void> {`,
      '    return this.service.remove(id);',
      '  }',
      ...(d.draftable ? [
        '',
        "  @Post(':id/draft')",
        guard('update'),
        `  @api.ApiCreatedResponse({ type: ${d.name}ResponseDto, description: 'The new draft' })`,
        "  @api.ApiNotFoundResponse({ description: 'Not found' })",
        ...resp,
        `  draft(${idPipe}): Promise<${d.name}ResponseDto> {`,
        '    return this.service.draft(id);',
        '  }',
        '',
        "  @Post(':id/publish')",
        guard('update'),
        '  @HttpCode(200)',
        `  @api.ApiOkResponse({ type: ${d.name}ResponseDto, description: 'The published document' })`,
        "  @api.ApiNotFoundResponse({ description: 'Not found' })",
        "  @api.ApiConflictResponse({ description: 'Duplicate unique value, or the original changed' })",
        ...resp,
        `  publish(${idPipe}): Promise<${d.name}ResponseDto> {`,
        '    return this.service.publish(id);',
        '  }',
      ] : []),
      ...(d.softDelete ? [
        '',
        "  @Post(':id/restore')",
        guard('delete'),
        '  @HttpCode(200)',
        `  @api.ApiOkResponse({ type: ${d.name}ResponseDto })`,
        "  @api.ApiNotFoundResponse({ description: 'Not found or not deleted' })",
        "  @api.ApiConflictResponse({ description: 'Duplicate unique value' })",
        ...resp,
        `  restore(${idPipe}): Promise<${d.name}ResponseDto> {`,
        '    return this.service.restore(id);',
        '  }',
      ] : []),
    ] : []),
    '}',
  ));
}

/** apps/api/src/documents/documents.module.generated.ts — the store and every document entity's API. */
export function documentsModule(m: ProjectModel): string {
  const base = (d: DocumentEntityModel) => `../modules/${m.domain}/documents/${d.kebab}`;
  return file(lines(
    GENERATED_TS,
    "import { Global, Module } from '@nestjs/common';",
    "import { MongoStore } from './mongo-store.generated.js';",
    anyTracked(m) ? "import { DocumentEvents } from './document-events.generated.js';" : undefined,
    ...docs(m).flatMap(d => [
      `import { ${d.name}DocumentController } from '${base(d)}/controllers/${d.kebab}.controller.generated.js';`,
      `import { ${d.name}DocumentService } from '${base(d)}/services/${d.kebab}.service.generated.js';`,
    ]),
    ...referencedModules(m).map(r => `import { ${r.name}Module } from '../modules/${m.domain}/entities/${r.kebab}/${r.kebab}.module.js';`),
    '',
    '@Global()',
    '@Module({',
    referencedModules(m).length ? `  // References from documents are checked through these modules' services (read rules apply).\n  imports: [${referencedModules(m).map(r => `${r.name}Module`).join(', ')}],` : undefined,
    `  controllers: [${docs(m).map(d => `${d.name}DocumentController`).join(', ')}],`,
    `  providers: [MongoStore, ${anyTracked(m) ? 'DocumentEvents, ' : ''}${docs(m).map(d => `${d.name}DocumentService`).join(', ')}],`,
    `  exports: [MongoStore, ${anyTracked(m) ? 'DocumentEvents, ' : ''}${docs(m).map(d => `${d.name}DocumentService`).join(', ')}],`,
    '})',
    'export class DocumentsModule {}',
  ));
}

/**
 * apps/api/src/documents/document-events.generated.ts — change events for document entities (ADR 0044 part 10).
 * MongoDB without a replica set has no multi-document transactions, so each write stores its event inside the changed
 * document (one atomic write). The event is then copied into the PostgreSQL outbox (event_id is unique, so a copy made
 * twice is one event) and removed from the document; a sweep finishes whatever a crash or outage left behind. From the
 * outbox on, document events travel exactly like relational ones.
 */
export function documentEvents(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const searched = m.search ? searchableDocuments(m).map(d => d.name) : [];
  return file(lines(
    GENERATED_TS,
    "import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';",
    "import { randomUUID } from 'node:crypto';",
    "import { DataSource } from 'typeorm';",
    "import { DOCUMENT_COLLECTIONS } from './collections.generated.js';",
    "import { MongoStore } from './mongo-store.generated.js';",
    '',
    "export type DocumentChange = 'created' | 'updated' | 'deleted';",
    'export interface PendingEvent { eventId: string; action: DocumentChange; occurredAt: Date }',
    "type Carrier = { _id: string; _events?: PendingEvent[]; _deleting?: boolean; tenantId?: string };",
    '',
    searched.length ? `/** Document entities whose changes are queued for the search index. */\nconst SEARCHED = new Set<string>(${JSON.stringify(searched)});\n` : undefined,
    '/** How often the sweep looks for events a request could not hand over (milliseconds). */',
    'const SWEEP_MS = 5_000;',
    '',
    '@Injectable()',
    'export class DocumentEvents implements OnApplicationBootstrap, OnApplicationShutdown {',
    "  private readonly logger = new Logger('DocumentEvents');",
    '  private timer: NodeJS.Timeout | undefined;',
    '  private sweeping = false;',
    '',
    '  constructor(private readonly store: MongoStore, private readonly data: DataSource) {}',
    '',
    '  /** A new event, to be written by the same update as the change it describes. */',
    '  pending(action: DocumentChange): PendingEvent {',
    '    return { eventId: randomUUID(), action, occurredAt: new Date() };',
    '  }',
    '',
    '  /** Hands a document\'s pending events to the outbox. Never throws: what fails here, the sweep does later. */',
    '  async flush(collection: string, resource: string, id: string): Promise<void> {',
    '    try {',
    '      const coll = this.store.collection<Carrier>(collection);',
    '      const doc = await coll.findOne({ _id: id }, { projection: { _events: 1, _deleting: 1, tenantId: 1 } });',
    '      const events = doc?._events ?? [];',
    '      if (!doc || (!events.length && !doc._deleting)) return;',
    '      for (const e of events) {',
    !m.messaging ? undefined : multi
      ? "        await this.data.query('INSERT INTO outbox_event (event_id, occurred_at, tenant_id, resource, action, resource_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id) DO NOTHING', [e.eventId, e.occurredAt, doc.tenantId ?? null, resource, e.action, id]);"
      : "        await this.data.query('INSERT INTO outbox_event (event_id, occurred_at, resource, action, resource_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id) DO NOTHING', [e.eventId, e.occurredAt, resource, e.action, id]);",
    '      }',
    searched.length ? lines(
      '      // Search (part 11): one queue row per flush; the indexer reads the current document, so duplicates are harmless.',
      `      if (events.length && SEARCHED.has(resource)) await this.data.query(${q(`INSERT INTO search_queue (resource, resource_id${multi ? ', tenant_id' : ''}) VALUES ($1, $2${multi ? ', $3' : ''})`)}, [resource, id${multi ? ', doc.tenantId ?? null' : ''}]);`,
    ) : undefined,
    '      // A deleted document was kept only to carry its last event; once that is in the outbox it goes.',
    '      if (doc._deleting) await coll.deleteOne({ _id: id, _deleting: true });',
    '      else await coll.updateOne({ _id: id }, { $pull: { _events: { eventId: { $in: events.map(e => e.eventId) } } } });',
    '    } catch (err) {',
    '      this.logger.warn(`events of ${collection}/${id} left for the sweep: ${(err as Error).message}`);',
    '    }',
    '  }',
    '',
    '  onApplicationBootstrap(): void {',
    '    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);',
    '    this.timer.unref();',
    '  }',
    '',
    '  onApplicationShutdown(): void {',
    '    if (this.timer) clearInterval(this.timer);',
    '  }',
    '',
    '  /** Finds documents that still hold events (or are waiting to be removed) and hands them over. */',
    '  async sweep(): Promise<void> {',
    '    if (this.sweeping) return;',
    '    this.sweeping = true;',
    '    try {',
    '      for (const spec of DOCUMENT_COLLECTIONS) {',
    '        if (!spec.events) continue;',
    '        const stuck = await this.store.collection<Carrier>(spec.name).find({ $or: [{ \'_events.0\': { $exists: true } }, { _deleting: true }] }, { projection: { _id: 1 } }).limit(500).toArray();',
    '        for (const doc of stuck) await this.flush(spec.name, spec.events, doc._id);',
    '      }',
    '    } catch (err) {',
    "      this.logger.warn(`sweep failed: ${(err as Error).message}`);",
    '    } finally {',
    '      this.sweeping = false;',
    '    }',
    '  }',
    '}',
  ));
}

// ---------------------------------------------------------------------------------------------------------------
// Infrastructure and disaster recovery
// ---------------------------------------------------------------------------------------------------------------

/** infrastructure/docker/mongo-init.generated.js — creates the API's user: readWrite and collMod on its database only. */
export function mongoInit(m: ProjectModel): string {
  return file(lines(
    '// GENERATED by StackFoundry. Runs once, when the MongoDB volume is empty (docker-entrypoint-initdb.d).',
    '// The API connects as its own user with readWrite and collMod (validators) on its database only; root stays for operators.',
    "const database = process.env.MONGO_DATABASE || " + q(documentDatabase(m)) + ';',
    "const user = process.env.MONGO_APP_USER || 'api';",
    'const password = process.env.MONGO_APP_PASSWORD;',
    "if (!password || password.length < 16) throw new Error('MONGO_APP_PASSWORD must be set (at least 16 characters)');",
    "// readWrite, plus collMod on this database only: the API keeps each collection's validator in step at start-up.",
    "db.getSiblingDB(database).createRole({ role: 'schemaValidator', privileges: [{ resource: { db: database, collection: '' }, actions: ['collMod'] }], roles: [] });",
    "db.getSiblingDB(database).createUser({ user, pwd: password, roles: [{ role: 'readWrite', db: database }, { role: 'schemaValidator', db: database }] });",
    'const backupPassword = process.env.MONGO_BACKUP_PASSWORD;',
    "if (!backupPassword || backupPassword.length < 16) throw new Error('MONGO_BACKUP_PASSWORD must be set (at least 16 characters)');",
    "db.getSiblingDB('admin').createUser({ user: 'backup', pwd: backupPassword, roles: [{ role: 'backup', db: 'admin' }, { role: 'restore', db: 'admin' }] });",
  ));
}

/** disaster-recovery/mongodb/backup-mongodb.generated.sh — an encrypted, checksummed mongodump archive. */
export function mongoBackupScript(m: ProjectModel): string {
  return file(`#!/usr/bin/env bash
# GENERATED by StackFoundry. Backs up the document store (ADR 0044): mongodump of ${q(m.name)}'s database as one
# gzip archive, encrypted with age to BACKUP_AGE_RECIPIENT, with a SHA-256 checksum. Plain archives never touch disk.
set -euo pipefail
: "\${MONGO_BACKUP_URL:?MONGO_BACKUP_URL (a user with the backup role) is required}"
: "\${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required}"
database="\${MONGO_DATABASE:-${documentDatabase(m)}}"
dir="\${BACKUP_DIR:-./backups}/mongodb"
mkdir -p "$dir"
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$dir/$database-$stamp.archive.gz.age"
mongodump --uri="$MONGO_BACKUP_URL" --db="$database" --archive --gzip | age -r "$BACKUP_AGE_RECIPIENT" > "$out.partial"
mv "$out.partial" "$out"
sha256sum "$out" > "$out.sha256"
echo "$out"
`);
}

/** disaster-recovery/mongodb/restore-mongodb.generated.sh — verifies and restores an archive (drops what it replaces). */
export function mongoRestoreScript(m: ProjectModel): string {
  return file(`#!/usr/bin/env bash
# GENERATED by StackFoundry. Restores the document store from an archive made by backup-mongodb.generated.sh:
# checks the SHA-256, decrypts with BACKUP_AGE_IDENTITY and restores into MONGO_DATABASE (or
# RESTORE_TARGET_DATABASE, to restore beside the live data first). Collections in the archive replace the target's.
set -euo pipefail
archive="\${1:?usage: restore-mongodb.generated.sh <archive.gz.age>}"
: "\${MONGO_RESTORE_URL:?MONGO_RESTORE_URL (a user with the restore role) is required}"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
source_db="\${MONGO_DATABASE:-${documentDatabase(m)}}"
target_db="\${RESTORE_TARGET_DATABASE:-$source_db}"
[[ "$target_db" =~ ^[A-Za-z0-9_-]{1,63}$ ]] || { echo "invalid target database" >&2; exit 2; }
if [[ -f "$archive.sha256" ]]; then sha256sum -c --status "$archive.sha256" || { echo "checksum mismatch: $archive" >&2; exit 3; }
else echo "no checksum next to $archive" >&2; exit 3; fi
age -d -i "$BACKUP_AGE_IDENTITY" "$archive" | mongorestore --uri="$MONGO_RESTORE_URL" --archive --gzip --drop \\
  --nsFrom="$source_db.*" --nsTo="$target_db.*" --nsInclude="$source_db.*"
echo "restored $archive into $target_db"
`);
}

/** disaster-recovery/runbooks/mongodb-recovery.md (scaffold, yours to adapt). */
export function mongoRunbook(m: ProjectModel): string {
  return file(lines(
    `# MongoDB recovery (${m.name})`,
    '',
    `The @Document entities (${docs(m).map(d => d.name).join(', ')}) live in MongoDB; everything else is in PostgreSQL.`,
    'Back up both stores on the same schedule. The audit log (PostgreSQL) records document changes, not their contents.',
    '',
    '## Backup',
    '',
    '`disaster-recovery/mongodb/backup-mongodb.generated.sh` writes `<database>-<UTC time>.archive.gz.age` and its',
    '`.sha256`. It needs `MONGO_BACKUP_URL` (the `backup` user) and `BACKUP_AGE_RECIPIENT`. Copy both files off-site.',
    '',
    '## Restore',
    '',
    '1. Stop the API (or scale it to zero) so no writes land during the restore.',
    '2. Optionally restore beside the live data first: `RESTORE_TARGET_DATABASE=<name>_check` and inspect it.',
    '3. `disaster-recovery/mongodb/restore-mongodb.generated.sh <archive>` with `MONGO_RESTORE_URL` and',
    '   `BACKUP_AGE_IDENTITY`. The checksum is verified first; collections in the archive replace the live ones.',
    '4. Start the API: it re-applies validators and indexes at start-up and refuses to start if MongoDB is unreachable.',
    '5. If PostgreSQL was restored to another point in time, records that reference documents by id may point at',
    '   documents that did not exist then (there are no cross-store foreign keys). Reconcile from the audit log.',
    '',
    '## Drill',
    '',
    '`npm run test:dr` includes a document-store drill: back up, delete, restore and compare document counts.',
    ...(m.tenancy.mode !== 'single' ? [
      '',
      '## One tenant',
      '',
      '`export-tenant.generated.sh` includes the tenant\'s documents (`documents/<collection>.jsonl`, canonical Extended',
      'JSON, counted in the manifest); it needs `MONGO_URL` and `MONGO_DATABASE`.',
      '',
      'To bring one tenant\'s documents back to a backup: `RESTORE_CONFIRM=<tenant-id>',
      'disaster-recovery/mongodb/restore-tenant-documents.generated.sh <tenant-id> <archive>`. It restores the archive',
      'beside the live data, replaces only that tenant\'s documents and drops the side database. Run it from a checkout',
      `with ${stackOf(m).documents.prepared}, with \`MONGO_RESTORE_URL\`, \`MONGO_URL\` and`,
      '`BACKUP_AGE_IDENTITY`. Restore the tenant\'s PostgreSQL rows with `restore-tenant.generated.sh` from the same time.',
    ] : []),
  ));
}

// ---------------------------------------------------------------------------------------------------------------
// Generated tests
// ---------------------------------------------------------------------------------------------------------------

/** The document entity the generated tests write: one that can be created without first creating another record. */
export function testedDocument(m: ProjectModel): DocumentEntityModel | undefined {
  return docs(m).find(x => x.actions.includes('create') && !x.fields.some(f => f.reference && f.required));
}

/** Whether a field of the document can be filtered on (a list filter exists for it). */
const FILTERS_OF = (d: DocumentEntityModel, name: string): boolean => d.filters.some(x => x.name === name && x.ops.includes('equals'));

/** A request body from the field examples. References are left out (the tests add a real id where they need one). */
function bodyLiteral(fields: readonly DocumentFieldModel[], second: boolean): string {
  return `{ ${fields.filter(f => !f.version && !f.reference).map(f => `${f.name}: ${second ? f.example2 : f.example}`).join(', ')} }`;
}

/** tests/generated/documents/documents.test.ts — the document API against a real MongoDB (TEST_MONGO_URL). */
export function documentsTest(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const d = testedDocument(m);
  if (!d) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('documents', () => {", "  it.skip('needs a document entity that can be written', () => {});", '});'));
  const uniq = d.fields.find(f => f.unique && (f.kind === 'string' || f.kind === 'uuid' || f.kind === 'integer' || f.kind === 'long'));
  const others = d.fields.filter(f => f.unique && f !== uniq);
  const uniqExpr = (n: string) => !uniq ? '' : uniq.kind === 'uuid' ? `${uniq.name}: randomUUID()` : uniq.kind === 'string'
    ? `${uniq.name}: (${uniq.example} + '-' + ${n}).slice(${uniq.maxLength && uniq.maxLength < 12 ? `-${uniq.maxLength}` : 0})`
    : `${uniq.name}: ${uniq.min ?? 1} + ${n}`;
  const nested = d.fields.find(f => f.kind === 'object');
  const scalar = d.fields.find(f => f.required && (f.kind === 'string' || f.kind === 'text') && !f.unique && !f.pattern);
  const rpcMethods = m.grpc && scalar && !scalar.access?.read && d.actions.includes('create') ? grpcContract(m).methods.filter(x => x.document && x.entity.name === d.name) : [];
  const rpc = rpcMethods.length === 2
    ? { get: rpcMethods.find(x => x.kind === 'get')!.name, list: rpcMethods.find(x => x.kind === 'list')!.name, field: scalar!.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase() }
    : undefined;
  const filterable = d.filters.find(f => f.ops.includes('equals') && f.kind === 'string' && !d.fields.find(x => x.name === f.name)!.unique && !d.fields.find(x => x.name === f.name)!.pattern);
  const needsToken = !d.publicActions.includes('read');
  // Search (ADR 0044 part 11): a free-text field of a searchable document entity to put a unique word in.
  const searchField = m.search && searchableDocuments(m).includes(d) && d.actions.includes('delete') ? documentSearchFields(d).find(f => f.kind !== 'enum' && !f.unique && !f.pattern) : undefined;
  const createRole = d.publicActions.includes('create') ? undefined : d.policy.roles['create'];
  return file(lines(
    GENERATED_TS,
    `// Document entities (ADR 0044) against a real MongoDB in TEST_MONGO_URL: the REST API round-trips nested documents,`,
    '// refuses unknown properties and operator-like values at every depth, applies permissions' + (shared ? ' and tenancy' : '') + ', and the',
    "// collection's own validator refuses what the API would refuse.",
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    "import { MongoStore } from '../../../apps/api/src/documents/mongo-store.generated.js';",
    m.messaging ? "import { DataSource } from 'typeorm';" : undefined,
    searchField ? "import { SearchIndexer } from '../../../apps/api/src/search/search-indexer.generated.js';" : undefined,
    rpc ? "import { Metadata, credentials, status, type Client, type ServiceError } from '@grpc/grpc-js';" : undefined,
    rpc ? "import { serviceClient } from '../../../apps/api/src/grpc/grpc.definition.generated.js';" : undefined,
    rpc ? "import { GrpcServer } from '../../../apps/api/src/grpc/grpc.server.generated.js';" : undefined,
    searchField ? "import { SearchClient } from '../../../apps/api/src/search/search-client.generated.js';" : undefined,
    '',
    `const BASE = '/api/${d.resource}';`,
    "// CI must run this suite: there a missing TEST_MONGO_URL fails instead of skipping.",
    "const SKIP = process.env['TEST_MONGO_URL'] || process.env['CI'] === 'true' ? false : 'set TEST_MONGO_URL to a disposable MongoDB';",
    'let n = 0;',
    `const body = (): Record<string, unknown> => ({ ...${bodyLiteral(d.fields, false)}${uniq ? `, ${uniqExpr('++n')}` : ''} });`,
    `const pick = (value: unknown, keys: string[]) => Object.fromEntries(keys.map(k => [k, (value as Record<string, unknown>)[k]]));`,
    '',
    "describe('documents', { skip: SKIP }, () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    '  const create = async (b = body(), token?: string) => t.request(\'POST\', BASE, { token: token ?? admin, body: b });',
    '',
    '  before(async () => {',
    "    assert.ok(process.env['TEST_MONGO_URL'], 'TEST_MONGO_URL is required in CI');",
    '    t = await startTestApp();',
    '    await t.reset();',
    '    admin = await t.admin();',
    '  });',
    '',
    '  after(async () => {',
    '    await t?.close();',
    '  });',
    '',
    "  it('creates, reads, lists, patches, replaces and deletes a document', async () => {",
    '    const b = body();',
    '    const created = await create(b);',
    '    assert.equal(created.status, 201, JSON.stringify(created.body));',
    '    const id = (created.body as { id: string }).id;',
    '    assert.match(id, /^[0-9a-f-]{36}$/);',
    '    assert.deepEqual(pick(created.body, Object.keys(b)), b);',
    '    const read = await t.request(\'GET\', `${BASE}/${id}`, { token: admin });',
    '    assert.equal(read.status, 200);',
    '    assert.deepEqual(pick(read.body, Object.keys(b)), b);',
    d.audited ? "    assert.ok((read.body as { createdDate?: string }).createdDate, 'audited documents carry their stamps');" : undefined,
    '    const list = await t.request(\'GET\', `${BASE}?page=0&size=5&sort=id,asc`, { token: admin });',
    '    assert.equal(list.status, 200, JSON.stringify(list.body));',
    '    assert.ok((list.body as { items: { id: string }[] }).items.some(i => i.id === id));',
    '    const second = await create(body());',
    '    const idsBy = async (direction: string) => ((await t.request(\'GET\', `${BASE}?id.in=${id},${(second.body as { id: string }).id}&sort=id,${direction}`, { token: admin })).body as { items: { id: string }[] }).items.map(i => i.id);',
    "    assert.equal((await idsBy('asc')).length, 2);",
    "    assert.deepEqual(await idsBy('desc'), (await idsBy('asc')).reverse());",
    filterable ? lines(
      `    const filtered = await t.request('GET', \`\${BASE}?${filterable.name}.equals=\${encodeURIComponent(String(b[${q(filterable.name)}]))}\`, { token: admin });`,
      '    assert.equal(filtered.status, 200);',
      "    assert.ok((filtered.body as { items: { id: string }[]; total: number }).items.some(i => i.id === id));",
      `    const none = await t.request('GET', \`\${BASE}?${filterable.name}.equals=no-such-value-\${randomUUID()}\`, { token: admin });`,
      '    assert.equal((none.body as { total: number }).total, 0);',
    ) : undefined,
    scalar ? lines(
      `    const patched = await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: { ${scalar.name}: ${scalar.example2}${d.versionField ? `, ${d.versionField}: 1` : ''} } });`,
      '    assert.equal(patched.status, 200, JSON.stringify(patched.body));',
      `    assert.equal((patched.body as Record<string, unknown>)[${q(scalar.name)}], ${scalar.example2});`,
      `    const cleared = await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: { ${scalar.name}: null${d.versionField ? `, ${d.versionField}: 2` : ''} } });`,
      "    assert.equal(cleared.status, 400, 'a required field cannot be cleared');",
      d.versionField ? lines(
        `    assert.equal((patched.body as Record<string, unknown>)[${q(d.versionField)}], 2, 'each change bumps the version');`,
        `    const stale = await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: { ${scalar.name}: ${scalar.example}, ${d.versionField}: 1 } });`,
        "    assert.equal(stale.status, 409, 'a stale version is refused');",
        `    const noVersion = await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: { ${scalar.name}: ${scalar.example} } });`,
        "    assert.equal(noVersion.status, 400, 'PATCH needs the version');",
      ) : undefined,
    ) : undefined,
    `    const replacement = { ...${bodyLiteral(d.fields, true)}${uniq ? `, ${uniqExpr('++n')}` : ''} };`,
    '    const replaced = await t.request(\'PUT\', `${BASE}/${id}`, { token: admin, body: replacement });',
    '    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));',
    '    assert.deepEqual(pick(replaced.body, Object.keys(replacement)), replacement);',
    '    assert.equal((replaced.body as { id: string }).id, id);',
    '    assert.equal((await t.request(\'DELETE\', `${BASE}/${id}`, { token: admin })).status, 204);',
    '    assert.equal((await t.request(\'GET\', `${BASE}/${id}`, { token: admin })).status, 404);',
    '    assert.equal((await t.request(\'DELETE\', `${BASE}/${id}`, { token: admin })).status, 404);',
    '  });',
    '',
    "  it('refuses unknown properties and operator-like values at every depth', async () => {",
    "    assert.equal((await create({ ...body(), $where: 'sleep(1000)' })).status, 400);",
    "    assert.equal((await create({ ...body(), extra: 1 })).status, 400);",
    scalar ? `    assert.equal((await create({ ...body(), ${scalar.name}: { $ne: null } })).status, 400);` : undefined,
    nested ? lines(
      `    const inner = body()[${q(nested.name)}] as Record<string, unknown>;`,
      `    assert.equal((await create({ ...body(), ${nested.name}: { ...inner, $gt: '' } })).status, 400);`,
      `    assert.equal((await create({ ...body(), ${nested.name}: { ...inner, unknown: true } })).status, 400);`,
      `    assert.equal((await create({ ...body(), ${nested.name}: 'not an object' })).status, 400);`,
    ) : undefined,
    "    const query = await t.request('GET', `${BASE}?$where=1`, { token: admin });",
    '    assert.equal(query.status, 400);',
    '  });',
    '',
    "  it('aggregates over the same documents a list returns, and refuses bad parameters', async () => {",
    '    const created = await create(body());',
    '    assert.equal(created.status, 201, JSON.stringify(created.body));',
    '    const id = (created.body as { id: string }).id;',
    "    const list = await t.request('GET', `${BASE}?size=1`, { token: admin });",
    "    const count = await t.request('GET', `${BASE}/aggregate`, { token: admin });",
    '    assert.equal(count.status, 200, JSON.stringify(count.body));',
    "    assert.deepEqual(count.body, { fn: 'count', field: null, groupBy: null, value: (list.body as { total: number }).total });",
    "    const one = await t.request('GET', `${BASE}/aggregate?groupBy=id&id.equals=${id}`, { token: admin });",
    "    assert.deepEqual((one.body as { groups: unknown[] }).groups, [{ key: id, value: 1 }]);",
    "    assert.equal((one.body as { truncated: boolean }).truncated, false);",
    ...(() => { const n = d.filters.find(f => f.kind === 'integer' || f.kind === 'number'); return n ? [
      `    const sum = await t.request('GET', \`\${BASE}/aggregate?fn=sum&field=${n.name}&id.equals=\${id}\`, { token: admin });`,
      '    assert.equal(sum.status, 200, JSON.stringify(sum.body));',
      `    const stored = (created.body as Record<string, unknown>)[${q(n.name)}];`,
      "    assert.equal((sum.body as { value: unknown }).value, stored === undefined || stored === null ? null : Number(stored));",
    ] : []; })(),
    "    for (const bad of ['fn=sum', 'fn=median', 'page=0', 'groupBy=constructor', 'field=__proto__&fn=max', '$where=1']) {",
    "      assert.equal((await t.request('GET', `${BASE}/aggregate?${bad}`, { token: admin })).status, 400, bad);",
    '    }',
    "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
    '  });',
    '',
    ...(d.actions.includes('create') ? [
      "  it('creates and deletes documents in bulk: all of them, or none', async () => {",
      `    const made = await t.request('POST', \`\${BASE}/bulk\`, { token: admin, body: { items: [body(), body()] } });`,
      '    assert.equal(made.status, 201, JSON.stringify(made.body));',
      '    const ids = (made.body as { id: string }[]).map(x => x.id);',
      '    assert.equal(ids.length, 2);',
      "    for (const id of ids) assert.equal((await t.request('GET', `${BASE}/${id}`, { token: admin })).status, 200);",
      ...(uniq ? [
        '    // A duplicate unique value in the second item: the first must not stay behind.',
        '    const first = body();',
        `    const before = (await t.request('GET', \`\${BASE}/aggregate\`, { token: admin })).body as { value: number };`,
        '    const dup = body();',
        `    const clash = await t.request('POST', \`\${BASE}/bulk\`, { token: admin, body: { items: [first, dup, dup] } });`,
        '    assert.equal(clash.status, 409, JSON.stringify(clash.body));',
        `    const after = (await t.request('GET', \`\${BASE}/aggregate\`, { token: admin })).body as { value: number };`,
        "    assert.equal(after.value, before.value, 'nothing from a failed bulk create stays');",
      ] : []),
      "    for (const bad of [{ items: [] }, { items: [{ ...body(), extra: 1 }] }, {}]) assert.equal((await t.request('POST', `${BASE}/bulk`, { token: admin, body: bad })).status, 400);",
      "    const missing = await t.request('POST', `${BASE}/bulk-delete`, { token: admin, body: { ids: [ids[0], randomUUID()] } });",
      '    assert.equal(missing.status, 404);',
      "    assert.equal((await t.request('GET', `${BASE}/${ids[0]}`, { token: admin })).status, 200, 'nothing deleted when one id is unknown');",
      "    assert.equal((await t.request('POST', `${BASE}/bulk-delete`, { token: admin, body: { ids: [ids[0], ids[0]] } })).status, 400);",
      "    assert.equal((await t.request('POST', `${BASE}/bulk-delete`, { token: admin, body: { ids } })).status, 204);",
      "    for (const id of ids) assert.equal((await t.request('GET', `${BASE}/${id}`, { token: admin })).status, 404);",
      '  });',
      '',
    ] : []),
    "  it('keeps the collection validator in force (the store refuses invalid documents too)', async () => {",
    '    const store = t.app.get(MongoStore);',
    `    const coll = store.collection(${q(d.collection)});`,
    '    await assert.rejects(coll.insertOne({ _id: randomUUID(), unexpected: true } as never), (err: { code?: number }) => err.code === 121);',
    `    const info = await store.db.listCollections({ name: ${q(d.collection)} }).toArray();`,
    "    assert.equal((info[0] as { options?: { validationAction?: string } }).options?.validationAction, 'error');",
    '  });',
    '',
    ...(needsToken ? [
      "  it('needs a token' + (" + (createRole ? 'true' : 'false') + " ? ' and a granting role' : ''), async () => {",
      "    assert.equal((await t.request('GET', BASE)).status, 401);",
      createRole && !createRole.includes('ROLE_USER') ? "    assert.equal((await create(body(), await t.user())).status, 403);" : undefined,
      '  });',
      '',
    ].filter((x): x is string => x !== undefined) : []),
    ...(uniq && others.length === 0 ? [
      "  it('answers 409 for a duplicate unique value', async () => {",
      '    const b = body();',
      '    assert.equal((await create(b)).status, 201);',
      "    const dup = await create({ ...body(), " + `${uniq.name}: b[${q(uniq.name)}]` + ' });',
      '    assert.equal(dup.status, 409, JSON.stringify(dup.body));',
      '  });',
      '',
    ] : []),
    ...d.fields.filter(f => f.access?.read && !f.access.read.includes('ROLE_USER') && (d.policy.roles['read'] ?? []).includes('ROLE_USER') && FILTERS_OF(d, f.name)).map(f => lines(
      `  it('hides ${f.name} from callers outside its field policy, in reads and filters', async () => {`,
      '    const created = await create();',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      `    assert.ok(${q(f.name)} in (created.body as object), 'an admin sees the field');`,
      '    const user = await t.user();',
      "    const seen = await t.request('GET', `${BASE}/${id}`, { token: user });",
      '    assert.equal(seen.status, 200, JSON.stringify(seen.body));',
      `    assert.equal((seen.body as Record<string, unknown>)[${q(f.name)}], undefined, 'the field is left out');`,
      "    const list = await t.request('GET', `${BASE}?size=100`, { token: user });",
      `    assert.ok((list.body as { items: Record<string, unknown>[] }).items.every(i => !(${q(f.name)} in i)), 'lists leave it out too');`,
      `    const probe = await t.request('GET', \`\${BASE}?${f.name}.equals=\${encodeURIComponent(String(${f.example}))}\`, { token: user });`,
      "    assert.equal(probe.status, 400, 'a hidden field cannot be filtered on');",
      '  });',
      '',
    )),
    ...d.fields.filter(f => f.tsDefault !== undefined).map(f => lines(
      `  it('fills the default of ${f.name} when a create or PUT leaves it out', async () => {`,
      `    const { ${f.name}: _left, ...rest } = body();`,
      '    void _left;',
      '    const created = await create(rest);',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      `    assert.deepEqual((created.body as Record<string, unknown>)[${q(f.name)}], ${f.tsDefault});`,
      '    const id = (created.body as { id: string }).id;',
      `    const replaced = await t.request('PUT', \`\${BASE}/\${id}\`, { token: admin, body: { ...rest${uniq ? `, ${uniqExpr('++n')}` : ''} } });`,
      '    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));',
      `    assert.deepEqual((replaced.body as Record<string, unknown>)[${q(f.name)}], ${f.tsDefault});`,
      '  });',
      '',
    )),
    ...d.fields.filter(f => f.reference).map(f => lines(
      `  it('refuses a ${f.name} that names no ${f.reference!.entity} the caller can read', async () => {`,
      `    const res = await create({ ...body(), ${f.name}: randomUUID() });`,
      '    assert.equal(res.status, 400, JSON.stringify(res.body));',
      '  });',
      '',
    )),
    ...docs(m).filter(x => x !== d && x.actions.includes('create')).flatMap(x => x.fields.filter(f => f.reference?.document && f.reference.entity === d.name).map(f => lines(
      `  it('links a ${x.name} to an existing ${d.name} through ${f.name}', async () => {`,
      '    const target = await create();',
      '    assert.equal(target.status, 201, JSON.stringify(target.body));',
      `    const others = { ...${bodyLiteral(x.fields, false)}, ${f.name}: (target.body as { id: string }).id };`,
      `    const linked = await t.request('POST', '/api/${x.resource}', { token: admin, body: others });`,
      '    assert.equal(linked.status, 201, JSON.stringify(linked.body));',
      ...(documentIncludes(x, m).some(i => i.field === f) ? [
        `    const expanded = await t.request('GET', \`/api/${x.resource}/\${(linked.body as { id: string }).id}?include=${f.name.slice(0, -2)}\`, { token: admin });`,
        '    assert.equal(expanded.status, 200, JSON.stringify(expanded.body));',
        "    const own = await t.request('GET', `${BASE}/${(target.body as { id: string }).id}`, { token: admin });",
        `    assert.deepEqual((expanded.body as Record<string, unknown>)[${q(f.name.slice(0, -2))}], own.body, 'the included record is the target as its own read shows it');`,
        `    const listed = await t.request('GET', \`/api/${x.resource}?id.equals=\${(linked.body as { id: string }).id}&include=${f.name.slice(0, -2)}\`, { token: admin });`,
        `    assert.deepEqual((listed.body as { items: Record<string, unknown>[] }).items[0]![${q(f.name.slice(0, -2))}], own.body);`,
        `    for (const bad of ['nothing', '${f.name.slice(0, -2)},${f.name.slice(0, -2)}', '']) assert.equal((await t.request('GET', \`/api/${x.resource}?include=\${bad}\`, { token: admin })).status, 400, bad);`,
      ] : []),
      `    const dangling = await t.request('POST', '/api/${x.resource}', { token: admin, body: { ...others, ${f.name}: randomUUID() } });`,
      '    assert.equal(dangling.status, 400, JSON.stringify(dangling.body));',
      ...(d.draftable && d.actions.includes('update') ? [
        "    const drafted = await t.request('POST', `${BASE}/${(target.body as { id: string }).id}/draft`, { token: admin });",
        '    assert.equal(drafted.status, 201, JSON.stringify(drafted.body));',
        `    const toDraft = await t.request('POST', '/api/${x.resource}', { token: admin, body: { ...others, ${f.name}: (drafted.body as { id: string }).id } });`,
        "    assert.equal(toDraft.status, 400, 'a reference cannot point at a draft');",
      ] : []),
      '  });',
      '',
    ))),
    ...(m.graphql && scalar && !scalar.access?.read ? [
      "  it('answers GraphQL queries with the same document as the REST API', async () => {",
      '    const created = await create();',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      `    const res = await t.request('POST', '/api/graphql', { token: admin, body: { query: 'query One($id: ID!) { ${rootFields(d).one}(id: $id) { id ${scalar.name} } ${rootFields(d).many}(size: 5) { size items { id } } }', variables: { id } } });`,
      '    assert.equal(res.status, 200, JSON.stringify(res.body));',
      '    const body = res.body as { data?: Record<string, { id?: string; size?: number; items?: { id: string }[] } & Record<string, unknown>>; errors?: unknown };',
      '    assert.equal(body.errors, undefined, JSON.stringify(res.body));',
      `    assert.equal(body.data![${q(rootFields(d).one)}]!.id, id);`,
      `    assert.equal(body.data![${q(rootFields(d).one)}]![${q(scalar.name)}], (created.body as Record<string, unknown>)[${q(scalar.name)}]);`,
      `    assert.equal(body.data![${q(rootFields(d).many)}]!.size, 5);`,
      '  });',
      '',
    ] : []),
    ...(m.messaging && d.actions.includes('update') && d.actions.includes('delete') ? [
      "  it('records each change in the outbox, once, and leaves nothing pending in the document', async () => {",
      '    const created = await create();',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      `    assert.equal((await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: {${d.versionField ? ` ${d.versionField}: 1 ` : ''}} })).status, 200);`,
      "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
      `    const rows = await t.app.get(DataSource).query('SELECT action FROM outbox_event WHERE resource = $1 AND resource_id = $2 ORDER BY id', [${q(d.name)}, id]) as { action: string }[];`,
      `    assert.deepEqual(rows.map(r => r.action), ['created', 'updated', ${q(d.softDelete ? 'updated' : 'deleted')}]);`,
      `    const stored = await t.app.get(MongoStore).collection(${q(d.collection)}).findOne({ _id: id } as never);`,
      d.softDelete
        ? "    assert.deepEqual(stored?.['_events'], [], 'events leave the document once they are in the outbox');"
        : "    assert.equal(stored, null, 'a deleted document goes once its event is in the outbox');",
      '  });',
      '',
    ] : []),
    ...(d.draftable && d.actions.includes('update') ? [
      "  it('drafts: a copy is changed apart from the original and published back', async () => {",
      '    const created = await create();',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      "    const drafted = await t.request('POST', `${BASE}/${id}/draft`, { token: admin });",
      '    assert.equal(drafted.status, 201, JSON.stringify(drafted.body));',
      '    const draft = drafted.body as Record<string, unknown>;',
      "    assert.equal(draft['isDraft'], true);",
      "    assert.equal(draft['draftOfId'], id);",
      ...(uniq ? [`    assert.equal(draft[${q(uniq.name)}], (created.body as Record<string, unknown>)[${q(uniq.name)}], 'a draft may hold its original\\'s unique values');`] : []),
      "    const list = await t.request('GET', `${BASE}?size=100`, { token: admin });",
      "    assert.ok(!(list.body as { items: { id: string }[] }).items.some(i => i.id === draft['id']), 'lists leave drafts out');",
      "    const mine = await t.request('GET', `${BASE}?draftOfId.equals=${id}`, { token: admin });",
      "    assert.deepEqual((mine.body as { items: { id: string }[] }).items.map(i => i.id), [draft['id']], 'drafts are listed when asked for');",
      "    assert.equal((await t.request('POST', `${BASE}/${draft['id']}/draft`, { token: admin })).status, 400, 'a draft cannot be drafted');",
      "    assert.equal((await t.request('POST', `${BASE}/${id}/publish`, { token: admin })).status, 400, 'only a draft can be published');",
      ...(scalar ? [
        `    const changed = await t.request('PATCH', \`\${BASE}/\${draft['id']}\`, { token: admin, body: { ${scalar.name}: 'Changed in a draft'${d.versionField ? `, ${d.versionField}: 1` : ''} } });`,
        '    assert.equal(changed.status, 200, JSON.stringify(changed.body));',
        "    const before = await t.request('GET', `${BASE}/${id}`, { token: admin });",
        `    assert.notEqual((before.body as Record<string, unknown>)[${q(scalar.name)}], 'Changed in a draft', 'the original is unchanged until publish');`,
      ] : []),
      "    const published = await t.request('POST', `${BASE}/${draft['id']}/publish`, { token: admin });",
      '    assert.equal(published.status, 200, JSON.stringify(published.body));',
      "    assert.equal((published.body as Record<string, unknown>)['id'], id, 'publishing writes to the original');",
      "    assert.equal((published.body as Record<string, unknown>)['isDraft'], false);",
      ...(scalar ? [`    assert.equal((published.body as Record<string, unknown>)[${q(scalar.name)}], 'Changed in a draft');`] : []),
      ...(d.versionField ? [`    assert.equal((published.body as Record<string, unknown>)[${q(d.versionField)}], 2, 'publishing bumps the original\\'s version');`] : []),
      "    assert.equal((await t.request('GET', `${BASE}/${draft['id']}`, { token: admin })).status, 404, 'the draft is gone once published');",
      "    const again = await t.request('POST', `${BASE}/${id}/draft`, { token: admin });",
      '    assert.equal(again.status, 201);',
      "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
      "    assert.equal((await t.request('GET', `${BASE}/${(again.body as { id: string }).id}`, { token: admin })).status, 404, 'drafts of a deleted document go with it');",
      '  });',
      '',
    ] : []),
    ...(d.softDelete ? [
      "  it('soft-deletes: reads leave the document out, restore brings it back', async () => {",
      '    const b = body();',
      '    const created = await create(b);',
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
      "    assert.equal((await t.request('GET', `${BASE}/${id}`, { token: admin })).status, 404);",
      "    const list = await t.request('GET', `${BASE}?size=100`, { token: admin });",
      "    assert.ok(!(list.body as { items: { id: string }[] }).items.some(i => i.id === id), 'lists leave deleted documents out');",
      `    assert.equal((await t.request('PATCH', \`\${BASE}/\${id}\`, { token: admin, body: {${d.versionField ? ` ${d.versionField}: 1 ` : ''}} })).status, 404, 'a deleted document cannot be changed');`,
      "    const stored = await t.app.get(MongoStore).collection(" + q(d.collection) + ").findOne({ _id: id } as never);",
      "    assert.ok(stored && stored['deletedAt'] instanceof Date, 'the document is kept, stamped');",
      "    const restored = await t.request('POST', `${BASE}/${id}/restore`, { token: admin });",
      '    assert.equal(restored.status, 200, JSON.stringify(restored.body));',
      "    assert.equal((restored.body as Record<string, unknown>)['deletedAt'], undefined, 'responses never show deletedAt');",
      "    assert.equal((await t.request('GET', `${BASE}/${id}`, { token: admin })).status, 200);",
      "    assert.equal((await t.request('POST', `${BASE}/${id}/restore`, { token: admin })).status, 404, 'only a deleted document can be restored');",
      ...(uniq && others.length === 0 ? [
        "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
        `    const reuse = await create({ ...body(), ${uniq.name}: b[${q(uniq.name)}] });`,
        "    assert.equal(reuse.status, 201, 'a deleted document frees its unique values: ' + JSON.stringify(reuse.body));",
        "    assert.equal((await t.request('POST', `${BASE}/${id}/restore`, { token: admin })).status, 409, 'a restore that would duplicate a unique value is refused');",
      ] : []),
      '  });',
      '',
    ] : []),
    ...(shared && d.scope === 'tenant' ? [
      "  it('keeps each tenant to its own documents', async () => {",
      '    const created = await create();',
      '    assert.equal(created.status, 201);',
      '    const id = (created.body as { id: string }).id;',
      '    const other = await t.createTenant();',
      "    const outsider = await t.token(t.adminRoles, { member: other });",
      "    assert.equal((await t.request('GET', `${BASE}/${id}`, { token: outsider, tenant: other })).status, 404);",
      "    const list = await t.request('GET', BASE, { token: outsider, tenant: other });",
      '    assert.equal((list.body as { total: number }).total, 0);',
      "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: outsider, tenant: other })).status, 404);",
      "    assert.equal((await t.request('GET', `${BASE}/${id}`, { token: admin })).status, 200);",
      '  });',
      '',
    ] : []),
    '});',
    ...(rpc ? [
      '',
      "// gRPC reads on documents (ADR 0044 part 13): the same document, through the document service, on the gRPC listener.",
      "describe('document grpc', { skip: SKIP }, () => {",
      '  let t: TestApp;',
      '  let admin: string;',
      '  let client: Client;',
      '  type Msg = Record<string, unknown>;',
      '  const call = (method: string, req: Msg, token?: string): Promise<Msg> => new Promise((resolve, reject) => {',
      '    const md = new Metadata();',
      "    if (token) md.set('authorization', `Bearer ${token}`);",
      m.tenancy.mode === 'shared' && d.scope === 'tenant' ? `    md.set(${q(m.tenancy.header.toLowerCase())}, t.tenantId);` : undefined,
      '    (client as unknown as Record<string, (r: Msg, m: Metadata, cb: (e: ServiceError | null, v: Msg) => void) => void>)[method]!(req, md, (err, value) => (err ? reject(err) : resolve(value)));',
      '  });',
      '  const code = async (p: Promise<unknown>): Promise<number> => { try { await p; return status.OK; } catch (e) { return (e as ServiceError).code; } };',
      '',
      '  before(async () => {',
      "    t = await startTestApp({ GRPC_ENABLED: 'true', GRPC_PORT: '0' });",
      '    admin = await t.admin();',
      '    const Ctor = serviceClient();',
      '    client = new Ctor(`127.0.0.1:${t.app.get(GrpcServer).port}`, credentials.createInsecure());',
      '  });',
      '  after(async () => { client?.close(); await t?.close(); });',
      '',
      "  it('returns the same document as the REST API, and maps errors to gRPC codes', async () => {",
      "    const created = await t.request('POST', BASE, { token: admin, body: body() });",
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      `    const got = await call(${q(rpc.get)}, { id }, admin);`,
      '    assert.equal(got.id, id);',
      `    assert.equal(got[${q(rpc.field)}], (created.body as Record<string, unknown>)[${q(scalar!.name)}]);`,
      `    const page = await call(${q(rpc.list)}, { size: 5 }, admin);`,
      '    assert.equal(page.size, 5);',
      `    assert.equal(await code(call(${q(rpc.get)}, { id })), status.UNAUTHENTICATED);`,
      `    assert.equal(await code(call(${q(rpc.get)}, { id: randomUUID() }, admin)), status.NOT_FOUND);`,
      `    assert.equal(await code(call(${q(rpc.get)}, { id: 'nope' }, admin)), status.INVALID_ARGUMENT);`,
      '  });',
      '});',
    ] : []),
    ...(searchField ? [
      '',
      "// Search on documents (ADR 0044 part 11) against TEST_SEARCH_URL: each change queues the document, the indexer reads it",
      "// from MongoDB, search finds it through the normal read path, and deleted documents leave the index.",
      "const SEARCH_URL = process.env['TEST_SEARCH_URL'];",
      "describe('document search', { skip: SKIP || (SEARCH_URL || process.env['CI'] === 'true' ? false : 'set TEST_SEARCH_URL to a disposable Elasticsearch') }, () => {",
      '  let t: TestApp;',
      '  let admin: string;',
      '  let indexer: SearchIndexer;',
      "  const prefix = 'sfdoc-' + randomUUID().slice(0, 8);",
      '  const word = `zq${randomUUID().slice(0, 8)}`;',
      '  const drain = async () => { while ((await indexer.runOnce()).indexed > 0) { /* drain */ } };',
      '',
      '  before(async () => {',
      "    assert.ok(SEARCH_URL, 'TEST_SEARCH_URL is required in CI');",
      "    t = await startTestApp({ SEARCH_URL: SEARCH_URL!, SEARCH_INDEX_PREFIX: prefix, SEARCH_INDEXER_ENABLED: 'false', SEARCH_REFRESH: 'true' });",
      '    admin = await t.admin();',
      '    indexer = t.app.get(SearchIndexer);',
      '  });',
      '',
      '  after(async () => {',
      `    await t?.app.get(SearchClient).drop(${q(d.kebab)}).catch(() => undefined);`,
      '    await t?.close();',
      '  });',
      '',
      "  it('finds a document by its text and drops it once deleted', async () => {",
      `    const created = await t.request('POST', BASE, { token: admin, body: { ...body(), ${searchField.name}: \`alpha \${word}\` } });`,
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = (created.body as { id: string }).id;',
      "    const queued = await t.dataSource.query('SELECT count(*)::int AS n FROM search_queue WHERE resource_id = $1', [id]) as { n: number }[];",
      "    assert.ok(queued[0]!.n >= 1, 'the write queued the document');",
      '    await drain();',
      "    const found = await t.request('GET', `${BASE}/search?q=${word}`, { token: admin });",
      '    assert.equal(found.status, 200, JSON.stringify(found.body));',
      "    assert.deepEqual((found.body as { items: { id: string }[] }).items.map(i => i.id), [id]);",
      "    assert.equal((await t.request('DELETE', `${BASE}/${id}`, { token: admin })).status, 204);",
      '    await drain();',
      "    const gone = await t.request('GET', `${BASE}/search?q=${word}`, { token: admin });",
      "    assert.equal((gone.body as { total: number }).total, 0, 'deleted documents leave the index');",
      '  });',
      '});',
    ] : []),
  ));
}

/** tests/generated/disaster-recovery/documents-restore.test.ts — backup, loss and restore of the document store. */
export function documentsDrTest(m: ProjectModel): string {
  const d = testedDocument(m);
  if (!d) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('document store recovery', () => {", "  it.skip('needs a document entity that can be written', () => {});", '});'));
  return file(`${GENERATED_TS}
// Document store recovery (ADR 0044): an encrypted mongodump archive survives the loss of the collection and restores
// every document; a tampered archive is refused before anything is touched. Needs mongodump, mongorestore, age,
// age-keygen and TEST_MONGO_URL (a user that may back up and restore).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestApp, type TestApp } from '../support/test-app.js';
import { MongoStore } from '../../../apps/api/src/documents/mongo-store.generated.js';

const dir = join(resolve(process.cwd(), '../..'), 'disaster-recovery', 'mongodb');
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v \${cmd}\`]).status === 0;
const ready = ['mongodump', 'mongorestore', 'age', 'age-keygen'].every(has) && !!process.env['TEST_MONGO_URL'];

describe('document store recovery', { skip: ready ? false : 'needs mongodump, mongorestore, age and TEST_MONGO_URL' }, () => {
  let t: TestApp;
  const work = mkdtempSync(join(tmpdir(), 'mongo-dr-'));
  const key = join(work, 'key.txt');
  let env: NodeJS.ProcessEnv;
  let archive: string;
  const ids: string[] = [];

  before(async () => {
    t = await startTestApp();
    await t.reset();
    const admin = await t.admin();
    for (let i = 0; i < 3; i++) {
      const res = await t.request('POST', '/api/${d.resource}', { token: admin, body: { ...${bodyLiteral(d.fields, false)}${(() => { const u = d.fields.find(f => f.unique); return !u ? '' : u.kind === 'uuid' ? `, ${u.name}: crypto.randomUUID()` : u.kind === 'string' ? `, ${u.name}: ${u.example} + '-' + i` : `, ${u.name}: ${u.min ?? 1} + i`; })()} } });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      ids.push((res.body as { id: string }).id);
    }
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    env = {
      ...process.env, MONGO_DATABASE: process.env['MONGO_DATABASE'], BACKUP_DIR: join(work, 'backups'), BACKUP_AGE_RECIPIENT: recipient, BACKUP_AGE_IDENTITY: key,
      MONGO_BACKUP_URL: process.env['TEST_MONGO_URL'], MONGO_RESTORE_URL: process.env['TEST_MONGO_URL'],
    };
  });

  after(async () => {
    await t?.close();
    rmSync(work, { recursive: true, force: true });
  });

  it('backs up into an encrypted, checksummed archive', () => {
    const run = spawnSync('bash', [join(dir, 'backup-mongodb.generated.sh')], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    archive = run.stdout.trim().split('\\n').pop()!;
    assert.match(archive, /\\.archive\\.gz\\.age$/);
    assert.ok(readFileSync(archive).subarray(0, 21).toString().startsWith('age-encryption.org/'), 'the archive must be encrypted');
    assert.match(readFileSync(archive + '.sha256', 'utf8'), /^[0-9a-f]{64} /);
  });

  it('restores every document after the collection is lost', async () => {
    const coll = t.app.get(MongoStore).collection(${q(d.collection)});
    await coll.drop();
    assert.equal(await coll.countDocuments(), 0);
    const run = spawnSync('bash', [join(dir, 'restore-mongodb.generated.sh'), archive], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await coll.countDocuments(), ids.length);
    const admin = await t.admin();
    for (const id of ids) assert.equal((await t.request('GET', \`/api/${d.resource}/\${id}\`, { token: admin })).status, 200);
  });

  it('refuses a tampered archive before touching the data', async () => {
    const bad = join(work, 'tampered.archive.gz.age');
    const bytes = readFileSync(archive);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    writeFileSync(bad, bytes);
    writeFileSync(bad + '.sha256', readFileSync(archive + '.sha256', 'utf8').replace(archive, bad));
    const run = spawnSync('bash', [join(dir, 'restore-mongodb.generated.sh'), bad], { env, encoding: 'utf8' });
    assert.equal(run.status, 3, run.stderr);
    assert.equal(await t.app.get(MongoStore).collection(${q(d.collection)}).countDocuments(), ids.length);
  });
${tenantScoped(m, d) ? `
  it('restores one tenant\\'s documents from the archive and leaves other tenants alone', async () => {
    const admin = await t.admin();
    const make = async (token: string, tenant?: string) => {
      const res = await t.request('POST', '/api/${d.resource}', { token, ...(tenant ? { tenant } : {}), body: { ...${bodyLiteral(d.fields, false)}${(() => { const u = d.fields.find(f => f.unique); return !u ? '' : u.kind === 'uuid' ? `, ${u.name}: crypto.randomUUID()` : u.kind === 'string' ? `, ${u.name}: ${u.example} + '-' + crypto.randomUUID().slice(0, 8)` : `, ${u.name}: ${u.min ?? 1} + Math.floor(Math.random() * 1000)`; })()} } });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return (res.body as { id: string }).id;
    };
    const other = await t.createTenant();
    const outsider = await t.token(t.adminRoles, { member: other });
    const theirs = await make(outsider, other);
    const backup = spawnSync('bash', [join(dir, 'backup-mongodb.generated.sh')], { env, encoding: 'utf8' });
    assert.equal(backup.status, 0, backup.stderr);
    const snapshot = backup.stdout.trim().split('\\n').pop()!;
    // After the backup: tenant A loses a document and gains one; tenant B gains one.
    assert.equal((await t.request('DELETE', \`/api/${d.resource}/\${ids[0]}\`, { token: admin })).status, 204);
    const added = await make(admin);
    const theirsLater = await make(outsider, other);

    const refused = spawnSync('bash', [join(dir, 'restore-tenant-documents.generated.sh'), t.tenantId, snapshot], { env, encoding: 'utf8' });
    assert.equal(refused.status, 2, 'a tenant restore needs RESTORE_CONFIRM');
    const run = spawnSync('bash', [join(dir, 'restore-tenant-documents.generated.sh'), t.tenantId, snapshot], { env: { ...env, RESTORE_CONFIRM: t.tenantId }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const coll = t.app.get(MongoStore).collection<{ _id: string; tenantId: string }>(${q(d.collection)});
    const mine = (await coll.find({ tenantId: t.tenantId }).toArray()).map(x => x._id).sort();
    assert.deepEqual(mine, [...ids].sort(), 'the tenant is back at the backup');
    assert.ok(!mine.includes(added));
    const others = (await coll.find({ tenantId: other }).toArray()).map(x => x._id).sort();
    assert.deepEqual(others, [theirs, theirsLater].sort(), 'other tenants keep their newer documents');
    const sides = (await t.app.get(MongoStore).client.db().admin().listDatabases()).databases.map(x => x.name);
    assert.ok(!sides.some(n => n.includes('_tr_')), 'the side database is dropped');

    const out = join(work, 'tenant-export');
    const exported = spawnSync('node', [join(dir, 'tenant-documents.generated.mjs'), 'export', t.tenantId, out], { env, encoding: 'utf8' });
    assert.equal(exported.status, 0, exported.stderr);
    assert.equal(JSON.parse(exported.stdout)[${q(d.collection)}], ids.length);
    const lines = readFileSync(join(out, ${q(d.collection + '.jsonl')}), 'utf8').split('\\n').filter(Boolean);
    assert.ok(lines.every(l => l.includes(t.tenantId)) && !lines.some(l => l.includes(other)), 'only this tenant\\'s documents');
  });
` : ''}});
`);
}

/** Collections that hold tenant-owned documents (shared tenancy). */
export const tenantCollections = (m: ProjectModel): string[] => docs(m).filter(d => tenantScoped(m, d)).map(d => d.collection);

/**
 * disaster-recovery/mongodb/tenant-documents.generated.mjs — one tenant's documents, through the API's own driver:
 * `export <tenant> <dir>` writes one canonical Extended JSON file per collection; `restore <tenant> <source-db>`
 * replaces the tenant's live documents with those in <source-db> (a backup restored beside the live data);
 * `drop <db>` removes such a side database. Documents of other tenants are never read or written.
 */
export function tenantDocumentsTool(m: ProjectModel): string {
  return file(lines(
    '#!/usr/bin/env node',
    '// GENERATED by StackFoundry (ADR 0044). One tenant\'s MongoDB documents: export, restore from a side database, drop.',
    '// Env: MONGO_URL (a user that may read and write the databases involved), MONGO_DATABASE (the live database).',
    "import { createRequire } from 'node:module';",
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    '',
    "const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));",
    "const { BSON, MongoClient } = require('mongodb');",
    'const { EJSON } = BSON;',
    `const COLLECTIONS = ${JSON.stringify(tenantCollections(m))};`,
    `const LIVE = process.env.MONGO_DATABASE || ${q(documentDatabase(m))};`,
    "const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;",
    "const NAME = /^[A-Za-z0-9_-]{1,63}$/;",
    'const die = message => { console.error(`tenant-documents: ${message}`); process.exit(2); };',
    '',
    'const [command, arg1, arg2] = process.argv.slice(2);',
    "if (!process.env.MONGO_URL) die('MONGO_URL is required');",
    "if (!NAME.test(LIVE)) die('MONGO_DATABASE is not a valid database name');",
    "const client = new MongoClient(process.env.MONGO_URL, { serverSelectionTimeoutMS: 10000, writeConcern: { w: 'majority', journal: true } });",
    'try {',
    '  await client.connect();',
    "  if (command === 'export') {",
    "    if (!UUID.test(arg1 ?? '') || !arg2) die('usage: export <tenant-id> <dir>');",
    '    mkdirSync(arg2, { recursive: true });',
    '    const counts = {};',
    '    for (const name of COLLECTIONS) {',
    '      const docs = await client.db(LIVE).collection(name).find({ tenantId: arg1 }).sort({ _id: 1 }).toArray();',
    "      writeFileSync(join(arg2, `${name}.jsonl`), docs.map(d => EJSON.stringify(d, { relaxed: false }) + '\\n').join(''), { mode: 0o600 });",
    '      counts[name] = docs.length;',
    '    }',
    '    console.log(JSON.stringify(counts));',
    "  } else if (command === 'restore') {",
    "    if (!UUID.test(arg1 ?? '') || !NAME.test(arg2 ?? '') || arg2 === LIVE) die('usage: restore <tenant-id> <source-db> (not the live database)');",
    '    // A misspelt name would be an empty database, and the tenant would lose everything.',
    "    if ((await client.db(arg2).listCollections({}, { nameOnly: true }).toArray()).length === 0) die(`the database ${arg2} has no collections: nothing was replaced`);",
    '    const counts = {};',
    '    for (const name of COLLECTIONS) {',
    '      const docs = await client.db(arg2).collection(name).find({ tenantId: arg1 }).toArray();',
    '      const live = client.db(LIVE).collection(name);',
    '      // Without a replica set there is no multi-document transaction: delete, then insert in one ordered batch.',
    "      // A failure in between leaves the tenant's documents missing, never mixed; run the restore again.",
    '      await live.deleteMany({ tenantId: arg1 });',
    '      if (docs.length) await live.insertMany(docs, { ordered: true });',
    '      counts[name] = docs.length;',
    '    }',
    '    console.log(JSON.stringify(counts));',
    "  } else if (command === 'drop') {",
    "    if (!NAME.test(arg1 ?? '') || arg1 === LIVE) die('usage: drop <side-db> (never the live database)');",
    '    await client.db(arg1).dropDatabase();',
    '  } else {',
    "    die('usage: export <tenant-id> <dir> | restore <tenant-id> <source-db> | drop <side-db>');",
    '  }',
    '} finally {',
    '  await client.close();',
    '}',
  ));
}

/** disaster-recovery/mongodb/restore-tenant-documents.generated.sh — one tenant's documents back from an archive. */
export function restoreTenantDocumentsScript(m: ProjectModel): string {
  return file(`#!/usr/bin/env bash
# GENERATED by StackFoundry (ADR 0044). Restores ONE tenant's MongoDB documents from an archive made by
# backup-mongodb.generated.sh: the archive is checked and restored beside the live data, the tenant's live documents
# are replaced with the ones in it, and the side database is dropped. Other tenants are not touched.
# Usage: restore-tenant-documents.generated.sh <tenant-id> <archive.gz.age>
# Env:   MONGO_RESTORE_URL (restore role), MONGO_URL (readWrite on the live and side databases), BACKUP_AGE_IDENTITY,
#        MONGO_DATABASE, RESTORE_CONFIRM=<tenant-id> (required: the tenant's newer documents are replaced).
set -euo pipefail
tenant="\${1:?usage: restore-tenant-documents.generated.sh <tenant-id> <archive.gz.age>}"
archive="\${2:?usage: restore-tenant-documents.generated.sh <tenant-id> <archive.gz.age>}"
[[ "$tenant" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "tenant id must be a lowercase uuid" >&2; exit 2; }
[ "\${RESTORE_CONFIRM:-}" = "$tenant" ] || { echo "set RESTORE_CONFIRM=$tenant to replace this tenant's documents" >&2; exit 2; }
DR_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
live="\${MONGO_DATABASE:-${documentDatabase(m)}}"
side="\${live:0:40}_tr_$(printf '%s' "$tenant" | tr -d - | cut -c1-12)"
cleanup() { ${stackOf(m).documents.tenants} drop "$side" >/dev/null 2>&1 || true; }
trap cleanup EXIT
RESTORE_TARGET_DATABASE="$side" bash "$DR_DIR/mongodb/restore-mongodb.generated.sh" "$archive" >/dev/null
counts="$(${stackOf(m).documents.tenants} restore "$tenant" "$side")"
echo "tenant $tenant documents restored from $archive: $counts"
`);
}
