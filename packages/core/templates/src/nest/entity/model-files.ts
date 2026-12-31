import { AUDIT_COLUMNS, DELETED_COLUMN, DRAFT_COLUMNS, OWNER_COLUMN, OWNER_PROPERTY, type EntityModel, type FieldModel, type ProjectModel } from '../model.js';
import { pgName } from '../database/schema.js';
import { GENERATED_TS, file, jsdoc, lines, q } from '../shared/code.js';
import { fileConstants } from '../storage/storage.js';
import { includesConstant } from './includes.js';
import { SRC, apiProperty, dtoType, enumImport, enumsUsed, isBinary, ownerMany, ownerSingle, validators } from './types.js';

/** models/<entity>.entity.generated.ts — TypeORM entity. Columns are bound by name; schema changes go through migrations. */
export function entityFile(e: EntityModel, m: ProjectModel): string {
  const targets = [...new Set(e.relations.map(r => r.target))].filter(t => t !== e.name).sort();
  const col = (f: FieldModel): string => {
    const opts: string[] = [`name: ${q(f.column)}`];
    switch (f.kind) {
      case 'enum': opts.push("type: 'enum'", `enum: ${f.enumName}`, `enumName: ${q(m.enums.find(x => x.name === f.enumName)!.dbName)}`); break;
      case 'long': opts.push("type: 'bigint'", 'transformer: BIGINT'); break;
      case 'decimal': opts.push("type: 'numeric'"); break;
      case 'list': case 'json': opts.push("type: 'jsonb'"); break;
      case 'blob': case 'imageBlob': opts.push("type: 'bytea'"); break;
      case 'string': opts.push("type: 'varchar'", `length: ${f.maxLength ?? 255}`); break;
      case 'duration': opts.push("type: 'varchar'", 'length: 64'); break;
      case 'instant': case 'zonedDateTime': opts.push("type: 'timestamptz'"); break;
      case 'float': opts.push("type: 'real'"); break;
      case 'double': opts.push("type: 'double precision'"); break;
      default: opts.push(`type: ${q(f.dbType)}`);
    }
    if (!f.required) opts.push('nullable: true');
    if (f.unique) opts.push('unique: true');
    if (f.kind === 'blob' || f.kind === 'imageBlob') opts.push('select: true');
    const decorator = f.version ? `@orm.VersionColumn({ name: ${q(f.column)} })` : `@orm.Column({ ${opts.join(', ')} })`;
    const type = f.version ? 'number' : `${f.tsType}${f.required ? '' : ' | null'}`;
    const out = [jsdoc(f.doc, '  '), `  ${decorator}`, `  ${f.name}!: ${type};`];
    if (f.kind === 'imageBlob') out.push('', `  @orm.Column({ name: ${q(f.column + '_content_type')}, type: 'varchar', length: 100, nullable: true })`, `  ${f.name}ContentType!: string | null;`);
    return lines(...out);
  };
  const rel = e.relations.map(r => {
    const t = r.target;
    const inv = r.inverse ? `, (other) => other.${r.inverse}` : '';
    switch (r.side) {
      case 'many-to-one': case 'one-to-one-owner': {
        const kind = r.side === 'many-to-one' ? 'ManyToOne' : 'OneToOne';
        return lines(
          `  @orm.Column({ name: ${q(r.joinColumn!)}, type: 'uuid', nullable: ${!r.required}${r.side === 'one-to-one-owner' ? ', unique: true' : ''} })`,
          `  ${r.dtoProperty}!: string${r.required ? '' : ' | null'};`,
          '',
          `  @orm.${kind}(() => ${t}${inv}, { nullable: ${!r.required}, onDelete: ${r.required ? "'RESTRICT'" : "'SET NULL'"} })`,
          `  @orm.JoinColumn({ name: ${q(r.joinColumn!)} })`,
          `  ${r.name}?: orm.Relation<${t}> | null;`,
        );
      }
      case 'one-to-one-inverse':
        return lines(`  @orm.OneToOne(() => ${t}${inv})`, `  ${r.name}?: orm.Relation<${t}> | null;`);
      case 'one-to-many':
        return lines(`  @orm.OneToMany(() => ${t}${inv})`, `  ${r.name}?: orm.Relation<${t}>[];`);
      case 'many-to-many-owner':
        return lines(
          `  @orm.ManyToMany(() => ${t}${inv})`,
          `  @orm.JoinTable({ name: ${q(r.joinTable!.name)}, joinColumn: { name: ${q(r.joinTable!.ownerColumn)}, referencedColumnName: 'id' }, inverseJoinColumn: { name: ${q(r.joinTable!.targetColumn)}, referencedColumnName: 'id' } })`,
          `  ${r.name}?: orm.Relation<${t}>[];`,
        );
      case 'many-to-many-inverse':
        return lines(`  @orm.ManyToMany(() => ${t}${inv})`, `  ${r.name}?: orm.Relation<${t}>[];`);
    }
  });
  const hasLong = e.fields.some(f => f.kind === 'long');
  return file(lines(
    GENERATED_TS,
    "import * as orm from 'typeorm';",
    ...enumsUsed(e, m).map(x => enumImport(x.name, x.kebab)),
    ...targets.map(t => {
      const k = e.relations.find(r => r.target === t)!.targetKebab;
      return `import { ${t} } from '../../${k}/models/${k}.entity.generated.js';`;
    }),
    '',
    hasLong && "/** bigint columns come back from PostgreSQL as strings; values beyond 2^53 are rejected by validation. */\nconst BIGINT: orm.ValueTransformer = { to: (v: unknown) => v, from: (v: string | null) => (v === null ? null : Number(v)) };\n",
    jsdoc(e.doc),
    `@orm.Entity({ name: ${q(e.table)} })`,
    `export class ${e.name} {`,
    "  @orm.PrimaryGeneratedColumn('uuid')",
    '  id!: string;',
    '',
    e.fields.map(col).join('\n\n'),
    ...(e.files ?? []).map(f => lines(
      '',
      `  /** ${f.image ? 'Image' : 'File'} in object storage (ADR 0050): the bucket key and what the API checked. Never the bytes. */`,
      `  @orm.Column({ name: ${q(f.column)}, type: 'jsonb', nullable: true })`,
      `  ${f.name}!: { key: string; contentType: string; size: number; sha256: string } | null;`,
    )),
    e.policy.rows === 'owner' ? lines(
      '',
      '  /** Subject of the caller who created the record (rows: owner). Set once by the service, never from a request. */',
      `  @orm.Column({ name: ${q(OWNER_COLUMN)}, type: 'varchar', length: 255, nullable: true, update: false })`,
      `  ${OWNER_PROPERTY}!: string | null;`,
    ) : undefined,
    featureColumns(e),
    rel.length ? '' : undefined,
    rel.join('\n\n'),
    '}',
    e.receiptTable ? lines(
      '',
      `/** Read receipts of ${e.name} (@TrackViews): one row per record and assigned receiver. Removed with the record. */`,
      `@orm.Entity({ name: ${q(pgName(e.receiptTable))} })`,
      `export class ${e.name}ReadReceipt {`,
      "  @orm.PrimaryColumn({ name: 'record_id', type: 'uuid' })",
      '  recordId!: string;',
      '',
      "  @orm.PrimaryColumn({ name: 'receiver_subject', type: 'varchar', length: 255 })",
      '  receiverSubject!: string;',
      '',
      "  @orm.Column({ name: 'is_seen', type: 'boolean' })",
      '  isSeen!: boolean;',
      '',
      "  @orm.Column({ name: 'seen_at', type: 'timestamptz', nullable: true })",
      '  seenAt!: Date | null;',
      '',
      "  @orm.Column({ name: 'created_at', type: 'timestamptz', update: false })",
      '  createdAt!: Date;',
      '}',
    ) : undefined,
  ));
}

