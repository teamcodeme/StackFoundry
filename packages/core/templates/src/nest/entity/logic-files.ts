import { referenceChecks } from '../federation/references.js';
import { bulkServiceMethods } from '../records/bulk-changes.js';
import { recordToolsOf } from '../records/model.js';
import { isSynced } from '../offline/model.js';
import { OWNER_PROPERTY, entityClasses, type EntityModel, type ProjectModel } from '../model.js';
import { GENERATED_TS, SCAFFOLD_TS, file, lines, q } from '../shared/code.js';
import { SRC, isBinary, isDateTime, ownerMany, ownerSingle } from './types.js';
import { expandMethod, includableRelations, includeTargets, includesImports } from './includes.js';
import { RAW_BODY_HELPER, fileEndpoints, fileServiceMethods } from '../storage/storage.js';

const UP = (e: EntityModel) => e.name.toUpperCase();
const ownedEntity = (m: ProjectModel, name: string) => m.entities.find(x => x.name === name)?.policy.rows === 'owner';
const targetKebabOf = (m: ProjectModel, name: string) => m.entities.find(x => x.name === name)?.kebab ?? name;

/** mappers/<entity>.mapper.generated.ts — entity <-> wire format. Never exposes inverse relations. */
export function mapperFile(e: EntityModel): string {
  const toResponse: string[] = ['    id: entity.id,'];
  const toEntity: string[] = [];
  for (const f of e.fields) {
    const v = `entity.${f.name}`;
    if (isDateTime(f)) toResponse.push(`    ${f.name}: ${f.required ? `${v}.toISOString()` : `${v} ? ${v}.toISOString() : null`},`);
    else if (isBinary(f)) toResponse.push(`    ${f.name}: ${f.required ? `${v}.toString('base64')` : `${v} ? ${v}.toString('base64') : null`},`);
    else toResponse.push(`    ${f.name}: ${v},`);
    if (f.kind === 'imageBlob') toResponse.push(`    ${f.name}ContentType: entity.${f.name}ContentType,`);
    if (f.version) continue;
    const d = `dto.${f.name}`;
    const orNull = (x: string) => (f.required ? x : `${d} === null ? null : ${x}`);
    const conv = isDateTime(f) ? orNull(`new Date(${d})`) : isBinary(f) ? orNull(`Buffer.from(${d}, 'base64')`) : d;
    toEntity.push(`  if (${d} !== undefined) target.${f.name} = ${conv}${f.kind === 'json' ? ' as never' : ''};`);
    if (f.kind === 'imageBlob') toEntity.push(`  if (dto.${f.name}ContentType !== undefined) target.${f.name}ContentType = dto.${f.name}ContentType;`);
  }
  // Stored files (ADR 0050): the response shows what was checked, never the bucket key.
  for (const f of e.files ?? []) toResponse.push(`    ${f.name}: entity.${f.name} ? { contentType: entity.${f.name}.contentType, size: entity.${f.name}.size, sha256: entity.${f.name}.sha256 } : null,`);
  for (const r of e.relations) {
    const display = r.displayField && r.displayField !== 'id' ? r.displayField : undefined;
    const ref = (x: string) => `{ id: ${x}.id${display ? `, ${display}: ${x}.${display}` : ''} }`;
    if (ownerSingle(r)) {
      toResponse.push(`    ${r.name}: entity.${r.name} ? ${ref(`entity.${r.name}`)} : ${r.required ? `{ id: entity.${r.dtoProperty} }` : `entity.${r.dtoProperty} ? { id: entity.${r.dtoProperty} } : null`},`);
      toEntity.push(`  if (dto.${r.dtoProperty} !== undefined) { target.${r.dtoProperty} = dto.${r.dtoProperty}; target.${r.name} = undefined; }`);
    } else if (ownerMany(r)) {
      toResponse.push(`    ${r.name}: (entity.${r.name} ?? []).map(x => (${ref('x')})).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),`);
    }
  }
  if (e.features.audited) {
    toResponse.push(
      '    createdBy: entity.createdBy,', '    createdDate: entity.createdDate.toISOString(),',
      '    lastModifiedBy: entity.lastModifiedBy,', '    lastModifiedDate: entity.lastModifiedDate.toISOString(),',
    );
  }
  if (e.features.draftable) toResponse.push('    isDraft: entity.isDraft,', '    draftOfId: entity.draftOfId,');
  return file(lines(
    GENERATED_TS,
    `import type { ${e.name} } from '../models/${e.kebab}.entity.generated.js';`,
    `import type { ${e.name}ResponseDto } from '../dto/${e.kebab}-response.dto.generated.js';`,
    `import type { Create${e.name}Dto } from '../dto/create-${e.kebab}.dto.generated.js';`,
    `import type { Update${e.name}Dto } from '../dto/update-${e.kebab}.dto.generated.js';`,
    '',
    `export function to${e.name}Response(entity: ${e.name}): ${e.name}ResponseDto {`,
    '  return {',
    ...toResponse,
    '  };',
    '}',
    '',
    `/** Copies the given request properties onto the entity. Many-to-many references are resolved by the service. */`,
    `export function apply${e.name}Dto(target: ${e.name}, dto: Create${e.name}Dto | Update${e.name}Dto): ${e.name} {`,
    ...toEntity,
    '  return target;',
    '}',
  ));
}

/** repositories/<entity>.repository.generated.ts */
export function repositoryFile(e: EntityModel, m: ProjectModel): string {
  const owned = e.policy.rows === 'owner';
  const singles = e.relations.filter(ownerSingle);
  const manys = e.relations.filter(ownerMany);
  const joins = [...singles, ...manys].map(r => `      .leftJoinAndSelect(${q(`${e.camel}.${r.name}`)}, ${q(`${e.camel}_${r.name}`)})`);
  const relations = [...singles, ...manys].map(r => `${r.name}: true`);
  return file(lines(
    GENERATED_TS,
    "import { Injectable } from '@nestjs/common';",
    `import { In, ${e.features.softDelete ? 'IsNull, Not, ' : ''}type EntityManager, type EntityTarget, type ObjectLiteral } from 'typeorm';`,
    `import { applyAggregate, applyListQuery, type AggregateQuery, type ListQuery } from '${SRC}common/query/list-query.generated.js';`,
    `import { ${e.receiptTable ? `${e.name}, ${e.name}ReadReceipt` : e.name} } from '../models/${e.kebab}.entity.generated.js';`,
    ...[...new Set(manys.map(r => r.target))].filter(t => t !== e.name).map(t => {
      const k = manys.find(r => r.target === t)!.targetKebab;
      return `import { ${t} } from '../../${k}/models/${k}.entity.generated.js';`;
    }),
    '',
    `/**`,
    ` * Data access for ${e.name}. Queries use the list whitelist and bound parameters only. Every method takes the`,
    ` * EntityManager of the current unit of work, so it runs in the request's transaction (and tenant, when shared).`,
    owned ? ` * rows: owner: \`owner\` limits a query to one subject's rows; undefined (a bypass role) means every row.` : undefined,
    ` */`,
    '@Injectable()',
    `export class ${e.name}Repository {`,
    `  async findPage(manager: EntityManager, query: ListQuery${owned ? ', owner: string | undefined' : ''}): Promise<[${e.name}[], number]> {`,
    `    const qb = manager.getRepository(${e.name}).createQueryBuilder(${q(e.camel)})`,
    ...joins,
    '    ;',
    owned ? `    if (owner !== undefined) qb.andWhere(${q(`${e.camel}.${OWNER_PROPERTY} = :owner`)}, { owner });` : undefined,
    e.features.draftable ? `    // Drafts (@Draftable) are listed only when asked for: isDraft.equals=true or draftOfId.equals=<id>.\n    if (!query.where.some(w => w.column === 'isDraft' || w.column === 'draftOfId')) qb.andWhere(${q(`${e.camel}.isDraft = false`)});` : undefined,
    `    return applyListQuery(qb, ${q(e.camel)}, query).getManyAndCount();`,
    '  }',
    '',
    '  /** Aggregate rows (`value`, and `key` when grouped) over the same scope as findPage: no joins, no paging. */',
    `  aggregate(manager: EntityManager, query: AggregateQuery${owned ? ', owner: string | undefined' : ''}): Promise<{ value: unknown; key?: unknown }[]> {`,
    `    const qb = manager.getRepository(${e.name}).createQueryBuilder(${q(e.camel)});`,
    owned ? `    if (owner !== undefined) qb.andWhere(${q(`${e.camel}.${OWNER_PROPERTY} = :owner`)}, { owner });` : undefined,
    e.features.draftable ? `    if (!query.where.some(w => w.column === 'isDraft' || w.column === 'draftOfId')) qb.andWhere(${q(`${e.camel}.isDraft = false`)});` : undefined,
    `    return applyAggregate(qb, ${q(e.camel)}, query).getRawMany();`,
    '  }',
    '',
    `  findById(manager: EntityManager, id: string${owned ? ', owner: string | undefined' : ''}): Promise<${e.name} | null> {`,
    `    return manager.getRepository(${e.name}).findOne({ where: { id${owned ? `, ...(owner !== undefined ? { ${OWNER_PROPERTY}: owner } : {})` : ''} }${relations.length ? `, relations: { ${relations.join(', ')} }` : ''} });`,
    '  }',
    '',
    '  /** True when every id exists in the given entity table (among `owner`\'s rows when given). */',
    '  async allExist(manager: EntityManager, target: EntityTarget<ObjectLiteral>, ids: readonly string[], owner?: string): Promise<boolean> {',
    '    if (ids.length === 0) return true;',
    '    const unique = [...new Set(ids)];',
    `    const count = await manager.getRepository(target).count({ where: { id: In(unique), ...(owner !== undefined ? { ${OWNER_PROPERTY}: owner } : {}) } });`,
    '    return count === unique.length;',
    '  }',
    e.actions.includes('update') || (isSynced(m, e) && e.actions.includes('delete')) ? lines(
      '',
      '  /** Locks records in the order of their ids: bulk changes wait for each other instead of deadlocking, and what they checked still holds when they commit. */',
      '  async lock(manager: EntityManager, ids: readonly string[]): Promise<void> {',
      `    await manager.getRepository(${e.name}).createQueryBuilder(${q(e.camel)}).select(${q(`${e.camel}.id`)}, 'id').where({ id: In([...ids]) }).orderBy(${q(`${e.camel}.id`)}, 'ASC').setLock('pessimistic_write').getRawMany();`,
      '  }',
    ) : undefined,
    e.features.softDelete ? lines(
      '',
      `  /** A soft-deleted ${e.name} (@SoftDelete), for restore. */`,
      `  findDeleted(manager: EntityManager, id: string${owned ? ', owner: string | undefined' : ''}): Promise<${e.name} | null> {`,
      `    return manager.getRepository(${e.name}).findOne({ where: { id, deletedAt: Not(IsNull())${owned ? `, ...(owner !== undefined ? { ${OWNER_PROPERTY}: owner } : {})` : ''} }, withDeleted: true });`,
      '  }',
    ) : undefined,
    e.receiptTable ? lines(
      '',
      '  /** Tracks receivers of a record (@TrackViews); receivers already tracked keep their status. */',
      '  async assignReceivers(manager: EntityManager, id: string, receivers: readonly string[]): Promise<void> {',
      `    const rows = [...new Set(receivers)].map(receiverSubject => ({ recordId: id, receiverSubject, isSeen: false }));`,
      `    await manager.createQueryBuilder().insert().into(${e.name}ReadReceipt).values(rows).orIgnore().execute();`,
      '  }',
      '',
      '  /** Marks a record seen by one receiver, once (the first view keeps its time). */',
      '  async markSeen(manager: EntityManager, id: string, receiver: string): Promise<void> {',
      `    await manager.createQueryBuilder().update(${e.name}ReadReceipt).set({ isSeen: true, seenAt: () => 'now()' })`,
      "      .where('record_id = :id AND receiver_subject = :receiver AND NOT is_seen', { id, receiver }).execute();",
      '  }',
      '',
      `  receipts(manager: EntityManager, id: string): Promise<${e.name}ReadReceipt[]> {`,
      `    return manager.getRepository(${e.name}ReadReceipt).find({ where: { recordId: id }, order: { receiverSubject: 'ASC' }, take: 1000 });`,
      '  }',
    ) : undefined,
    manys.length ? lines('', ...manys.map(r => {
      const targetOwned = ownedEntity(m, r.target);
      return `  findManyFor${r.name[0]!.toUpperCase()}${r.name.slice(1)}(manager: EntityManager, ids: readonly string[]${targetOwned ? ', owner: string | undefined' : ''}): Promise<${r.target}[]> {\n    return manager.getRepository(${r.target}).findBy({ id: In([...new Set(ids)])${targetOwned ? `, ...(owner !== undefined ? { ${OWNER_PROPERTY}: owner } : {})` : ''} });\n  }`;
    })) : undefined,
    '}',
  ).replace(/\n\s+;\n/, ';\n').replace(/(createQueryBuilder\([^)]*\));\n/, '$1;\n'));
}