/** Columns of the entity features (ADR 0025). The service sets them; requests never do. */
function featureColumns(e: EntityModel): string | undefined {
  const out: string[] = [];
  if (e.features.audited) {
    const [createdBy, createdDate, lastModifiedBy, lastModifiedDate] = AUDIT_COLUMNS;
    out.push(lines(
      '',
      "  /** Subject of the caller who created the record (@Audited). */",
      `  @orm.Column({ name: ${q(createdBy.column)}, type: 'varchar', length: 255, nullable: true, update: false })`,
      `  ${createdBy.property}!: string | null;`,
      '',
      `  @orm.Column({ name: ${q(createdDate.column)}, type: 'timestamptz', update: false })`,
      `  ${createdDate.property}!: Date;`,
      '',
      "  /** Subject of the caller who changed the record last (@Audited). */",
      `  @orm.Column({ name: ${q(lastModifiedBy.column)}, type: 'varchar', length: 255, nullable: true })`,
      `  ${lastModifiedBy.property}!: string | null;`,
      '',
      `  @orm.Column({ name: ${q(lastModifiedDate.column)}, type: 'timestamptz' })`,
      `  ${lastModifiedDate.property}!: Date;`,
    ));
  }
  if (e.features.softDelete) {
    out.push(lines(
      '',
      '  /** Set by DELETE (@SoftDelete): TypeORM leaves such rows out of every find, count and join. */',
      `  @orm.DeleteDateColumn({ name: ${q(DELETED_COLUMN)}, type: 'timestamptz' })`,
      '  deletedAt!: Date | null;',
    ));
  }
  if (e.features.draftable) {
    out.push(lines(
      '',
      '  /** A draft (@Draftable) is a working copy of the record in draftOfId; lists leave drafts out unless asked. */',
      `  @orm.Column({ name: ${q(DRAFT_COLUMNS.isDraft)}, type: 'boolean' })`,
      '  isDraft!: boolean;',
      '',
      `  @orm.Column({ name: ${q(DRAFT_COLUMNS.draftOfId)}, type: 'uuid', nullable: true })`,
      '  draftOfId!: string | null;',
    ));
  }
  return out.length ? out.join('\n') : undefined;
}

/** dto/create-<entity>.dto.generated.ts and update-<entity>.dto.generated.ts */
export function requestDto(e: EntityModel, m: ProjectModel, kind: 'create' | 'update'): string {
  const cls = kind === 'create' ? `Create${e.name}Dto` : `Update${e.name}Dto`;
  const props: string[] = [];
  for (const f of e.fields) {
    if (f.version) {
      if (kind === 'update') props.push(lines('  /** Optimistic lock: the version you last read. A stale version is rejected with 409. */', "  @api.ApiProperty({ type: 'integer', minimum: 1 })", '  @v.IsInt()', '  @v.Min(1)', `  ${f.name}!: number;`));
      continue;
    }
    const required = kind === 'create' && f.required && f.tsDefault === undefined;
    const optional = required ? [] : ['@v.IsOptional()'];
    const nullable = !f.required ? ' | null' : '';
    props.push(lines(
      `  ${apiProperty(f, required)}`,
      ...[...optional, ...validators(f)].map(d => `  ${d}`),
      `  ${f.name}${required ? '!' : '?'}: ${dtoType(f)}${nullable};`,
    ));
    if (f.kind === 'imageBlob') {
      props.push(lines(
        "  @api.ApiPropertyOptional({ type: 'string', enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] })",
        '  @v.IsOptional()',
        "  @v.IsIn(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])",
        `  ${f.name}ContentType?: string | null;`,
      ));
    }
  }
  for (const r of e.relations) {
    if (ownerSingle(r)) {
      const required = kind === 'create' && r.required;
      props.push(lines(
        `  @api.${required ? 'ApiProperty' : 'ApiPropertyOptional'}({ type: 'string', format: 'uuid', description: ${q(`Id of the related ${r.target}`)} })`,
        ...(required ? [] : ['  @v.IsOptional()']),
        "  @v.IsUUID('all')",
        `  ${r.dtoProperty}${required ? '!' : '?'}: string${r.required ? '' : ' | null'};`,
      ));
    } else if (ownerMany(r)) {
      props.push(lines(
        `  @api.ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 1000, description: ${q(`Ids of the related ${r.target} records`)} })`,
        '  @v.IsOptional()',
        '  @v.IsArray()',
        '  @v.ArrayMaxSize(1000)',
        "  @v.IsUUID('all', { each: true })",
        `  ${r.dtoProperty}?: string[];`,
      ));
    }
  }
  const needsDefaults = kind === 'create' && e.fields.some(f => f.tsDefault !== undefined && !f.version);
  return file(lines(
    GENERATED_TS,
    "import * as api from '@nestjs/swagger';",
    "import * as v from 'class-validator';",
    ...enumsUsed(e, m).map(x => enumImport(x.name, x.kebab)),
    '',
    `/** ${kind === 'create' ? `Request body to create a ${e.name} (POST) or replace one (PUT).` : `Partial update of a ${e.name} (PATCH): only the given properties change.`} Unknown properties are rejected. */`,
    `export class ${cls} {`,
    props.join('\n\n'),
    '}',
    needsDefaults ? lines('', `/** Schema defaults applied when a create request omits the property. */`, `export const ${e.name.toUpperCase()}_DEFAULTS = {`, ...e.fields.filter(f => f.tsDefault !== undefined && !f.version).map(f => `  ${f.name}: ${f.tsDefault},`), '} as const;') : undefined,
  ));
}