/** services/<entity>.service.generated.ts — CRUD use cases with reference checks, optimistic locking and audit. */
export function serviceFile(e: EntityModel, m: ProjectModel): string {
  const singles = e.relations.filter(ownerSingle);
  const manys = e.relations.filter(ownerMany);
  const ver = e.versionField;
  // Access policies (ADR 0021): row owner, field policies, and owner-limited references to owner-row entities.
  const owned = e.policy.rows === 'owner';
  const fieldPolicy = e.fields.some(f => f.access);
  const refOwner = (target: string) => (ownedEntity(m, target) ? `, currentRowOwner(${q(targetKebabOf(m, target))}, 'read')` : '');
  const refChecks = [
    ...singles.map(r => `    if (dto.${r.dtoProperty}) await this.requireAll(manager, ${r.target}, [dto.${r.dtoProperty}], ${q(r.dtoProperty!)}${refOwner(r.target)});`),
    ...manys.map(r => `    if (dto.${r.dtoProperty} !== undefined) {\n      const found = await this.repository.findManyFor${r.name[0]!.toUpperCase()}${r.name.slice(1)}(manager, dto.${r.dtoProperty}${refOwner(r.target)});\n      if (found.length !== new Set(dto.${r.dtoProperty}).size) throw new BadRequestException(${q(`${r.dtoProperty} references unknown records.`)});\n      entity.${r.name} = found;\n    }`),
  ];
  const targets = [...new Set(singles.map(r => r.target))].filter(t => t !== e.name);
  const hasDefaults = e.fields.some(f => f.tsDefault !== undefined && !f.version);
  const writes = e.actions.includes('create');
  // Tenant quotas (platform API): checked on create for tenant-owned entities of multi-tenant projects.
  const quota = writes && m.tenancy.mode !== 'single' && e.scope === 'tenant';
  // Global entities (shared tenancy) run without a tenant; tenant-owned ones require it (UnitOfWork fails closed).
  const scopeArg = e.scope === 'global' ? ", 'global'" : '';
  const cached = m.cache !== undefined;
  const inc = includeTargets(e, m);
  // Object storage (ADR 0050): file fields with their own upload, download and delete endpoints.
  const files = Boolean(e.files?.length) && e.actions.includes('update');
  const filePolicy = Boolean(e.files?.some(x => x.access));
  // Deleting a record deletes its objects; @SoftDelete keeps them, so a restore brings the files back.
  const dropsFiles = files && e.actions.includes('delete') && !e.features.softDelete;
  const policyImports = [
    owned || refChecks.some(c => c.includes('currentRowOwner')) || inc.some(t => t.policy.rows === 'owner') ? 'currentRowOwner' : '',
    fieldPolicy || cached || inc.length || (files && filePolicy) ? 'currentRoles' : '', fieldPolicy || inc.length ? 'hiddenFields' : '', fieldPolicy && writes ? 'readOnlyFields' : '', fieldPolicy || inc.length ? 'redact' : '', fieldPolicy && writes ? 'writable' : '',
  ].filter(Boolean);
  const present = fieldPolicy ? 'row => this.present(row)' : `to${e.name}Response`;
  const ownerArg = (action: string) => (owned ? `, currentRowOwner(POLICY_ENTITY, ${q(action)})` : '');
  const f = e.features;
  const federated = m.tenancy.mode === 'shared' && f.federated;
  // Full-text search (ADR 0034): ids from the engine, records through findAll (tenancy, owners, drafts, fields).
  const searched = m.search !== undefined && f.searchable;
  const tenantSearch = searched && m.tenancy.mode !== 'single' && e.scope === 'tenant';
  // Cross-service references (ADR 0035): checked through the other services' APIs before the transaction.
  const remote = referenceChecks(m, e);
  const tools = recordToolsOf(e, m);
  // Offline clients (ADR 0077): single writes can be repeated and notice other people's changes.
  const synced = isSynced(m, e);
  const [repeatableCreate, repeatable] = [synced && writes, synced && (e.actions.includes('update') || e.actions.includes('delete'))];
  const lockFor = (action: 'update' | 'delete') => `async () => { await this.load(id, manager${owned ? `, ${q(action)}` : ''}); await this.repository.lock(manager, [id]); }`;
  const written = (work: string): string => (synced
    ? lines('    const repeated = await this.uow.run(async manager => {', `      if (await alreadyWritten(manager, RESOURCE, id, ${lockFor('update')})) return true;`, `      await ${work};`, '      return false;', `    }${scopeArg});`, '    if (repeated) return this.findOne(id);')
    : `    await this.uow.run(manager => ${work}${scopeArg});`);
  const source = file(lines(
    GENERATED_TS,
    `import { ${[(refChecks.length && writes) || f.draftable || files || tools.transitions.length ? 'BadRequestException' : '', (ver && e.actions.includes('update')) || tools.transitions.length ? 'ConflictException' : '', (files && filePolicy) || (fieldPolicy && tools.transitions.length) ? 'ForbiddenException' : '', 'Injectable', 'NotFoundException', files ? 'PayloadTooLargeException' : '', searched ? 'ServiceUnavailableException' : '', files ? 'UnsupportedMediaTypeException' : ''].filter(Boolean).join(', ')} } from '@nestjs/common';`,
    files ? `import { MEDIA_TYPE, ObjectStorage, sniffImage, type StoredFile } from '${SRC}storage/object-storage.generated.js';` : undefined,
    inc.length ? "import { In } from 'typeorm';" : undefined,
    `import type { EntityManager${singles.length && writes ? ', EntityTarget, ObjectLiteral' : ''} } from 'typeorm';`,
    `import { UnitOfWork } from '${SRC}database/unit-of-work.generated.js';`,
    `import { AuditService } from '${SRC}audit/audit.service.generated.js';`,
    repeatableCreate || repeatable ? `import { ${[repeatableCreate ? 'alreadyCreated' : '', repeatable ? 'alreadyWritten' : '', repeatableCreate ? 'writeKey' : ''].filter(Boolean).join(', ')} } from '${SRC}sync/record-writes.generated.js';` : undefined,
    cached ? `import { CacheService, type CacheDependency } from '${SRC}cache/cache.service.generated.js';` : undefined,
    searched ? `import { SearchClient } from '${SRC}search/search-client.generated.js';` : undefined,
    remote.method ? `import { RemoteReferences } from '${SRC}federation/remote-references.generated.js';` : undefined,
    `import { MAX_AGGREGATE_GROUPS, groupKey, measuredValue, type AggregateQuery, type ListQuery, type Page } from '${SRC}common/query/list-query.generated.js';`,
    policyImports.length ? `import { ${policyImports.join(', ')} } from '${SRC}security/policies/policies.generated.js';` : undefined,
    (owned && writes) || f.audited || f.trackViews || tenantSearch ? `import { currentContext } from '${SRC}common/request-context/request-context.generated.js';` : undefined,
    quota ? `import { enforceQuota } from '${SRC}tenancy/quotas.generated.js';` : undefined,
    `import { ${e.name}${f.trackViews ? `, type ${e.name}ReadReceipt` : ''} } from '../models/${e.kebab}.entity.generated.js';`,
    ...(writes ? targets : []).map(t => { const k = singles.find(r => r.target === t)!.targetKebab; return `import { ${t} } from '../../${k}/models/${k}.entity.generated.js';`; }),
    ...inc.filter(t => t.name !== e.name && !(writes && targets.includes(t.name))).map(t => `import { ${t.name} } from '../../${t.kebab}/models/${t.kebab}.entity.generated.js';`),
    ...includesImports(e, m, SRC),
    `import { ${e.name}Repository } from '../repositories/${e.kebab}.repository.generated.js';`,
    `import { ${writes ? `apply${e.name}Dto, ` : ''}to${e.name}Response } from '../mappers/${e.kebab}.mapper.generated.js';`,
    writes ? `import { validate${e.name} } from '../validators/${e.kebab}.validator.generated.js';` : undefined,
    writes ? `import ${hasDefaults ? `{ ${UP(e)}_DEFAULTS, type Create${e.name}Dto }` : `type { Create${e.name}Dto }`} from '../dto/create-${e.kebab}.dto.generated.js';` : undefined,
    writes ? `import type { Update${e.name}Dto } from '../dto/update-${e.kebab}.dto.generated.js';` : undefined,
    tools.changeMany ? `import { ${[...(tools.transitions.length ? [`${UP(e)}_STATES`, `type ${e.name}TransitionDto`] : []), ...(tools.replaceMany ? [`type Bulk${e.name}ReplaceItem`] : []), `type Bulk${e.name}UpdateItem`].join(', ')} } from '../dto/bulk-${e.kebab}.dto.generated.js';` : undefined,
    `import type { ${[`${e.name}ResponseDto`, f.audited ? `${e.name}HistoryEntryDto` : '', f.trackViews ? `${e.name}ReceiptDto` : ''].filter(Boolean).join(', ')} } from '../dto/${e.kebab}-response.dto.generated.js';`,
    writes || fieldPolicy || owned || f.audited || f.trackViews || cached || files ? `import { ${[writes || f.audited || f.trackViews || cached || files ? 'RESOURCE' : '', fieldPolicy || owned || cached || (files && filePolicy) ? 'POLICY_ENTITY' : '', files ? `${UP(e)}_FILES, type ${e.name}FileField` : ''].filter(Boolean).join(', ')} } from '../constants/${e.kebab}.constants.generated.js';` : undefined,
    '',
    cached ? lines(
      '/** Response cache (ADR 0026): this resource, and the resources its responses show (references). */',
      `const CACHE_SELF: CacheDependency = { resource: RESOURCE, scope: ${q(e.scope)} };`,
      `const CACHE_DEPS: readonly CacheDependency[] = [${[...new Set([...singles, ...manys].map(r => r.target))].filter(t => t !== e.name).sort().map(t => { const x = m.entities.find(y => y.name === t)!; return `{ resource: ${q(x.resource)}, scope: ${q(x.scope)} }`; }).join(', ')}];`,
      '',
    ) : undefined,
    f.trackViews ? lines(
      `const toReceipt = (r: ${e.name}ReadReceipt): ${e.name}ReceiptDto => ({ receiver: r.receiverSubject, seen: r.isSeen, seenAt: r.seenAt ? r.seenAt.toISOString() : null });`,
      '',
    ) : undefined,
    f.draftable ? lines(
      '/** What a draft copies from its original and publishes back: fields and references, not the id, version, owner or feature columns. */',
      `const COPIED: readonly (keyof ${e.name})[] = [${[
        ...e.fields.filter(x => !x.version).flatMap(x => [x.name, ...(x.kind === 'imageBlob' ? [x.name + 'ContentType'] : [])]),
        ...singles.flatMap(r => [r.dtoProperty!, r.name]), ...manys.map(r => r.name),
      ].map(q).join(', ')}];`,
      '',
    ) : undefined,
    `/** Generated ${e.name} use cases. Extend or override them in ${e.kebab}.service.ts, which the controller uses. */`,
    '@Injectable()',
    `export class ${e.name}GeneratedService {`,
    '  constructor(',
    `    protected readonly repository: ${e.name}Repository,`,
    '    protected readonly audit: AuditService,',
    '    protected readonly uow: UnitOfWork,',
    cached ? '    protected readonly cache: CacheService,' : undefined,
    searched ? '    protected readonly searchEngine: SearchClient,' : undefined,
    remote.method ? '    protected readonly remote: RemoteReferences,' : undefined,
    files ? '    protected readonly storage: ObjectStorage,' : undefined,
    '  ) {}',
    '',
    federated ? lines(
      '  /**',
      '   * @Federated (ADR 0053): the same list across the selected tenants, for the platform role. Read-only transaction',
      '   * in which row-level security opens only the federated policies, for these tenants; never cached; audited.',
      '   */',
      `  async findFederated(query: ListQuery, tenants: unknown): Promise<Page<{ tenantId: string; record: ${e.name}ResponseDto }>> {`,
      '    const tenantIds = await this.uow.federatedTenants(tenants);',
      `    const show = ${fieldPolicy ? `(row: ${e.name}) => this.present(row)` : present};`,
      '    const page = await this.uow.runFederated(tenantIds, async manager => {',
      '      const [rows, total] = await this.repository.findPage(manager, query);',
      `      const owners: { id: string; tenant_id: string }[] = rows.length ? await manager.query(${q(`SELECT id, tenant_id FROM "${e.table}" WHERE id = ANY($1)`)}, [rows.map(r => r.id)]) : [];`,
      '      const tenantOf = new Map(owners.map(o => [o.id, o.tenant_id]));',
      '      return { items: rows.map(row => ({ tenantId: tenantOf.get(row.id)!, record: show(row) })), page: query.page, size: query.size, total };',
      '    });',
      `    await this.audit.security('federated.read', 'success', { resource: ${q(e.resource)}, tenants: tenantIds.length, returned: page.items.length });`,
      '    return page;',
      '  }',
      '',
    ) : undefined,
    `  async findAll(query: ListQuery): Promise<Page<${e.name}ResponseDto>> {`,
    cached ? `    return this.cache.read(CACHE_SELF, CACHE_DEPS, this.viewer(), JSON.stringify(['list', query]), async () => {` : undefined,
    `    const [rows, total] = await this.uow.run(manager => this.repository.findPage(manager, query${ownerArg('read')})${scopeArg});`,
    `    return { items: rows.map(${present}), page: query.page, size: query.size, total };`,
    cached ? '    });' : undefined,
    '  }',
    '',
    '  /** The rows of findAll without the count and the cache: for tools that go through many records (exports). */',
    `  async findRows(query: ListQuery): Promise<${e.name}ResponseDto[]> {`,
    `    const [rows] = await this.uow.run(manager => this.repository.findPage(manager, query${ownerArg('read')})${scopeArg});`,
    `    return rows.map(${present});`,
    '  }',
    '',
    '  /**',
    '   * Count, sum, average, minimum or maximum over the rows the caller could list with the same filters (tenant,',
    '   * owner rows and drafts as in findAll). Numbers from NUMERIC columns stay strings, so no precision is lost.',
    '   */',
    `  async aggregate(query: AggregateQuery): Promise<{ fn: string; field: string | null; groupBy: string | null; value?: number | string | null; groups?: { key: unknown; value: number | string | null }[]; truncated?: boolean }> {`,
    `    const rows = await this.uow.run(manager => this.repository.aggregate(manager, query${ownerArg('read')})${scopeArg});`,
    '    const head = { fn: query.fn, field: query.field?.name ?? null, groupBy: query.groupBy?.name ?? null };',
    '    const { groupBy } = query;',
    '    if (!groupBy) return { ...head, value: measuredValue(query, rows[0]?.value) };',
    '    const groups = rows.slice(0, MAX_AGGREGATE_GROUPS).map(r => ({ key: groupKey(groupBy, r.key), value: measuredValue(query, r.value) }));',
    '    return { ...head, groups, truncated: rows.length > MAX_AGGREGATE_GROUPS };',
    '  }',
    '',
    `  async findOne(id: string): Promise<${e.name}ResponseDto> {`,
    cached
      ? `    return this.cache.read(CACHE_SELF, CACHE_DEPS, this.viewer(), JSON.stringify(['id', id]), async () =>\n      ${fieldPolicy ? 'this.present' : `to${e.name}Response`}(await this.uow.run(manager => this.load(id, manager)${scopeArg})));`
      : `    return ${fieldPolicy ? 'this.present' : `to${e.name}Response`}(await this.uow.run(manager => this.load(id, manager)${scopeArg}));`,
    '  }',
    expandMethod(e, m, scopeArg),
    searched ? lines(
      '',
      '  /** Full-text search: the engine ranks ids in the caller\'s scope; the records come through findAll, so every read rule applies. */',
      `  async search(text: string, page: number, size: number): Promise<Page<${e.name}ResponseDto>> {`,
      "    if (!this.searchEngine.configured) throw new ServiceUnavailableException('Search is not available.');",
      `    const scope = { ${tenantSearch ? 'tenant: currentContext()?.tenant?.id' : ''}${tenantSearch && owned ? ', ' : ''}${owned ? "owner: currentRowOwner(POLICY_ENTITY, 'read')" : ''} };`,
      `    const hits = await this.searchEngine.find(${q(e.kebab)}, text, scope, page, size).catch(() => {`,
      "      throw new ServiceUnavailableException('Search is not available.');",
      '    });',
      '    if (hits.ids.length === 0) return { items: [], page, size, total: hits.total };',
      "    const found = await this.findAll({ page: 0, size: hits.ids.length, sort: [], where: [{ column: 'id', op: 'in', value: hits.ids }] });",
      '    const byId = new Map(found.items.map(item => [item.id, item]));',
      '    return { items: hits.ids.flatMap(id => byId.get(id) ?? []), page, size, total: hits.total };',
      '  }',
    ) : undefined,
    cached ? lines(
      '',
      '  /** What the response depends on besides the request: the caller\'s effective roles (field policies) and row scope. */',
      '  protected viewer(): string {',
      `    return JSON.stringify([[...currentRoles(\`\${POLICY_ENTITY}:read\`)].sort(), ${owned ? "currentRowOwner(POLICY_ENTITY, 'read') ?? null" : 'null'}]);`,
      '  }',
    ) : undefined,
    fieldPolicy ? lines(
      '',
      '  /** The response for the current caller: fields their roles may not see are left out (field policies). */',
      `  protected present(entity: ${e.name}): ${e.name}ResponseDto {`,
      `    return redact(to${e.name}Response(entity), hiddenFields(POLICY_ENTITY, currentRoles(\`\${POLICY_ENTITY}:read\`)));`,
      '  }',
    ) : undefined,
    e.actions.includes('create') ? lines(
      '',
      `  async create(${fieldPolicy ? 'body' : 'dto'}: Create${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      fieldPolicy ? "    const dto = await this.writable(body, 'create');" : undefined,
      `    validate${e.name}(dto, 'create');`,
      remote.call,
      synced ? '    const key = writeKey();\n    let repeated = false;' : undefined,
      '    const id = await this.uow.run(async manager => {',
      synced ? `      if (key !== undefined && (repeated = await alreadyCreated(manager, ${e.name}, key))) return key;` : undefined,
      `      const entity = apply${e.name}Dto(manager.create(${e.name}${hasDefaults ? `, { ...${UP(e)}_DEFAULTS }` : ''}), dto);`,
      owned ? `      entity.${OWNER_PROPERTY} = currentContext()?.principal?.subject ?? null;` : undefined,
      f.activeStatus ? '      entity.isActive = true; // @ActiveStatus: new records are always active' : undefined,
      f.audited ? '      Object.assign(entity, this.stamp(true));' : undefined,
      '      await this.resolveReferences(manager, entity, dto);',
      quota ? `      await enforceQuota(manager, RESOURCE, ${e.name});` : undefined,
      synced ? '      if (key !== undefined) entity.id = key;' : undefined,
      `      const saved = await manager.save(${e.name}, entity);`,
      '      return saved.id;',
      `    }${scopeArg});`,
      synced ? '    if (repeated) return this.findOne(id);' : undefined,
      "    await this.audit.change('create', RESOURCE, id);",
      '    return this.findOne(id);',
      '  }',
      '',
      '  /** Bulk create, all or nothing: every body is checked first, then one transaction saves them all (at most 100). */',
      `  async createMany(${fieldPolicy ? 'bodies' : 'dtos'}: readonly Create${e.name}Dto[]): Promise<${e.name}ResponseDto[]> {`,
      fieldPolicy ? "    const dtos: Create${e.name}Dto[] = [];".replace('${e.name}', e.name) : undefined,
      fieldPolicy ? "    for (const body of bodies) dtos.push(await this.writable(body, 'create'));" : undefined,
      '    for (const dto of dtos) {',
      `      validate${e.name}(dto, 'create');`,
      remote.call ? '  ' + remote.call : undefined,
      '    }',
      '    const ids = await this.uow.run(async manager => {',
      '      const saved: string[] = [];',
      '      for (const dto of dtos) {',
      `        const entity = apply${e.name}Dto(manager.create(${e.name}${hasDefaults ? `, { ...${UP(e)}_DEFAULTS }` : ''}), dto);`,
      owned ? `        entity.${OWNER_PROPERTY} = currentContext()?.principal?.subject ?? null;` : undefined,
      f.activeStatus ? '        entity.isActive = true;' : undefined,
      f.audited ? '        Object.assign(entity, this.stamp(true));' : undefined,
      '        await this.resolveReferences(manager, entity, dto);',
      quota ? `        await enforceQuota(manager, RESOURCE, ${e.name});` : undefined,
      `        saved.push((await manager.save(${e.name}, entity)).id);`,
      '      }',
      '      return saved;',
      `    }${scopeArg});`,
      '    for (const id of ids) {',
      "      await this.audit.change('create', RESOURCE, id);",
      '    }',
      '    const out: ' + `${e.name}ResponseDto[] = [];`,
      '    for (const id of ids) out.push(await this.findOne(id));',
      '    return out;',
      '  }',
      '',
      `  /** Full replace (PUT): properties missing from the body are cleared or reset to their defaults. */`,
      `  async replace(id: string, ${fieldPolicy ? 'body' : 'dto'}: Create${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      fieldPolicy ? "    const dto = await this.writable(body, 'update');" : undefined,
      `    validate${e.name}(dto, 'create');`,
      remote.call,
      written('this.overwrite(manager, id, dto)'),
      "    await this.audit.change('update', RESOURCE, id);",
      '    return this.findOne(id);',
      '  }',
      '',
      '  /** One full replace, inside the transaction of replace() or replaceMany(). */',
      `  protected async overwrite(manager: EntityManager, id: string, dto: Create${e.name}Dto): Promise<void> {`,
      `    const entity = await this.load(id, manager${owned ? ", 'update'" : ''});`,
      `    const cleared = Object.fromEntries(Object.keys(new Create${e.name}DtoShape()).map(k => [k, null]));`,
      fieldPolicy
        ? `    // Fields the caller may not set keep their stored value: they are neither cleared nor reset to a default.\n    apply${e.name}Dto(entity, redact({ ...cleared, ${hasDefaults ? `...${UP(e)}_DEFAULTS, ` : ''}...dto }, readOnlyFields(POLICY_ENTITY, currentRoles(\`\${POLICY_ENTITY}:update\`))) as Create${e.name}Dto);`
        : `    apply${e.name}Dto(entity, { ...cleared, ${hasDefaults ? `...${UP(e)}_DEFAULTS, ` : ''}...dto } as Create${e.name}Dto);`,
      f.audited ? '    Object.assign(entity, this.stamp());' : undefined,
      '    await this.resolveReferences(manager, entity, dto);',
      `    await manager.save(${e.name}, entity);`,
      '  }',
    ) : undefined,
    e.actions.includes('update') ? lines(
      '',
      `  async update(id: string, ${fieldPolicy ? 'body' : 'dto'}: Update${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      fieldPolicy ? "    const dto = await this.writable(body, 'update');" : undefined,
      `    validate${e.name}(dto, 'update');`,
      remote.call,
      written('this.change(manager, id, dto)'),
      "    await this.audit.change('update', RESOURCE, id);",
      '    return this.findOne(id);',
      '  }',
      '',
      '  /** One partial update, inside the transaction of update() or updateMany(). */',
      `  protected async change(manager: EntityManager, id: string, dto: Update${e.name}Dto): Promise<void> {`,
      `    const entity = await this.load(id, manager${owned ? ", 'update'" : ''});`,
      ver ? `    if (dto.${ver} !== entity.${ver}) throw new ConflictException('The record was changed by someone else; reload it and retry.');` : undefined,
      `    apply${e.name}Dto(entity, dto);`,
      f.audited ? '    Object.assign(entity, this.stamp());' : undefined,
      '    await this.resolveReferences(manager, entity, dto);',
      `    await manager.save(${e.name}, entity);`,
      '  }',
    ) : undefined,
    bulkServiceMethods(e, m, { owned, fieldPolicy, scopeArg, remoteCall: remote.call }),
    e.actions.includes('delete') ? lines(
      '',
      '  async remove(id: string): Promise<void> {',
      dropsFiles ? '    const files = await this.uow.run(async manager => {' : '    await this.uow.run(async manager => {',
      synced ? `      await alreadyWritten(manager, RESOURCE, id, ${lockFor('delete')});` : undefined,
      `      const entity = await this.load(id, manager${owned ? ", 'delete'" : ''});`,
      f.softDelete
        // @SoftDelete: the row stays (deleted_at is set) and every query leaves it out; restore() brings it back.
        ? `      await manager.softDelete(${e.name}, { id: entity.id });`
        : m.tenancy.mode === 'schema' && e.scope === 'global'
        // Shared reference data: rows that point at it live in every tenant schema, out of reach of this transaction.
        // The foreign keys (CASCADE, SET NULL or RESTRICT) handle them in the database.
        ? `      await manager.delete(${e.name}, { id: entity.id });`
        : `      await manager.remove(${e.name}, entity);`,
      dropsFiles ? `      return [${e.files!.map(x => `entity.${x.name}`).join(', ')}];` : undefined,
      `    }${scopeArg});`,
      dropsFiles ? '    // The objects go once the row is gone (ADR 0050); a failed delete only leaves an orphan for check-objects.\n    for (const file of files) if (file) await this.storage.remove(file.key);' : undefined,
      "    await this.audit.change('delete', RESOURCE, id);",
      '  }',
      '',
      '  /** Bulk delete, all or nothing: an id that is unknown (or not the caller\'s, with rows: owner) fails the whole request. */',
      '  async removeMany(ids: readonly string[]): Promise<void> {',
      dropsFiles ? '    const files = await this.uow.run(async manager => {\n      const found: (StoredFile | null)[] = [];' : '    await this.uow.run(async manager => {',
      '      for (const id of ids) {',
      `        const entity = await this.load(id, manager${owned ? ", 'delete'" : ''});`,
      dropsFiles ? `        found.push(${e.files!.map(x => `entity.${x.name}`).join(', ')});` : undefined,
      f.softDelete
        ? `        await manager.softDelete(${e.name}, { id: entity.id });`
        : m.tenancy.mode === 'schema' && e.scope === 'global'
        ? `        await manager.delete(${e.name}, { id: entity.id });`
        : `        await manager.remove(${e.name}, entity);`,
      '      }',
      dropsFiles ? '      return found;' : undefined,
      `    }${scopeArg});`,
      dropsFiles ? '    for (const file of files) if (file) await this.storage.remove(file.key);' : undefined,
      '    for (const id of ids) {',
      "      await this.audit.change('delete', RESOURCE, id);",
      '    }',
      '  }',
    ) : undefined,
    featureMethods(e, m, { owned, fieldPolicy, quota, scopeArg, present }),
    files ? fileServiceMethods(e, { owned, scopeArg, cached }) : undefined,
    '',
    owned ? "  /** Loads a record the caller may act on: with rows: owner, another subject's record is not found (404). */" : undefined,
    `  protected async load(id: string, manager: EntityManager${owned ? ", action: 'read' | 'update' | 'delete' = 'read'" : ''}): Promise<${e.name}> {`,
    `    const entity = await this.repository.findById(manager, id${owned ? ', currentRowOwner(POLICY_ENTITY, action)' : ''});`,
    `    if (!entity) throw new NotFoundException(${q(`${e.name} not found.`)});`,
    '    return entity;',
    '  }',
    e.actions.includes('create') || e.actions.includes('update') ? lines(
      '',
      `  protected async resolveReferences(${refChecks.length ? 'manager' : '_manager'}: EntityManager, ${manys.length ? 'entity' : '_entity'}: ${e.name}, ${refChecks.length ? 'dto' : '_dto'}: Create${e.name}Dto | Update${e.name}Dto): Promise<void> {`,
      ...refChecks,
      '  }',
      remote.method,
      singles.length ? lines(
        '',
        '  private async requireAll(manager: EntityManager, target: EntityTarget<ObjectLiteral>, ids: string[], property: string, owner?: string): Promise<void> {',
        '    if (!(await this.repository.allExist(manager, target, ids, owner))) throw new BadRequestException(`${property} references an unknown record.`);',
        '  }',
      ) : undefined,
      fieldPolicy ? lines(
        '',
        '  /** Drops the fields the caller may not set (field policies) and audits the attempt; the stored values are kept. */',
        `  protected async writable<T extends object>(dto: T, action: 'create' | 'update'): Promise<T> {`,
        '    const result = writable(dto, readOnlyFields(POLICY_ENTITY, currentRoles(`${POLICY_ENTITY}:${action}`)));',
        "    if (result.ignored.length) await this.audit.security('policy.fields.ignored', 'failure', { resource: RESOURCE, fields: result.ignored });",
        '    return result.dto;',
        '  }',
      ) : undefined,
    ) : undefined,
    '}',
    e.actions.includes('create') ? lines(
      '',
      `/** Property names of Create${e.name}Dto, used by replace() to clear omitted properties. */`,
      `class Create${e.name}DtoShape {`,
      ...e.fields.filter(f => !f.version).map(f => `  ${f.name} = null;`),
      ...e.fields.filter(f => f.kind === 'imageBlob').map(f => `  ${f.name}ContentType = null;`),
      ...singles.filter(r => !r.required).map(r => `  ${r.dtoProperty} = null;`),
      '}',
    ) : undefined,
  ));
  return cached ? withInvalidation(source, e) : source;
}

/** Response cache (ADR 0026): bump the resource's version after every committed write, before its audit record. */
function withInvalidation(source: string, e: EntityModel): string {
  return source.replace(/^( +)await this\.audit\.change\('(create|update|delete|restore|draft|publish|transition)'/gm,
    (match, indent: string) => `${indent}await this.cache.changed(RESOURCE, ${q(e.scope)});\n${match}`);
}

/** Service methods of the entity features (ADR 0025). */
function featureMethods(e: EntityModel, m: ProjectModel, o: { owned: boolean; fieldPolicy: boolean; quota: boolean; scopeArg: string; present: string }): string | undefined {
  const f = e.features;
  const act = (a: string) => (o.owned ? `, ${q(a)}` : '');
  const out: string[] = [];
  const presentOne = o.fieldPolicy ? 'this.present' : `to${e.name}Response`;
  if (f.audited) {
    out.push(lines(
      '',
      '  /** @Audited: who changed the record and when (and, for a new record, who created it). */',
      `  protected stamp(created = false): Partial<${e.name}> {`,
      '    const by = currentContext()?.principal?.subject ?? null;',
      '    const now = new Date();',
      '    return created ? { createdBy: by, createdDate: now, lastModifiedBy: by, lastModifiedDate: now } : { lastModifiedBy: by, lastModifiedDate: now };',
      '  }',
      '',
      '  /** The record\'s changes from the audit log, newest first (at most 100). */',
      `  async history(id: string): Promise<${e.name}HistoryEntryDto[]> {`,
      `    await this.uow.run(manager => this.load(id, manager)${o.scopeArg});`,
      '    return this.audit.history(RESOURCE, id);',
      '  }',
    ));
  }
  if (f.softDelete && e.actions.includes('delete')) {
    out.push(lines(
      '',
      '  /** Brings back a soft-deleted record (@SoftDelete). 409 when one of its unique values was taken meanwhile. */',
      `  async restore(id: string): Promise<${e.name}ResponseDto> {`,
      '    await this.uow.run(async manager => {',
      `      const entity = await this.repository.findDeleted(manager, id${o.owned ? ", currentRowOwner(POLICY_ENTITY, 'delete')" : ''});`,
      `      if (!entity) throw new NotFoundException(${q(`${e.name} not found among deleted records.`)});`,
      `      await manager.restore(${e.name}, { id: entity.id });`,
      f.audited ? `      await manager.update(${e.name}, { id: entity.id }, this.stamp());` : undefined,
      `    }${o.scopeArg});`,
      "    await this.audit.change('restore', RESOURCE, id);",
      '    return this.findOne(id);',
      '  }',
    ));
  }
  if (f.draftable && e.actions.includes('update')) {
    out.push(lines(
      '',
      '  /** Copies a record into a new draft (@Draftable). The original is unchanged until the draft is published. */',
      `  async draft(id: string): Promise<${e.name}ResponseDto> {`,
      '    const draftId = await this.uow.run(async manager => {',
      `      const original = await this.load(id, manager${act('update')});`,
      `      if (original.isDraft) throw new BadRequestException(${q(`This ${e.name} is a draft already; change it or publish it.`)});`,
      `      const draft = manager.create(${e.name}, this.copyOf(original));`,
      '      draft.isDraft = true;',
      '      draft.draftOfId = original.id;',
      o.owned ? `      draft.${OWNER_PROPERTY} = currentContext()?.principal?.subject ?? null;` : undefined,
      f.audited ? '      Object.assign(draft, this.stamp(true));' : undefined,
      o.quota ? `      await enforceQuota(manager, RESOURCE, ${e.name});` : undefined,
      `      return (await manager.save(${e.name}, draft)).id;`,
      `    }${o.scopeArg});`,
      "    await this.audit.change('draft', RESOURCE, draftId);",
      '    return this.findOne(draftId);',
      '  }',
      '',
      '  /**',
      "   * Publishes a draft: its content replaces the original's and the draft is removed. Fields the caller may not set",
      '   * (field policies) keep the original\'s value, so publishing cannot get around a write policy.',
      '   */',
      `  async publish(id: string): Promise<${e.name}ResponseDto> {`,
      '    const target = await this.uow.run(async manager => {',
      `      const draft = await this.load(id, manager${act('update')});`,
      `      if (!draft.isDraft) throw new BadRequestException(${q(`This ${e.name} is not a draft.`)});`,
      '      if (!draft.draftOfId) {',
      '        draft.isDraft = false;',
      f.audited ? '        Object.assign(draft, this.stamp());' : undefined,
      `        await manager.save(${e.name}, draft);`,
      '        return draft.id;',
      '      }',
      `      const original = await this.load(draft.draftOfId, manager${act('update')});`,
      o.fieldPolicy
        ? "      Object.assign(original, this.copyOf(draft, new Set(readOnlyFields(POLICY_ENTITY, currentRoles(`${POLICY_ENTITY}:update`)))));"
        : '      Object.assign(original, this.copyOf(draft));',
      f.audited ? '      Object.assign(original, this.stamp());' : undefined,
      `      await manager.save(${e.name}, original);`,
      `      await manager.delete(${e.name}, { id: draft.id });`,
      '      return original.id;',
      `    }${o.scopeArg});`,
      "    if (target !== id) await this.audit.change('delete', RESOURCE, id);",
      "    await this.audit.change('publish', RESOURCE, target);",
      '    return this.findOne(target);',
      '  }',
      '',
      `  protected copyOf(source: ${e.name}, skip: ReadonlySet<string> = new Set()): Partial<${e.name}> {`,
      `    const out: Partial<Record<keyof ${e.name}, unknown>> = {};`,
      '    for (const key of COPIED) if (!skip.has(key)) out[key] = source[key];',
      `    return out as Partial<${e.name}>;`,
      '  }',
    ));
  }
  if (f.trackViews) {
    out.push(lines(
      '',
      '  /** Tracks who should read the record (@TrackViews). Receivers already tracked keep their status. */',
      `  async assignReceivers(id: string, receivers: readonly string[]): Promise<${e.name}ReceiptDto[]> {`,
      '    const rows = await this.uow.run(async manager => {',
      `      await this.load(id, manager${act('update')});`,
      '      await this.repository.assignReceivers(manager, id, receivers);',
      '      return this.repository.receipts(manager, id);',
      `    }${o.scopeArg});`,
      "    await this.audit.change('receivers', RESOURCE, id);",
      '    return rows.map(toReceipt);',
      '  }',
      '',
      '  /** Reads the record and marks it seen when the caller is one of its receivers (@TrackViews). */',
      `  async view(id: string): Promise<${e.name}ResponseDto> {`,
      `    return ${presentOne}(await this.uow.run(async manager => {`,
      '      const entity = await this.load(id, manager);',
      '      const subject = currentContext()?.principal?.subject;',
      '      if (subject) await this.repository.markSeen(manager, id, subject);',
      '      return entity;',
      `    }${o.scopeArg}));`,
      '  }',
      '',
      '  /** Who was asked to read the record and whether they have (needs the update permission). */',
      `  async receipts(id: string): Promise<${e.name}ReceiptDto[]> {`,
      '    const rows = await this.uow.run(async manager => {',
      `      await this.load(id, manager${act('update')});`,
      '      return this.repository.receipts(manager, id);',
      `    }${o.scopeArg});`,
      '    return rows.map(toReceipt);',
      '  }',
    ));
  }
  void m;
  return out.length ? out.join('\n') : undefined;
}

/** services/<entity>.service.ts — custom, scaffolded once. */
export function customService(e: EntityModel): string {
  return file(`${SCAFFOLD_TS}
// Add business rules here by overriding methods of ${e.name}GeneratedService, for example:
//   override async create(dto: Create${e.name}Dto) { /* checks */ return super.create(dto); }
import { Injectable } from '@nestjs/common';
import { ${e.name}GeneratedService } from './${e.kebab}.service.generated.js';

@Injectable()
export class ${e.name}Service extends ${e.name}GeneratedService {}
`);
}

/** controllers/<entity>.controller.generated.ts — REST endpoints, each with an explicit permission. */
export function controllerFile(e: EntityModel, m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const P = `${UP(e)}_PERMISSIONS`;
  const guard = (a: string) => e.publicActions.includes(a as never) ? '  @Public()' : `  @RequirePermission(${P}.${a})`;
  const writes = e.actions.includes('create');
  const fieldPolicy = e.fields.some(f => f.access);
  const resp = [
    "  @api.ApiBadRequestResponse({ description: 'Invalid input' })",
    ...(e.publicActions.length === e.actions.length ? [] : ["  @api.ApiUnauthorizedResponse({ description: 'Missing or invalid token' })", "  @api.ApiForbiddenResponse({ description: 'Not allowed' })"]),
  ];
  const idPipe = "@Param('id', new ParseUUIDPipe()) id: string";
  const includes = includableRelations(e, m);
  const INC = `${UP(e)}_INCLUDES`;
  const includeQuery = includes.length
    ? `  @api.ApiQuery({ name: 'include', required: false, schema: { type: 'string' }, description: 'Comma-separated relations to show as full records: ${includes.map(r => r.name).join(', ')}' })`
    : undefined;
  const files = Boolean(e.files?.length) && e.actions.includes('update');
  const federated = m.tenancy.mode === 'shared' && e.features.federated;
  const security = [e.publicActions.length ? 'Public' : '', e.publicActions.length < e.actions.length || federated ? 'RequirePermission' : '', (shared && e.scope === 'global') || federated ? 'TenantScope' : ''].filter(Boolean).join(', ');
  return file(lines(
    GENERATED_TS,
    `import { ${[writes || e.actions.includes('update') ? 'Body' : '', 'Controller', e.actions.includes('delete') || files ? 'Delete' : '', includes.length ? 'ForbiddenException' : '', 'Get', e.actions.includes('delete') || e.features.trackViews || e.features.draftable || files ? 'HttpCode' : '', files ? 'Headers' : '', 'Param', 'ParseUUIDPipe', e.actions.includes('update') ? 'Patch' : '', writes || e.actions.includes('delete') ? 'Post' : '', writes || files ? 'Put' : '', 'Query', files ? 'Redirect' : '', files ? 'UnsupportedMediaTypeException' : ''].filter(Boolean).join(', ')} } from '@nestjs/common';`,
    "import * as api from '@nestjs/swagger';",
    writes || e.actions.includes('delete') ? `import { ${[ 'ArrayMaxSize', 'ArrayMinSize', e.actions.includes('delete') ? 'ArrayUnique' : '', 'IsArray', e.actions.includes('delete') ? 'IsUUID' : '', writes ? 'ValidateNested' : ''].filter(Boolean).join(', ')} } from 'class-validator';` : undefined,
    writes ? "import { Type } from 'class-transformer';" : undefined,
    `import { ${security} } from '${SRC}security/decorators.generated.js';`,
    `import { parseAggregateQuery, ${includes.length ? 'parseInclude, ' : ''}parseListQuery } from '${SRC}common/query/list-query.generated.js';`,
    m.search && e.features.searchable ? `import { parseSearchQuery } from '${SRC}search/search-client.generated.js';` : undefined,
    fieldPolicy || includes.length ? `import { ${['currentRoles', fieldPolicy ? 'hiddenFields' : '', includes.length ? 'isAllowed' : ''].filter(Boolean).join(', ')} } from '${SRC}security/policies/policies.generated.js';` : undefined,
    `import { ${e.name}Service } from '../services/${e.kebab}.service.js';`,
    `import { ${[`${e.name}PageDto`, federated ? `${e.name}FederatedPageDto` : '', `${e.name}ResponseDto`, e.features.audited ? `${e.name}HistoryEntryDto` : '', e.features.trackViews ? `${e.name}ReceiptDto, ${e.name}ReceiversDto` : ''].filter(Boolean).join(', ')} } from '../dto/${e.kebab}-response.dto.generated.js';`,
    writes ? `import { Create${e.name}Dto } from '../dto/create-${e.kebab}.dto.generated.js';` : undefined,
    e.actions.includes('update') ? `import { Update${e.name}Dto } from '../dto/update-${e.kebab}.dto.generated.js';` : undefined,
    `import { ${e.name}ListQuery } from '../dto/${e.kebab}-query.dto.generated.js';`,
    `import { ${[includes.length ? INC : '', `${UP(e)}_LIST_SPEC`, e.publicActions.length < e.actions.length ? P : '', fieldPolicy ? 'POLICY_ENTITY' : ''].filter(Boolean).join(', ')} } from '../constants/${e.kebab}.constants.generated.js';`,
    '',
    e.actions.includes('create') ? lines(
      `/** Body of POST /api/${e.resource}/bulk. Each item is checked like a single create (unknown properties refused). */`,
      `export class Bulk${e.name}CreateDto {`,
      `  @api.ApiProperty({ type: [Create${e.name}Dto], minItems: 1, maxItems: 100 })`,
      '  @IsArray()',
      '  @ArrayMinSize(1)',
      '  @ArrayMaxSize(100)',
      '  @ValidateNested({ each: true })',
      `  @Type(() => Create${e.name}Dto)`,
      `  items!: Create${e.name}Dto[];`,
      '}',
      '',
    ) : undefined,
    e.actions.includes('delete') ? lines(
      `/** Body of POST /api/${e.resource}/bulk-delete. */`,
      `export class Bulk${e.name}DeleteDto {`,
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
    `@api.ApiTags(${q(e.name)})`,
    e.publicActions.length === e.actions.length ? undefined : '@api.ApiBearerAuth()',
    shared ? (e.scope === 'global'
      ? `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: false, description: 'Tenant id; optional for shared reference data' })\n@TenantScope('global')`
      : `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: true, description: 'Tenant id (a tenant you are a member of)' })`) : undefined,
    `@Controller(${q(e.resource)})`,
    `export class ${e.name}Controller {`,
    `  constructor(private readonly service: ${e.name}Service) {}`,
    '',
    '  @Get()',
    guard('read'),
    `  @${e.name}ListQuery()`,
    `  @api.ApiOkResponse({ type: ${e.name}PageDto })`,
    ...resp,
    includeQuery,
    includes.length ? lines(
      `  async findAll(@Query() query: Record<string, unknown>): Promise<${e.name}PageDto> {`,
      '    const { include: rawInclude, ...rest } = query;',
      '    const include = this.includes(rawInclude);',
      fieldPolicy
        ? `    // Fields hidden from the caller cannot be filtered or sorted on (that would reveal their values).\n    const page = await this.service.findAll(parseListQuery(rest, ${UP(e)}_LIST_SPEC, hiddenFields(POLICY_ENTITY, currentRoles(${P}.read))));`
        : `    const page = await this.service.findAll(parseListQuery(rest, ${UP(e)}_LIST_SPEC));`,
      `    return { ...page, items: await this.service.expand(page.items, include) } as ${e.name}PageDto;`,
      '  }',
    ) : lines(
    `  findAll(@Query() query: Record<string, unknown>): Promise<${e.name}PageDto> {`,
    fieldPolicy
      ? `    // Fields hidden from the caller cannot be filtered or sorted on (that would reveal their values).\n    return this.service.findAll(parseListQuery(query, ${UP(e)}_LIST_SPEC, hiddenFields(POLICY_ENTITY, currentRoles(${P}.read)))) as Promise<${e.name}PageDto>;`
      : `    return this.service.findAll(parseListQuery(query, ${UP(e)}_LIST_SPEC)) as Promise<${e.name}PageDto>;`,
    '  }',
    ),
    federated ? lines(
      '',
      "  @Get('federated')",
      "  @TenantScope('none')",
      "  @RequirePermission('platform:federated')",
      "  @api.ApiOperation({ summary: 'The list across tenants (@Federated): platform role only, read-only, audited' })",
      `  @api.ApiHeader({ name: ${q(m.tenancy.header)}, required: false, description: 'Not used: tenants are chosen with ?tenants=' })`,
      "  @api.ApiQuery({ name: 'tenants', required: false, schema: { type: 'string' }, description: 'Comma-separated tenant ids, at most 1000 (default: every active tenant, when there are at most 1000)' })",
      `  @${e.name}ListQuery()`,
      `  @api.ApiOkResponse({ type: ${e.name}FederatedPageDto })`,
      `  findFederated(@Query() query: Record<string, unknown>): Promise<${e.name}FederatedPageDto> {`,
      '    const { tenants, ...rest } = query;',
      fieldPolicy
        ? `    return this.service.findFederated(parseListQuery(rest, ${UP(e)}_LIST_SPEC, hiddenFields(POLICY_ENTITY, currentRoles(${P}.read))), tenants) as Promise<${e.name}FederatedPageDto>;`
        : `    return this.service.findFederated(parseListQuery(rest, ${UP(e)}_LIST_SPEC), tenants) as Promise<${e.name}FederatedPageDto>;`,
      '  }',
    ) : undefined,
    '',
    ...(e.actions.includes('create') ? [
      "  @Post('bulk')",
      guard('create'),
      "  @api.ApiOperation({ summary: 'Create up to 100 records in one transaction: all of them, or none' })",
      `  @api.ApiCreatedResponse({ type: [${e.name}ResponseDto] })`,
      ...resp,
      `  createMany(@Body() body: Bulk${e.name}CreateDto): Promise<${e.name}ResponseDto[]> {`,
      '    return this.service.createMany(body.items);',
      '  }',
      '',
    ] : []),
    ...(e.actions.includes('delete') ? [
      "  @Post('bulk-delete')",
      guard('delete'),
      '  @HttpCode(204)',
      "  @api.ApiOperation({ summary: 'Delete up to 100 records in one transaction: all of them, or none (404 if one is not found)' })",
      "  @api.ApiNoContentResponse({ description: 'Deleted' })",
      "  @api.ApiNotFoundResponse({ description: 'One of the records was not found; nothing was deleted' })",
      ...resp,
      `  async removeMany(@Body() body: Bulk${e.name}DeleteDto): Promise<void> {`,
      '    await this.service.removeMany(body.ids);',
      '  }',
      '',
    ] : []),
    "  @Get('aggregate')",
    guard('read'),
    "  @api.ApiOperation({ summary: 'Count, sum, avg, min or max over the rows a list with the same filters returns, optionally grouped' })",
    "  @api.ApiQuery({ name: 'fn', required: false, schema: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'], default: 'count' } })",
    "  @api.ApiQuery({ name: 'field', required: false, schema: { type: 'string' }, description: 'Numeric field to measure (not for count)' })",
    "  @api.ApiQuery({ name: 'groupBy', required: false, schema: { type: 'string' }, description: 'Field to group by (at most 100 groups, largest first)' })",
    "  @api.ApiOkResponse({ schema: { type: 'object', required: ['fn', 'field', 'groupBy'], properties: { fn: { type: 'string' }, field: { type: 'string', nullable: true }, groupBy: { type: 'string', nullable: true }, value: { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] }, truncated: { type: 'boolean' }, groups: { type: 'array', items: { type: 'object', properties: { key: {}, value: { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] } } } } } } })",
    ...resp,
    `  aggregate(@Query() query: Record<string, unknown>): Promise<unknown> {`,
    fieldPolicy
      ? `    // Hidden fields can be neither filtered, measured nor grouped by.\n    return this.service.aggregate(parseAggregateQuery(query, ${UP(e)}_LIST_SPEC, hiddenFields(POLICY_ENTITY, currentRoles(${P}.read))));`
      : `    return this.service.aggregate(parseAggregateQuery(query, ${UP(e)}_LIST_SPEC));`,
    '  }',
    '',
    ...(m.search && e.features.searchable ? [
      "  @Get('search')",
      guard('read'),
      "  @api.ApiQuery({ name: 'q', required: true, schema: { type: 'string', maxLength: 200 }, description: 'Words to find (simple query syntax: quoted phrases, -word, prefix*)' })",
      "  @api.ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 0 } })",
      `  @api.ApiQuery({ name: 'size', required: false, schema: { type: 'integer', minimum: 1, maximum: ${Math.min(50, m.security.maxPageSize)} } })`,
      `  @api.ApiOkResponse({ type: ${e.name}PageDto })`,
      "  @api.ApiServiceUnavailableResponse({ description: 'Search engine not available' })",
      ...resp,
      `  search(@Query() query: Record<string, unknown>): Promise<${e.name}PageDto> {`,
      `    const { text, page, size } = parseSearchQuery(query, ${m.security.maxPageSize});`,
      `    return this.service.search(text, page, size) as Promise<${e.name}PageDto>;`,
      '  }',
      '',
    ] : []),
    "  @Get(':id')",
    guard('read'),
    `  @api.ApiOkResponse({ type: ${e.name}ResponseDto })`,
    "  @api.ApiNotFoundResponse({ description: 'Not found' })",
    ...resp,
    includeQuery,
    includes.length ? lines(
      `  async findOne(${idPipe}, @Query('include') rawInclude?: unknown): Promise<${e.name}ResponseDto> {`,
      '    const include = this.includes(rawInclude);',
      '    const [one] = await this.service.expand([await this.service.findOne(id)], include);',
      '    return one!;',
      '  }',
      '',
      '  /** Validates `include` and checks that the caller may read every target it names (403 otherwise). */',
      '  private includes(raw: unknown): string[] {',
      `    const include = parseInclude(raw, ${INC});`,
      '    for (const name of include) {',
      `      const permission = ${INC}[name];`,
      "      if (permission && !isAllowed(currentRoles(permission), permission)) throw new ForbiddenException(`You do not have permission to read '${name}'.`);",
      '    }',
      '    return include;',
      '  }',
    ) : lines(
    `  findOne(${idPipe}): Promise<${e.name}ResponseDto> {`,
    '    return this.service.findOne(id);',
    '  }',
    ),
    writes ? lines(
      '',
      '  @Post()',
      guard('create'),
      `  @api.ApiCreatedResponse({ type: ${e.name}ResponseDto })`,
      ...resp,
      `  create(@Body() dto: Create${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      '    return this.service.create(dto);',
      '  }',
      '',
      "  @Put(':id')",
      guard('update'),
      `  @api.ApiOkResponse({ type: ${e.name}ResponseDto })`,
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      ...resp,
      `  replace(${idPipe}, @Body() dto: Create${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      '    return this.service.replace(id, dto);',
      '  }',
    ) : undefined,
    e.actions.includes('update') ? lines(
      '',
      "  @Patch(':id')",
      guard('update'),
      `  @api.ApiOkResponse({ type: ${e.name}ResponseDto })`,
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      e.versionField ? "  @api.ApiConflictResponse({ description: 'Stale version' })" : undefined,
      ...resp,
      `  update(${idPipe}, @Body() dto: Update${e.name}Dto): Promise<${e.name}ResponseDto> {`,
      '    return this.service.update(id, dto);',
      '  }',
    ) : undefined,
    e.actions.includes('delete') ? lines(
      '',
      "  @Delete(':id')",
      '  @HttpCode(204)',
      guard('delete'),
      "  @api.ApiNoContentResponse({ description: 'Deleted' })",
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      "  @api.ApiConflictResponse({ description: 'Still referenced' })",
      ...resp,
      `  remove(${idPipe}): Promise<void> {`,
      '    return this.service.remove(id);',
      '  }',
    ) : undefined,
    ...featureEndpoints(e, guard, resp, idPipe),
    ...fileEndpoints(e, guard, resp, idPipe),
    '}',
    files ? RAW_BODY_HELPER : undefined,
  ));
}

/** Endpoints of the entity features (ADR 0025); each reuses the permission of the CRUD action it amounts to. */
function featureEndpoints(e: EntityModel, guard: (a: string) => string, resp: string[], idPipe: string): string[] {
  const f = e.features;
  const out: string[] = [];
  const nf = "  @api.ApiNotFoundResponse({ description: 'Not found' })";
  if (f.audited) out.push(lines(
    '',
    "  @Get(':id/history')",
    guard('read'),
    `  @api.ApiOkResponse({ type: ${e.name}HistoryEntryDto, isArray: true, description: 'Changes from the audit log, newest first (@Audited)' })`,
    nf, ...resp,
    `  history(${idPipe}): Promise<${e.name}HistoryEntryDto[]> {`,
    '    return this.service.history(id);',
    '  }',
  ));
  if (f.softDelete && e.actions.includes('delete')) out.push(lines(
    '',
    "  @Post(':id/restore')",
    '  @HttpCode(200)',
    guard('delete'),
    `  @api.ApiOkResponse({ type: ${e.name}ResponseDto, description: 'Restored (@SoftDelete)' })`,
    "  @api.ApiNotFoundResponse({ description: 'Not found among deleted records' })",
    "  @api.ApiConflictResponse({ description: 'A unique value is taken' })",
    ...resp,
    `  restore(${idPipe}): Promise<${e.name}ResponseDto> {`,
    '    return this.service.restore(id);',
    '  }',
  ));
  if (f.draftable && e.actions.includes('update')) out.push(lines(
    '',
    "  @Post(':id/draft')",
    guard('update'),
    `  @api.ApiCreatedResponse({ type: ${e.name}ResponseDto, description: 'A new draft of the record (@Draftable)' })`,
    nf, ...resp,
    `  draft(${idPipe}): Promise<${e.name}ResponseDto> {`,
    '    return this.service.draft(id);',
    '  }',
    '',
    "  @Post(':id/publish')",
    '  @HttpCode(200)',
    guard('update'),
    `  @api.ApiOkResponse({ type: ${e.name}ResponseDto, description: 'The original with the draft published into it; the draft is removed' })`,
    nf, ...resp,
    `  publish(${idPipe}): Promise<${e.name}ResponseDto> {`,
    '    return this.service.publish(id);',
    '  }',
  ));
  if (f.trackViews) out.push(lines(
    '',
    "  @Post(':id/assign-receivers')",
    '  @HttpCode(200)',
    guard('update'),
    `  @api.ApiOkResponse({ type: ${e.name}ReceiptDto, isArray: true, description: 'Every receiver of the record (@TrackViews)' })`,
    nf, ...resp,
    `  assignReceivers(${idPipe}, @Body() dto: ${e.name}ReceiversDto): Promise<${e.name}ReceiptDto[]> {`,
    '    return this.service.assignReceivers(id, dto.receivers);',
    '  }',
    '',
    "  @Get(':id/view')",
    guard('read'),
    `  @api.ApiOkResponse({ type: ${e.name}ResponseDto, description: 'The record; marked seen when the caller is a receiver' })`,
    nf, ...resp,
    `  view(${idPipe}): Promise<${e.name}ResponseDto> {`,
    '    return this.service.view(id);',
    '  }',
    '',
    "  @Get(':id/receipts')",
    guard('update'),
    `  @api.ApiOkResponse({ type: ${e.name}ReceiptDto, isArray: true })`,
    nf, ...resp,
    `  receipts(${idPipe}): Promise<${e.name}ReceiptDto[]> {`,
    '    return this.service.receipts(id);',
    '  }',
  ));
  return out;
}

/** <entity>.module.generated.ts and the custom <entity>.module.ts */
export function generatedModule(e: EntityModel): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ${entityClasses(e).join(', ')} } from './models/${e.kebab}.entity.generated.js';
import { ${e.name}Repository } from './repositories/${e.kebab}.repository.generated.js';
import { ${e.name}Service } from './services/${e.kebab}.service.js';
import { ${e.name}ToolsService } from './services/${e.kebab}-tools.service.generated.js';
import { ${e.name}Controller } from './controllers/${e.kebab}.controller.generated.js';
import { ${e.name}ToolsController } from './controllers/${e.kebab}-tools.controller.generated.js';
import { UnitOfWork } from '../../../../database/unit-of-work.generated.js';