/** dto/<entity>-response.dto.generated.ts */
export function responseDto(e: EntityModel, m: ProjectModel): string {
  const props: string[] = ["  @api.ApiProperty({ type: 'string', format: 'uuid' })\n  id!: string;"];
  for (const f of e.fields) {
    if (f.version) { props.push(`  @api.ApiProperty({ type: 'integer' })\n  ${f.name}!: number;`); continue; }
    const t = dtoType(f) + (f.required ? '' : ' | null');
    // A field with a read policy is left out for callers who may not see it, so it is optional in the response.
    const hideable = f.access?.read !== undefined;
    const decorator = apiProperty(f, true).replace(/\{ /, f.required ? '{ ' : '{ nullable: true, ');
    props.push(lines(
      hideable ? '  /** Only for callers who may see it (field policy). */' : undefined,
      `  ${hideable ? decorator.replace('@api.ApiProperty(', '@api.ApiPropertyOptional(') : decorator}`,
      `  ${f.name}${hideable ? '?' : '!'}: ${t};`,
    ));
    if (f.kind === 'imageBlob') props.push(`  @api.${hideable ? 'ApiPropertyOptional' : 'ApiProperty'}({ type: 'string', nullable: true })\n  ${f.name}ContentType${hideable ? '?' : '!'}: string | null;`);
  }
  for (const f of e.files ?? []) {
    const hideable = f.access?.read !== undefined;
    props.push(lines(
      `  /** ${f.image ? 'Image' : 'File'} in object storage: GET /${e.resource}/{id}/${f.kebab} redirects to it, PUT uploads, DELETE removes. */`,
      `  @api.${hideable ? 'ApiPropertyOptional' : 'ApiProperty'}({ type: () => StoredFileDto, nullable: true })`,
      `  ${f.name}${hideable ? '?' : '!'}: StoredFileDto | null;`,
    ));
  }
  if (e.features.audited) {
    props.push(
      "  @api.ApiProperty({ type: 'string', nullable: true, description: 'Subject of the caller who created the record' })\n  createdBy!: string | null;",
      "  @api.ApiProperty({ type: 'string', format: 'date-time' })\n  createdDate!: string;",
      "  @api.ApiProperty({ type: 'string', nullable: true, description: 'Subject of the caller who changed the record last' })\n  lastModifiedBy!: string | null;",
      "  @api.ApiProperty({ type: 'string', format: 'date-time' })\n  lastModifiedDate!: string;",
    );
  }
  if (e.features.draftable) {
    props.push(
      "  @api.ApiProperty({ type: 'boolean', description: 'A working copy made by POST /{id}/draft' })\n  isDraft!: boolean;",
      "  @api.ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'The record this draft publishes to' })\n  draftOfId!: string | null;",
    );
  }
  const refs: string[] = [];
  for (const r of e.relations) {
    const ref = `${e.name}${r.name[0]!.toUpperCase()}${r.name.slice(1)}Ref`;
    const display = r.displayField && r.displayField !== 'id' ? r.displayField : undefined;
    if (ownerSingle(r) || ownerMany(r)) {
      refs.push(lines(
        `export class ${ref} {`,
        "  @api.ApiProperty({ type: 'string', format: 'uuid' })",
        '  id!: string;',
        display ? `\n  @api.ApiPropertyOptional()\n  ${display}?: unknown;` : undefined,
        '}',
        '',
      ));
      props.push(ownerSingle(r)
        ? `  @api.ApiProperty({ type: () => ${ref}, nullable: ${!r.required} })\n  ${r.name}!: ${ref}${r.required ? '' : ' | null'};`
        : `  @api.ApiProperty({ type: () => ${ref}, isArray: true })\n  ${r.name}!: ${ref}[];`);
    }
  }
  return file(lines(
    GENERATED_TS,
    "import * as api from '@nestjs/swagger';",
    e.features.trackViews ? "import * as v from 'class-validator';" : undefined,
    ...enumsUsed(e, m).map(x => `import { ${x.name} } from '../../../enums/${x.kebab}.enum.generated.js';`),
    '',
    ...refs,
    e.files?.length ? lines(
      '/** What the API knows about a stored file (ADR 0050). The bucket key is never shown. */',
      'export class StoredFileDto {',
      "  @api.ApiProperty({ type: 'string' })",
      '  contentType!: string;',
      '',
      "  @api.ApiProperty({ type: 'integer', minimum: 0 })",
      '  size!: number;',
      '',
      "  @api.ApiProperty({ type: 'string', description: 'SHA-256 of the bytes, hex' })",
      '  sha256!: string;',
      '}',
      '',
    ) : undefined,
    `export class ${e.name}ResponseDto {`,
    props.join('\n\n'),
    '}',
    '',
    ...(m.tenancy.mode === 'shared' && e.features.federated ? [
      `/** One record of a federated read (@Federated, ADR 0053) and the tenant it belongs to. */`,
      `export class ${e.name}FederatedItemDto {`,
      "  @api.ApiProperty({ type: 'string', format: 'uuid' })",
      '  tenantId!: string;',
      '',
      `  @api.ApiProperty({ type: () => ${e.name}ResponseDto })`,
      `  record!: ${e.name}ResponseDto;`,
      '}',
      '',
      `export class ${e.name}FederatedPageDto {`,
      `  @api.ApiProperty({ type: () => ${e.name}FederatedItemDto, isArray: true })`,
      `  items!: ${e.name}FederatedItemDto[];`,
      '',
      "  @api.ApiProperty({ type: 'integer', minimum: 0 })",
      '  page!: number;',
      '',
      "  @api.ApiProperty({ type: 'integer', minimum: 1 })",
      '  size!: number;',
      '',
      "  @api.ApiProperty({ type: 'integer', minimum: 0 })",
      '  total!: number;',
      '}',
      '',
    ] : []),
    `export class ${e.name}PageDto {`,
    `  @api.ApiProperty({ type: () => ${e.name}ResponseDto, isArray: true })`,
    `  items!: ${e.name}ResponseDto[];`,
    '',
    "  @api.ApiProperty({ type: 'integer', minimum: 0 })",
    '  page!: number;',
    '',
    "  @api.ApiProperty({ type: 'integer', minimum: 1 })",
    '  size!: number;',
    '',
    "  @api.ApiProperty({ type: 'integer', minimum: 0 })",
    '  total!: number;',
    '}',
    e.features.audited ? lines(
      '',
      `/** One change of a ${e.name} from the audit log (@Audited): GET /${e.resource}/{id}/history. */`,
      `export class ${e.name}HistoryEntryDto {`,
      "  @api.ApiProperty({ type: 'string', format: 'date-time' })",
      '  occurredAt!: string;',
      '',
      "  @api.ApiProperty({ type: 'string', nullable: true })",
      '  actor!: string | null;',
      '',
      "  @api.ApiProperty({ type: 'string', example: 'data.update' })",
      '  action!: string;',
      '}',
    ) : undefined,
    e.features.trackViews ? lines(
      '',
      `/** Receivers to track for a ${e.name} (@TrackViews): POST /${e.resource}/{id}/assign-receivers. */`,
      `export class ${e.name}ReceiversDto {`,
      "  @api.ApiProperty({ type: 'array', items: { type: 'string', minLength: 1, maxLength: 255 }, minItems: 1, maxItems: 1000, description: 'Subjects (user ids) who should read the record' })",
      '  @v.IsArray()',
      '  @v.ArrayMinSize(1)',
      '  @v.ArrayMaxSize(1000)',
      '  @v.IsString({ each: true })',
      '  @v.MinLength(1, { each: true })',
      '  @v.MaxLength(255, { each: true })',
      '  receivers!: string[];',
      '}',
      '',
      `/** Whether one receiver has seen a ${e.name} (@TrackViews). */`,
      `export class ${e.name}ReceiptDto {`,
      "  @api.ApiProperty({ type: 'string' })",
      '  receiver!: string;',
      '',
      "  @api.ApiProperty({ type: 'boolean' })",
      '  seen!: boolean;',
      '',
      "  @api.ApiProperty({ type: 'string', format: 'date-time', nullable: true })",
      '  seenAt!: string | null;',
      '}',
    ) : undefined,
  ));
}

/** List filters on feature columns (ADR 0025): [property, operators, list-query kind]. */
export function featureFilters(e: EntityModel): [string, string[], string][] {
  const out: [string, string[], string][] = [];
  if (e.features.audited) {
    out.push(['createdBy', ['equals', 'in', 'specified'], 'string'], ['createdDate', ['gt', 'gte', 'lt', 'lte'], 'instant']);
    out.push(['lastModifiedBy', ['equals', 'in', 'specified'], 'string'], ['lastModifiedDate', ['gt', 'gte', 'lt', 'lte'], 'instant']);
  }
  if (e.features.draftable) out.push(['isDraft', ['equals'], 'boolean'], ['draftOfId', ['equals', 'specified'], 'uuid']);
  return out;
}

const FILTER_KINDS: Readonly<Record<string, string>> = {
  string: 'string', text: 'string', integer: 'integer', long: 'integer', float: 'number', double: 'number', decimal: 'decimal',
  boolean: 'boolean', date: 'date', time: 'time', instant: 'instant', zonedDateTime: 'instant', duration: 'duration', uuid: 'uuid', enum: 'enum',
};
export const filterKind = (f: FieldModel): string => FILTER_KINDS[f.kind] ?? 'string';

/** Every property a list can filter on, with its list-query kind. */
export const filterables = (e: EntityModel): readonly { readonly name: string; readonly kind: string }[] => [
  { name: 'id', kind: 'uuid' },
  ...e.fields.filter(f => f.filters.length).map(f => ({ name: f.name, kind: filterKind(f) })),
  ...e.relations.filter(ownerSingle).map(r => ({ name: r.dtoProperty!, kind: 'uuid' })),
  ...featureFilters(e).map(([name, , kind]) => ({ name, kind })),
];

/** Sortable properties: id, sortable fields and the audit dates. */
export const sortableOf = (e: EntityModel): string[] => ['id', ...e.fields.filter(f => f.sortable).map(f => f.name), ...(e.features.audited ? ['createdDate', 'lastModifiedDate'] : [])];

/** dto/<entity>-query.dto.generated.ts — OpenAPI description of the list query (parsing is in constants). */
export function queryDto(e: EntityModel): string {
  const filters = e.fields.filter(f => f.filters.length);
  const relFilters = e.relations.filter(ownerSingle);
  const params: string[] = [
    "  api.ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 0, default: 0 } }),",
    `  api.ApiQuery({ name: 'size', required: false, schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: Math.min(20, MAX_PAGE_SIZE) } }),`,
    `  api.ApiQuery({ name: 'sort', required: false, isArray: true, description: ${q('field,asc|desc; sortable: ' + sortableOf(e).join(', '))} }),`,
  ];
  for (const f of filters) for (const op of f.filters) params.push(`  api.ApiQuery({ name: ${q(`${f.name}.${op}`)}, required: false, schema: { type: 'string' } }),`);
  for (const r of relFilters) for (const op of ['equals', 'in', 'specified']) params.push(`  api.ApiQuery({ name: ${q(`${r.dtoProperty}.${op}`)}, required: false, schema: { type: 'string' } }),`);
  for (const [name, ops] of featureFilters(e)) for (const op of ops) params.push(`  api.ApiQuery({ name: ${q(`${name}.${op}`)}, required: false, schema: { type: 'string' } }),`);
  return file(lines(
    GENERATED_TS,
    "import { applyDecorators } from '@nestjs/common';",
    "import * as api from '@nestjs/swagger';",
    `import { MAX_PAGE_SIZE } from '../constants/${e.kebab}.constants.generated.js';`,
    '',
    `/** Documents the list endpoint's query parameters (page, size, sort and \`field.operator\` filters). */`,
    `export const ${e.name}ListQuery = (): MethodDecorator => applyDecorators(`,
    ...params,
    ');',
  ));
}

/** constants/<entity>.constants.generated.ts — permissions and the list query whitelist. */
export function constantsFile(e: EntityModel, m: ProjectModel): string {
  const filters = e.fields.filter(f => f.filters.length).map(f =>
    `    ${f.name}: { column: ${q(f.name)}, kind: ${q(filterKind(f))}, ops: [${f.filters.map(q).join(', ')}]${f.enumName ? `, enumValues: Object.values(${f.enumName})` : ''} },`);
  for (const r of e.relations.filter(ownerSingle)) filters.push(`    ${r.dtoProperty}: { column: ${q(r.dtoProperty!)}, kind: 'uuid', ops: ['equals', 'in', 'specified'] },`);
  for (const [name, ops, kind] of featureFilters(e)) filters.push(`    ${name}: { column: ${q(name)}, kind: ${q(kind)}, ops: [${ops.map(q).join(', ')}] },`);
  filters.unshift("    id: { column: 'id', kind: 'uuid', ops: ['equals', 'in'] },");
  const sortable = sortableOf(e);
  return file(lines(
    GENERATED_TS,
    `import type { ListSpec } from '${SRC}common/query/list-query.generated.js';`,
    ...enumsUsed(e, m).filter(x => e.fields.some(f => f.enumName === x.name && f.filters.length)).map(x => enumImport(x.name, x.kebab)),
    '',
    `export const RESOURCE = ${q(e.resource)};`,
    '/** Key of this entity in the access policies (security/policies/policies.generated.ts). */',
    `export const POLICY_ENTITY = ${q(e.kebab)};`,
    `export const MAX_PAGE_SIZE = ${m.security.maxPageSize};`,
    '',
    `export const ${e.name.toUpperCase()}_PERMISSIONS = {`,
    ...e.actions.map(a => `  ${a}: ${q(`${e.kebab}:${a}`)},`),
    '} as const;',
    '',
    `export const ${e.name.toUpperCase()}_LIST_SPEC: ListSpec = {`,
    `  alias: ${q(e.camel)},`,
    '  filters: {',
    ...filters,
    '  },',
    `  sortable: { ${sortable.map(s => `${s}: ${q(s)}`).join(', ')} },`,
    "  defaultSort: 'id',",
    '  maxPageSize: MAX_PAGE_SIZE,',
    '};',
    includesConstant(e, m),
    fileConstants(e),
  ));
}

/** validators/<entity>.validator.generated.ts — checks class-validator cannot express (bytes, decimal bounds). */
export function validatorFile(e: EntityModel): string {
  const checks: string[] = [];
  for (const f of e.fields) {
    if (isBinary(f)) {
      const max = f.maxBytes ?? 1_048_576;
      checks.push(`  if (typeof dto.${f.name} === 'string') {\n    const bytes = Buffer.byteLength(dto.${f.name}, 'base64');\n    if (bytes > ${max}${f.minBytes !== undefined ? ` || bytes < ${f.minBytes}` : ''}) errors.push('${f.name} must be ${f.minBytes !== undefined ? `between ${f.minBytes} and ` : 'at most '}${max} bytes');\n  }`);
    }
    if (f.kind === 'json') {
      const max = f.maxBytes ?? 65_536;
      checks.push(`  if (dto.${f.name} !== undefined && dto.${f.name} !== null && Buffer.byteLength(JSON.stringify(dto.${f.name}), 'utf8') > ${max}) errors.push('${f.name} must be at most ${max} bytes of JSON');`);
      if (f.required) checks.push(`  if (mode === 'create' && (dto.${f.name} === undefined || dto.${f.name} === null)) errors.push('${f.name} is required');`);
    }
    if (f.kind === 'decimal' && (f.min !== undefined || f.max !== undefined)) {
      const conds = [f.min !== undefined ? `Number(dto.${f.name}) < ${f.min}` : '', f.max !== undefined ? `Number(dto.${f.name}) > ${f.max}` : ''].filter(Boolean).join(' || ');
      checks.push(`  if (typeof dto.${f.name} === 'string' && (${conds})) errors.push('${f.name} must be ${f.min !== undefined && f.max !== undefined ? `between ${f.min} and ${f.max}` : f.min !== undefined ? `at least ${f.min}` : `at most ${f.max}`}');`);
    }
    if (f.kind === 'imageBlob') checks.push(`  if (typeof dto.${f.name} === 'string' && !dto.${f.name}ContentType) errors.push('${f.name}ContentType is required with ${f.name}');`);
    if (f.required && !f.version && f.kind !== 'json') checks.push(`  if (mode === 'update' && dto.${f.name} === null) errors.push('${f.name} cannot be null');`);
  }
  for (const r of e.relations.filter(r => ownerSingle(r) && r.required)) checks.push(`  if (mode === 'update' && dto.${r.dtoProperty} === null) errors.push('${r.dtoProperty} cannot be null');`);
  const used = checks.length > 0;
  return file(lines(
    GENERATED_TS,
    "import { BadRequestException } from '@nestjs/common';",
    `import type { Create${e.name}Dto } from '../dto/create-${e.kebab}.dto.generated.js';`,
    `import type { Update${e.name}Dto } from '../dto/update-${e.kebab}.dto.generated.js';`,
    '',
    `/** Runs after class-validator. Throws 400 with every problem found. */`,
    `export function validate${e.name}(${used ? 'dto' : '_dto'}: Create${e.name}Dto | Update${e.name}Dto, ${used ? 'mode' : '_mode'}: 'create' | 'update'): void {`,
    used ? '  const errors: string[] = [];' : undefined,
    ...checks,
    used ? '  if (errors.length) throw new BadRequestException(errors);' : undefined,
    '}',
  ));
}