@Module({
  imports: [TypeOrmModule.forFeature([${entityClasses(e).join(', ')}])],
  // The tools come first: their fixed paths (export, check-unique, ...) must win over /:id on every HTTP adapter.
  controllers: [${e.name}ToolsController, ${e.name}Controller],
  providers: [${e.name}Repository, ${e.name}Service, ${e.name}ToolsService, UnitOfWork],
  exports: [${e.name}Repository, ${e.name}Service],
})
export class ${e.name}GeneratedModule {}
`);
}

export function customModule(e: EntityModel): string {
  return file(`${SCAFFOLD_TS}
// Add your own providers, controllers or imports for ${e.name} here.
import { Module } from '@nestjs/common';
import { ${e.name}GeneratedModule } from './${e.kebab}.module.generated.js';

@Module({
  imports: [${e.name}GeneratedModule],
  exports: [${e.name}GeneratedModule],
})
export class ${e.name}Module {}
`);
}

/** testing/<entity>.generated.spec.ts — unit tests (no database) for the mapper, validator and query whitelist. */
export function unitSpec(e: EntityModel, m: ProjectModel): string {
  const sortField = e.fields.find(f => f.sortable)?.name;
  const filter = e.fields.find(f => f.filters.includes('equals') && f.example !== undefined && f.kind !== 'boolean' && f.kind !== 'enum');
  return file(lines(
    GENERATED_TS,
    "import 'reflect-metadata';",
    "import assert from 'node:assert/strict';",
    "import { describe, it } from 'node:test';",
    "import { BadRequestException } from '@nestjs/common';",
    `import { parseListQuery } from '${SRC}common/query/list-query.generated.js';`,
    `import { ${UP(e)}_LIST_SPEC } from '../constants/${e.kebab}.constants.generated.js';`,
    // Without a valid example the mapping test is skipped, and so are its imports (lint refuses unused ones).
    e.exampleBlocker ? undefined : `import { ${e.name} } from '../models/${e.kebab}.entity.generated.js';`,
    e.exampleBlocker ? undefined : `import { apply${e.name}Dto, to${e.name}Response } from '../mappers/${e.kebab}.mapper.generated.js';`,
    '',
    `describe(${q(`${e.name} (generated unit)`)}, () => {`,
    e.exampleBlocker ? "  it.skip('maps an entity to its response (no valid example)', () => {});\n" : lines(
      "  it('maps a request body to an entity and back, without inverse relations', () => {",
      '    const body = {',
      ...e.fields.filter(f => !f.version && f.example !== undefined).map(f => `      ${f.name}: ${f.example},`),
      ...e.fields.filter(f => f.kind === 'imageBlob' && f.example !== undefined).map(f => `      ${f.name}ContentType: 'image/png',`),
      ...e.relations.filter(r => r.writable && (r.side === 'many-to-one' || r.side === 'one-to-one-owner')).map(r => `      ${r.dtoProperty}: '00000000-0000-4000-8000-0000000000aa',`),
      '    };',
      `    const entity = apply${e.name}Dto(Object.assign(new ${e.name}(), { id: '00000000-0000-4000-8000-000000000001'${e.versionField ? `, ${e.versionField}: 1` : ''}${e.features.audited ? ', createdDate: new Date(), lastModifiedDate: new Date()' : ''} }), body as never);`,
      `    const response = to${e.name}Response(entity) as unknown as Record<string, unknown>;`,
      "    assert.equal(response['id'], entity.id);",
      ...e.fields.filter(f => !f.version && f.example !== undefined && !['instant', 'zonedDateTime'].includes(f.kind)).map(f => `    assert.deepEqual(response[${q(f.name)}], body.${f.name});`),
      ...e.relations.filter(r => !r.writable).map(r => `    assert.equal(${q(r.name)} in response, false);`),
      '  });',
      '',
    ),
    "  it('accepts the default list query', () => {",
    `    const query = parseListQuery({}, ${UP(e)}_LIST_SPEC);`,
    '    assert.equal(query.page, 0);',
    `    assert.ok(query.size <= ${m.security.maxPageSize});`,
    '  });',
    '',
    "  it('rejects unknown parameters, fields and operators', () => {",
    `    for (const bad of [{ unknown: 'x' }, { 'nope.equals': 'x' }, { 'id.like': 'x' }, { size: '${m.security.maxPageSize + 1}' }, { page: '-1' }, { sort: 'password,asc' }, { sort: 'id,sideways' }]) {`,
    `      assert.throws(() => parseListQuery(bad, ${UP(e)}_LIST_SPEC), BadRequestException);`,
    '    }',
    '  });',
    '',
    "  it('rejects values of the wrong type', () => {",
    `    assert.throws(() => parseListQuery({ 'id.equals': "1' OR '1'='1" }, ${UP(e)}_LIST_SPEC), BadRequestException);`,
    '  });',
    sortField ? lines('', "  it('sorts by whitelisted fields', () => {", `    const query = parseListQuery({ sort: ${q(sortField + ',desc')} }, ${UP(e)}_LIST_SPEC);`, `    assert.deepEqual(query.sort, [{ column: ${q(sortField)}, direction: 'DESC' }]);`, '  });') : undefined,
    filter ? lines('', "  it('parses a typed filter', () => {", `    const query = parseListQuery({ ${q(filter.name + '.equals')}: String(${filter.example}) }, ${UP(e)}_LIST_SPEC);`, '    assert.equal(query.where.length, 1);', '  });') : undefined,
    '});',
  ));
}
