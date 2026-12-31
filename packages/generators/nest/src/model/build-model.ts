import { recoveryTargets, durationMinutes, type Field, type FieldType, type ProjectConfig, type SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import { LAYOUT_VERSION, PROJECT_LAYOUT_VERSION } from '@teamcodeme/stackfoundry-generator-core';
import { nest } from '@teamcodeme/stackfoundry-templates';
import { FieldError, mapField } from './fields.js';
import { buildDocumentEntity } from './documents.js';
import { offlineEntities } from './offline.js';
import { checkPolicyReferences, entityPolicy } from './policies.js';
import { ENTITY_CLASS_SUFFIXES, RESERVED_FIELD_NAMES, RESERVED_TABLE_NAMES, RESERVED_TYPE_NAMES, camel, kebab, plural, singular, snake } from './naming.js';

const { AUDIT_COLUMNS, DELETED_COLUMN, DRAFT_COLUMNS } = nest;
type ProjectModel = nest.ProjectModel;
type EntityModel = nest.EntityModel;
type RelationModel = nest.RelationModel;
type CrudAction = nest.CrudAction;

/** The origins of a Capacitor app webview (iOS, Android): the only non-http origins the API accepts (ADR 0056). */
const MOBILE_ORIGINS = ['capacitor://localhost', 'https://localhost'] as const;

export const DOMAIN = 'core';
const MAX_PAGE_SIZE = 100;
const PLATFORM_ROLE = 'ROLE_PLATFORM_ADMIN';

export interface ModelResult {
  readonly model?: ProjectModel;
  readonly errors: readonly string[];
}

export interface ModelOptions {
  readonly generatorVersion: string;
  /** Set when this project is one service of a gateway topology (P5, ADR 0028). */
  readonly topology?: nest.TopologyModel | undefined;
}

/** Build the view model from validated IR and config. Never throws on user input; returns errors instead. */
/** The config decides how secrets are delivered, so Kubernetes is switched on there, not only in JDL (ADR 0029). */
export const KUBERNETES_IN_CONFIG = 'the JDL declares a kubernetes deployment: set deployment.kubernetes: true (and security.secrets.provider) in the config to generate the Helm chart';

export function buildModel(ir: SchemaIR, config: ProjectConfig, options: ModelOptions): ModelResult {
  const errors: string[] = [];
  if (config.integrations.search && ir.entities.some(e => e.features.searchable === true) && (config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid')) {
    errors.push(`@Searchable entities support tenancy single and shared for now; tenancy ${config.tenancy.mode} keeps tenant tables outside one search queue`);
  }
  if (config.api.graphql && (config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid')) {
    errors.push(`api.graphql supports tenancy single and shared for now; tenancy ${config.tenancy.mode} is not wired into the GraphQL endpoint yet`);
  }
  if (config.api.grpc && (config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid')) errors.push(`api.grpc supports tenancy single and shared for now; tenancy ${config.tenancy.mode} is not wired into the gRPC listener yet`);
  if (config.offline && config.tenancy.mode !== 'single' && config.tenancy.mode !== 'shared') errors.push(`offline supports tenancy single and shared for now; tenancy ${config.tenancy.mode} keeps the tables of tenants outside one list of changes`);
  if (config.api.graphql) {
    const taken = new Set(['Query', 'Mutation', 'Subscription', 'Reference', 'String', 'Int', 'Float', 'Boolean', 'ID']);
    for (const e of ir.entities) if (taken.has(e.name) || ir.entities.some(o => o.name + 'Page' === e.name)) errors.push(`${e.name}: the name is taken in the GraphQL schema (api.graphql); rename the entity`);
  }
  if (config.backend.provider !== 'native' || !['nodejs', 'golang', 'java'].includes(config.backend.language)) errors.push('there is a generator for the backends nodejs/nestjs/native, golang/gin/native and java/spring-boot/native');
  const frontend = config.mode === 'fullstack' ? config.frontend : undefined;
  if (frontend && frontend.framework !== 'angular' && frontend.framework !== 'react' && frontend.framework !== 'nextjs') errors.push(`frontend.framework ${frontend.framework} is not supported; use angular, react or nextjs, or mode: api`);
  if (frontend && frontend.provider === 'crudforge') errors.push('frontend.provider crudforge is not available yet: CRUDForge 1.0.4 needs numeric ids (issue #51); use provider: native');
  if (config.auth.mode === 'local') errors.push('auth.mode local (server sessions) is planned for P4; use jwt, keycloak or oidc');
  if ((ir.deployments ?? []).some(d => d.type === 'kubernetes') && !config.deployment.kubernetes) errors.push(KUBERNETES_IN_CONFIG);
  /** Multi-tenant (shared or schema): tenant registry, membership, global entities, platform role. */
  const shared = config.tenancy.mode === 'shared' || config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid';
  // Dedicated tenant databases (database, and hybrid's dedicated placement, ADR 0058): no foreign key reaches global data.
  const perDatabase = config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid';
  const scopeOf = (name: string): 'tenant' | 'global' => {
    const t = ir.entities.find(e => e.name === name)?.tenancy ?? 'inherit';
    return shared && (t === 'global' || t === 'system') ? 'global' : 'tenant';
  };

  const names = new Set<string>();
  for (const x of [...ir.entities.map(e => e.name), ...ir.enums.map(e => e.name)]) {
    if (RESERVED_TYPE_NAMES.has(x)) errors.push(`'${x}' is reserved in generated NestJS code; rename it`);
    if (!/^[A-Z]/.test(x)) errors.push(`'${x}' must start with an upper-case letter to be a class name`);
    if (names.has(kebab(x))) errors.push(`'${x}' collides with another entity or enum after normalisation (${kebab(x)})`);
    names.add(kebab(x));
  }
  for (const e of ir.entities) {
    for (const s of ENTITY_CLASS_SUFFIXES) if (ir.entities.some(o => o.name === e.name + s)) errors.push(`entity '${e.name + s}' collides with the generated class of '${e.name}'`);
    if (e.tenancy !== 'inherit' && !shared) errors.push(`${e.name}: @tenancy(${e.tenancy}) needs tenancy.mode shared or schema`);
  }

  // Embedded entities (@Embed, ADR 0052): no collection, table or API of their own. A document holds one as a nested
  // object (OneToOne / ManyToOne `Doc{field} to Embedded`) or a list of them (OneToMany).
  const embeddedNames = new Set(ir.entities.filter(e => e.embedded).map(e => e.name));
  const embeds = new Map<string, Field[]>();
  if (embeddedNames.size) {
    const used = new Set<string>();
    for (const e of ir.entities.filter(x => x.embedded)) {
      const on = Object.entries(e.features).filter(([, v]) => v === true).map(([k]) => k);
      if (on.length) errors.push(`${e.name}: an embedded entity has no records of its own, so it cannot have ${on.join(', ')}`);
      if (e.tenancy !== 'inherit') errors.push(`${e.name}: an embedded entity takes the tenancy of the document that holds it; remove @tenancy`);
      if (config.security.policies?.[e.name]) errors.push(`${e.name}: an embedded entity has no API of its own, so security.policies.${e.name} has no effect; remove it`);
    }
    for (const r of ir.relationships) {
      if (!embeddedNames.has(r.from.entity) && !embeddedNames.has(r.to.entity)) continue;
      const where = `relationship ${r.kind} ${r.from.entity} -> ${r.to.entity}`;
      if (embeddedNames.has(r.from.entity)) { errors.push(`${where}: an embedded entity cannot hold relationships; nest the data in its fields instead`); continue; }
      const holder = ir.entities.find(x => x.name === r.from.entity);
      if (!holder || holder.storage !== 'document') { errors.push(`${where}: only document entities (@Document) can embed ${r.to.entity} for now`); continue; }
      if (r.kind === 'ManyToMany') { errors.push(`${where}: embed with OneToOne or ManyToOne (one nested object) or OneToMany (a list of them)`); continue; }
      if (!r.from.field) { errors.push(`${where}: name the field on the document, as ${r.from.entity}{name} to ${r.to.entity}`); continue; }
      const target = ir.entities.find(x => x.name === r.to.entity)!;
      const object: FieldType = { kind: 'object', fields: target.fields };
      const field: Field = {
        name: r.from.field, type: r.kind === 'OneToMany' ? { kind: 'list', element: object } : object,
        required: r.from.required, unique: false, version: false, constraints: {},
        doc: target.doc ?? (r.kind === 'OneToMany' ? `${r.to.entity} entries embedded in this ${r.from.entity}.` : `The ${r.to.entity} embedded in this ${r.from.entity}.`),
      };
      const list = embeds.get(r.from.entity) ?? [];
      if (list.some(f => f.name === field.name) || holder.fields.some(f => f.name === field.name)) errors.push(`${r.from.entity}.${field.name}: the embedded field clashes with another field of the same name`);
      list.push(field);
      embeds.set(r.from.entity, list);
      used.add(r.to.entity);
    }
    for (const n of embeddedNames) if (!used.has(n)) errors.push(`${n}: embedded entity is not embedded anywhere; add a relationship from a document entity, as Doc{field} to ${n}`);
    ir = { ...ir, entities: ir.entities.filter(e => !e.embedded), relationships: ir.relationships.filter(r => !embeddedNames.has(r.from.entity) && !embeddedNames.has(r.to.entity)) };
  }

  // Document entities (ADR 0044) go to MongoDB; everything below builds the relational ones.
  const documentEntities: nest.DocumentEntityModel[] = [];
  const docNames = new Set(ir.entities.filter(e => e.storage === 'document').map(e => e.name));
  if (docNames.size) {
    if (config.persistence.document !== 'mongodb') errors.push('document entities need `persistence.document: mongodb` in the config');
    if (config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid') errors.push(`document entities support tenancy single and shared for now; tenancy ${config.tenancy.mode} is not wired into MongoDB yet`);
    if (options.topology) errors.push('document entities are not supported in microservice topologies yet');
    if (config.mode === 'fullstack') errors.push('document entities need mode: api for now (the web screens do not render nested documents yet)');
    // A document entity may hold ManyToOne references (`Doc{field} to Target`): stored as `<field>Id`.
    const refs = new Map<string, { field: Field; reference: nest.DocumentReferenceModel }[]>();
    for (const r of ir.relationships) {
      if (!docNames.has(r.from.entity) && !docNames.has(r.to.entity)) continue;
      const where = `relationship ${r.kind} ${r.from.entity} -> ${r.to.entity}`;
      if (!docNames.has(r.from.entity)) { errors.push(`${where}: a relational entity cannot refer to a document entity; put the reference on the document (${r.to.entity}{...} to ${r.from.entity})`); continue; }
      if (r.kind !== 'ManyToOne') { errors.push(`${where}: document entities support ManyToOne references only (the document stores the other record's id)`); continue; }
      // The inverse side (GDL names one by default) is not generated: a document stores the id, the target has no list of documents.
      if (!r.from.field) { errors.push(`${where}: name the reference on the document, as ${r.from.entity}{name} to ${r.to.entity}`); continue; }
      if (r.from.entity === r.to.entity) { errors.push(`${where}: a document entity cannot refer to itself yet`); continue; }
      if (!ir.entities.some(x => x.name === r.to.entity)) continue;
      const field: Field = { name: `${r.from.field}Id`, type: { kind: 'scalar', scalar: 'uuid' }, required: r.from.required, unique: false, version: false, constraints: {}, doc: `Id of the ${r.to.entity} this ${r.from.entity} refers to.` };
      const list = refs.get(r.from.entity) ?? [];
      list.push({ field, reference: { entity: r.to.entity, kebab: kebab(r.to.entity), document: docNames.has(r.to.entity) } });
      refs.set(r.from.entity, list);
    }
    for (const [from, list] of refs) for (const { reference } of list) {
      if (reference.document && refs.get(reference.entity)?.some(x => x.reference.entity === from)) errors.push(`${from} and ${reference.entity} refer to each other; document references cannot form a cycle`);
    }
    for (const e of ir.entities.filter(x => x.storage === 'document')) {
      const own = refs.get(e.name) ?? [];
      for (const { field } of own) if (e.fields.some(f => f.name === field.name)) errors.push(`${e.name}.${field.name}: the field clashes with the reference of the same name; remove the uuid field`);
      const d = buildDocumentEntity({
        entity: { name: e.name, tableName: e.tableName, doc: e.doc, fields: [...e.fields, ...(embeds.get(e.name) ?? []), ...own.map(x => x.field)], publicActions: [...e.publicActions], features: e.features as Record<string, unknown> },
        scope: scopeOf(e.name), shared, platformRole: PLATFORM_ROLE, enums: ir.enums, policyConfig: config.security.policies?.[e.name], domain: DOMAIN, search: config.integrations.search !== undefined,
      }, errors);
      if (d) documentEntities.push({ ...d, fields: d.fields.map(f => { const r = own.find(x => x.field.name === f.name); return r ? { ...f, reference: r.reference } : f; }) });
    }
    ir = { ...ir, entities: ir.entities.filter(e => e.storage !== 'document'), relationships: ir.relationships.filter(r => !docNames.has(r.from.entity) && !docNames.has(r.to.entity)) };
  } else if (config.persistence.document) {
    errors.push('persistence.document is set but no entity is a @Document entity');
  }

  const entityTables = new Map<string, string>();
  const enums = ir.enums.map(en => ({ name: en.name, kebab: kebab(en.name), dbName: snake(en.name), values: en.values.map(v => ({ name: v.name, value: v.value ?? v.name, doc: v.doc })), doc: en.doc }));
  const rels = new Map<string, RelationModel[]>(ir.entities.map(e => [e.name, []]));
  const add = (entity: string, r: RelationModel) => rels.get(entity)?.push(r);
  const tableOf = (name: string) => ir.entities.find(e => e.name === name)?.tableName ?? snake(name);

  for (const r of ir.relationships) {
    const from = r.from;
    const to = r.to;
    const fk = (name: string) => snake(name) + '_id';
    const display = (target: string, field?: string) => {
      const t = ir.entities.find(e => e.name === target);
      return field && t?.fields.some(f => f.name === field && f.type.kind === 'scalar' && !['blob', 'imageBlob', 'json'].includes(f.type.scalar)) ? field : undefined;
    };
    switch (r.kind) {
      case 'ManyToOne': case 'OneToOne': {
        const name = from.field ?? camel(to.entity);
        const owner: RelationModel = {
          name, side: r.kind === 'ManyToOne' ? 'many-to-one' : 'one-to-one-owner', target: to.entity, targetKebab: kebab(to.entity), inverse: to.field,
          required: from.required, displayField: display(to.entity, from.displayField), joinColumn: fk(name), dtoProperty: name + 'Id', writable: true,
        };
        add(from.entity, owner);
        if (to.field) add(to.entity, { name: to.field, side: r.kind === 'ManyToOne' ? 'one-to-many' : 'one-to-one-inverse', target: from.entity, targetKebab: kebab(from.entity), inverse: name, required: false, writable: false });
        break;
      }
      case 'OneToMany': {
        // The "many" side (to) owns the foreign key. TypeORM needs both sides of a one-to-many.
        const name = to.field ?? camel(from.entity);
        add(to.entity, {
          name, side: 'many-to-one', target: from.entity, targetKebab: kebab(from.entity), inverse: from.field, required: to.required,
          displayField: display(from.entity, to.displayField), joinColumn: fk(name), dtoProperty: name + 'Id', writable: true,
        });
        if (from.field) add(from.entity, { name: from.field, side: 'one-to-many', target: to.entity, targetKebab: kebab(to.entity), inverse: name, required: false, writable: false });
        break;
      }
      case 'ManyToMany': {
        const name = from.field ?? camel(plural(to.entity));
        const ownerCol = snake(from.entity) + '_id';
        let targetCol = snake(singular(name)) + '_id';
        if (targetCol === ownerCol) targetCol = 'related_' + targetCol;
        add(from.entity, {
          name, side: 'many-to-many-owner', target: to.entity, targetKebab: kebab(to.entity), inverse: to.field, required: false,
          displayField: display(to.entity, from.displayField), joinTable: { name: `${tableOf(from.entity)}_${snake(name)}`, ownerColumn: ownerCol, targetColumn: targetCol },
          dtoProperty: singular(name) + 'Ids', writable: true,
        });
        if (to.field) add(to.entity, { name: to.field, side: 'many-to-many-inverse', target: from.entity, targetKebab: kebab(from.entity), inverse: name, required: false, writable: false });
        break;
      }
    }
  }

  const entities: EntityModel[] = [];
  for (const e of ir.entities) {
    const fields: nest.FieldModel[] = [];
    const features: nest.EntityFeaturesModel = {
      audited: e.features.audited === true, softDelete: e.features.softDelete === true, draftable: e.features.draftable === true,
      trackViews: e.features.trackViews === true, archiveStatus: e.features.archiveStatus === true, activeStatus: e.features.activeStatus === true,
      searchable: e.features.searchable === true && config.integrations.search !== undefined,
      federated: e.features.federated === true,
    };
    if (features.federated) {
      if (scopeOf(e.name) === 'global') errors.push(`${e.name}: @Federated has no effect on shared reference data (@tenancy(${e.tenancy})); remove it`);
    }
    // @ArchiveStatus / @ActiveStatus add a boolean field unless the schema declares it already (as go-duck does).
    const statusFields: Field[] = [];
    const statusField = (on: boolean, name: string, value: boolean, doc: string) => {
      if (!on) return;
      const own = e.fields.find(f => f.name === name);
      if (own && !(own.type.kind === 'scalar' && own.type.scalar === 'boolean')) errors.push(`${e.name}.${name}: '${name}' is the ${name === 'archived' ? '@ArchiveStatus' : '@ActiveStatus'} flag and must be a boolean`);
      if (!own) statusFields.push({ name, type: { kind: 'scalar', scalar: 'boolean' }, required: true, unique: false, version: false, constraints: {}, default: { kind: 'boolean', value }, doc });
    };
    statusField(features.archiveStatus, 'archived', false, 'Archived records stay readable; filter with archived.equals=false to hide them (@ArchiveStatus).');
    statusField(features.activeStatus, 'isActive', true, 'New records are always active; deactivate them with PATCH or PUT (@ActiveStatus).');
    for (const f of [...e.fields, ...statusFields]) {
      if (RESERVED_FIELD_NAMES.has(f.name)) { errors.push(`${e.name}.${f.name}: '${f.name}' is reserved (every entity gets a UUID id)`); continue; }
      try { fields.push(mapField(f, ir.enums)); } catch (err) { if (err instanceof FieldError) errors.push(`${e.name}.${err.message}`); else throw err; }
    }
    const relations = rels.get(e.name) ?? [];
    if (shared && scopeOf(e.name) === 'global') {
      for (const r of relations) {
        const holdsReference = r.side === 'many-to-one' || r.side === 'one-to-one-owner' || r.side === 'many-to-many-owner';
        if (holdsReference && scopeOf(r.target) === 'tenant') errors.push(`${e.name}.${r.name}: a global entity cannot reference tenant-owned ${r.target} (tenant data would leak into shared rows)`);
      }
    }
    if (perDatabase && scopeOf(e.name) === 'tenant') {
      // Tenant data and global data are in different databases: no foreign key can join them.
      for (const r of relations.filter(x => scopeOf(x.target) === 'global')) errors.push(`${e.name}.${r.name}: with tenancy.mode ${config.tenancy.mode}, tenant-owned ${e.name} cannot be related to global ${r.target} (they live in different databases); make ${r.target} tenant-owned or drop the relationship`);
    }
    if (shared && e.fields.some(f => f.name === 'tenantId')) errors.push(`${e.name}.tenantId: 'tenantId' is reserved in multi-tenant projects (the tenant column is managed by the database)`);
    const taken = new Map<string, string>();
    const claim = (n: string | undefined, what: string) => {
      if (!n) return;
      if (taken.has(n)) errors.push(`${e.name}: '${n}' is used by both ${taken.get(n)} and ${what}`);
      taken.set(n, what);
    };
    for (const f of fields) { claim(f.name, `field ${f.name}`); if (f.kind === 'imageBlob') claim(f.name + 'ContentType', `image ${f.name}`); }
    for (const r of relations) { claim(r.name, `relationship ${r.name}`); claim(r.dtoProperty, `reference ${r.dtoProperty}`); }
    // Entity features (ADR 0025) add properties and columns of their own.
    const featureColumns: [string, string, string][] = [
      ...(features.audited ? AUDIT_COLUMNS.map(c => [c.property, c.column, '@Audited'] as [string, string, string]) : []),
      ...(features.softDelete ? [['deletedAt', DELETED_COLUMN, '@SoftDelete'] as [string, string, string]] : []),
      ...(features.draftable ? Object.entries(DRAFT_COLUMNS).map(([p, c]) => [p, c, '@Draftable'] as [string, string, string]) : []),
    ];
    for (const [property, , what] of featureColumns) claim(property, what);
    const columns = new Map<string, string>(featureColumns.map(([, c]) => [c, c]));
    for (const c of [...fields.map(f => f.column), ...fields.filter(f => f.kind === 'imageBlob').map(f => f.column + '_content_type'), ...relations.flatMap(r => (r.joinColumn ? [r.joinColumn] : []))]) {
      if (columns.has(c) || c === 'id') errors.push(`${e.name}: column '${c}' is generated twice`);
      columns.set(c, c);
    }
    const readOnly = e.features.readOnly === true;
    const actions: CrudAction[] = readOnly ? ['read'] : ['read', 'create', 'update', 'delete'];
    const publicActions = [...e.publicActions].filter(a => actions.includes(a)).sort((a, b) => actions.indexOf(a) - actions.indexOf(b));
    const access = entityPolicy(
      { name: e.name, scope: scopeOf(e.name), actions, publicActions, fields, relations },
      config.security.policies?.[e.name], { shared, platformRole: PLATFORM_ROLE }, errors,
    );
    if (access.policy.rows === 'owner' && features.federated) errors.push(`${e.name}: @Federated cannot be combined with rows: owner (a cross-tenant read would ignore who owns each row)`);
    if (access.policy.rows === 'owner') {
      claim('ownerSubject', 'the row owner (rows: owner)');
      if (columns.has('owner_subject')) errors.push(`${e.name}: column 'owner_subject' is reserved for the row owner (rows: owner)`);
    }
    const versionField = fields.find(f => f.version)?.name;
    const table = e.tableName ?? snake(e.name);
    if (RESERVED_TABLE_NAMES.has(table)) errors.push(`${e.name}: table '${table}' is reserved for generated platform tables; rename the entity or set a table name`);
    if (entityTables.has(table)) errors.push(`${e.name}: table '${table}' is also used by ${entityTables.get(table)}`);
    entityTables.set(table, e.name);
    const receiptTable = features.trackViews ? `${table}_read_receipt` : undefined;
    if (receiptTable) {
      if (RESERVED_TABLE_NAMES.has(receiptTable) || entityTables.has(receiptTable)) errors.push(`${e.name}: read-receipt table '${receiptTable}' (@TrackViews) is also used by ${entityTables.get(receiptTable) ?? 'the platform'}`);
      entityTables.set(receiptTable, `${e.name} read receipts`);
    }
    if (features.draftable && readOnly) errors.push(`${e.name}: @Draftable needs an entity that can be written (it is read-only)`);
    if (features.softDelete && readOnly) errors.push(`${e.name}: @SoftDelete needs an entity that can be deleted (it is read-only)`);
    if (features.trackViews && readOnly) errors.push(`${e.name}: @TrackViews needs an entity that can be updated to assign receivers (it is read-only)`);
    entities.push({
      name: e.name,
      scope: scopeOf(e.name),
      kebab: kebab(e.name),
      camel: camel(e.name),
      resource: plural(kebab(e.name)),
      table,
      doc: e.doc,
      readOnly,
      publicActions,
      actions,
      // Object storage (ADR 0050): binary fields leave `fields` (DTOs, filters, contracts, tests) and become files.
      fields: config.integrations.storage ? access.fields.filter(f => f.kind !== 'blob' && f.kind !== 'imageBlob') : [...access.fields],
      ...(config.integrations.storage ? { files: access.fields.filter(f => f.kind === 'blob' || f.kind === 'imageBlob').map(f => ({
        name: f.name, kebab: kebab(f.name), column: f.column, image: f.kind === 'imageBlob', maxBytes: f.maxBytes ?? 10_485_760, doc: f.doc, access: f.access, personal: f.personal,
      })) } : {}),
      policy: access.policy,
      relations: relations.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      versionField,
      pagination: e.features.pagination ?? 'pagination',
      features,
      receiptTable,
      dir: `apps/api/src/modules/${DOMAIN}/entities/${kebab(e.name)}`,
    });
  }

  // Contract tests need a valid example for every required value, including required references (no cycles).
  const blocked = new Map<string, string>();
  const visiting = new Set<string>();
  const blocker = (name: string): string | undefined => {
    if (blocked.has(name)) return blocked.get(name) || undefined;
    if (visiting.has(name)) return 'required references form a cycle';
    visiting.add(name);
    const e = entities.find(x => x.name === name)!;
    let reason = e.fields.find(f => !f.version && (f.required || f.unique) && f.examples.length === 0) ? `no value satisfies the constraints of ${e.fields.find(f => !f.version && (f.required || f.unique) && f.examples.length === 0)!.name}` : undefined;
    for (const r of e.relations) {
      if (reason) break;
      if ((r.side === 'many-to-one' || r.side === 'one-to-one-owner') && r.required) {
        const inner = blocker(r.target);
        if (inner) reason = `required reference ${r.name}: ${inner}`;
      }
    }
    visiting.delete(name);
    blocked.set(name, reason ?? '');
    return reason;
  };
  const finalEntities = entities.map(e => ({ ...e, exampleBlocker: blocker(e.name) }));
  const offlineNames = config.offline ? offlineEntities(config.offline.entities, finalEntities, documentEntities.map(d => d.name), errors) : [];
  checkPolicyReferences(finalEntities, config.security.policies, errors, documentEntities.map(d => d.name));

  const largest = Math.max(0, ...finalEntities.flatMap(e => e.fields.map(f => (f.kind === 'blob' || f.kind === 'imageBlob' ? Math.ceil((f.maxBytes ?? 1_048_576) / 3) * 4 : f.kind === 'json' ? (f.maxBytes ?? 65_536) : 0))), ...finalEntities.flatMap(e => (e.files ?? []).map(f => f.maxBytes)));
  const sec = config.security;
  const dr = config.disasterRecovery;
  const targets = recoveryTargets(config);
  const rpoMinutes = durationMinutes(targets.rpo);
  const rtoMinutes = durationMinutes(targets.rto);
  if (perDatabase) {
    // Enum types exist per database: one used by both sides would need two copies kept in step.
    for (const en of enums) {
      const scopes = new Set(entities.filter(e => e.fields.some(f => f.enumName === en.name)).map(e => e.scope));
      if (scopes.size > 1) errors.push(`enum ${en.name}: with tenancy.mode ${config.tenancy.mode} it cannot be used by both tenant-owned and global entities (they live in different databases); give each side its own enum`);
    }
  }
  if (errors.length) return { errors };
  const model: ProjectModel = {
    name: config.project.name,
    title: config.project.name.split('-').map(w => w[0]!.toUpperCase() + w.slice(1)).join(' '),
    description: config.project.description ?? '',
    generator: { name: 'stackfoundry', version: options.generatorVersion, layoutVersion: PROJECT_LAYOUT_VERSION, entityLayoutVersion: LAYOUT_VERSION },
    domain: DOMAIN,
    ...(config.backend.language === 'golang' || config.backend.language === 'java' ? { language: config.backend.language } : {}),
    auth: { mode: config.auth.mode as nest.AuthMode },
    tenancy: { mode: config.tenancy.mode === 'schema' || config.tenancy.mode === 'database' || config.tenancy.mode === 'hybrid' ? config.tenancy.mode : shared ? 'shared' : 'single', header: 'X-Tenant-ID', platformRole: PLATFORM_ROLE },
    security: {
      level: sec.level,
      encryptionAtRest: sec.encryptionAtRest,
      auditLog: sec.auditLog,
      rateLimiting: sec.rateLimiting,
      ...(sec.accessRules ? { accessRules: true } : {}),
      secretsProvider: sec.secrets.provider,
      // Ionic apps run in a Capacitor webview: capacitor://localhost on iOS, https://localhost on Android (ADR 0056).
      corsOrigins: [...new Set([...sec.cors.origins, ...(config.mobile ? MOBILE_ORIGINS : [])])],
      rateLimitPerMinute: sec.level === 'high' ? 300 : 600,
      maxPageSize: MAX_PAGE_SIZE,
    },
    dr: {
      tier: targets.tier,
      rpo: targets.rpo,
      rto: targets.rto,
      rpoMinutes,
      rtoMinutes,
      retentionDays: dr.backups.retentionDays,
      pointInTimeRecovery: dr.backups.pointInTimeRecovery,
      offsite: dr.backups.offsite,
      immutable: dr.backups.immutable,
      restoreDrill: dr.restoreDrill,
      standby: dr.standby,
      backupIntervalMinutes: backupInterval(rpoMinutes, dr.backups.pointInTimeRecovery),
      backupCron: backupCron(rpoMinutes, dr.backups.pointInTimeRecovery),
      drillCron: ({ weekly: '0 5 * * 1', monthly: '0 5 1 * *', quarterly: '0 5 1 1,4,7,10 *' } as const)[dr.restoreDrill],
    },
    enums,
    entities: finalEntities,
    bodyLimitBytes: Math.max(1_048_576, largest + 65_536),
    docker: config.deployment.docker,
    kubernetes: config.deployment.kubernetes,
    ...(frontend ? { frontend: { framework: frontend.framework as 'angular' | 'react' | 'nextjs', provider: 'native' as const, basePath: '/' as const } } : {}),
    identity: frontend !== undefined && config.auth.mode === 'jwt',
    cache: config.integrations.cache ? { provider: config.integrations.cache } : undefined,
    storage: config.integrations.storage && finalEntities.some(e => e.files?.length) ? { provider: config.integrations.storage } : undefined,
    ...(config.api.graphql ? { graphql: true } : {}),
    ...(config.api.grpc ? { grpc: true } : {}),
    ...(config.offline ? { offline: { entities: offlineNames } } : {}),
    ...(config.ai ? { ask: { provider: config.ai.provider } } : {}),
    ...(config.api.messagepack ? { messagePack: true } : {}),
    ...(config.deployment.serverless ? { serverless: config.deployment.serverless } : {}),
    ...(config.mobile ? { mobile: config.mobile.framework } : {}),
    ...(config.integrations.apiManager ? { apiManager: config.integrations.apiManager } : {}),
    search: config.integrations.search && (ir.entities.some(e => e.features.searchable === true) || documentEntities.some(d => d.searchable)) ? { provider: config.integrations.search } : undefined,
    messaging: config.integrations.messaging === 'nats' || config.integrations.messaging === 'mqtt' ? { provider: config.integrations.messaging } : undefined,
    observability: { metrics: config.observability.metrics, tracing: config.observability.tracing, ...(config.observability.metering ? { metering: true } : {}) },
    ...(config.jobs ? { jobs: true } : {}),
    ...(options.topology ? { topology: options.topology } : {}),
    ...(documentEntities.length ? { documents: { provider: 'mongodb' as const, entities: documentEntities } } : {}),
  };
  // Features bring tables of their own (jobs, broadcasts, messaging, ...), which an entity must not claim.
  const platformTables = new Set(nest.baseSchemaOf(model).tables.filter(t => t.kind === 'platform').map(t => t.name));
  const clashes = finalEntities.filter(e => platformTables.has(nest.pgName(e.table))).map(e => `${e.name}: table '${e.table}' is reserved for generated platform tables; rename the entity or set a table name`);
  // Outside shared tenancy there are no federated reads (ADR 0053), so a @Federated entity must at least be able to be broadcast.
  const idle = config.tenancy.mode === 'shared' ? [] : finalEntities.filter(e => e.features.federated).flatMap(e => {
    const why = nest.broadcastBlocker(e, model);
    return why === undefined ? [] : [`${e.name}: @Federated has no effect with tenancy ${config.tenancy.mode}: it cannot be broadcast because ${why} (ADR 0073), and reads across tenants (ADR 0053) need tenancy shared`];
  });
  if (clashes.length || idle.length) return { errors: [...clashes, ...idle] };
  if (model.grpc) {
    // Stable gRPC field numbers come from field names (ADR 0037); two names that hash alike must be renamed.
    const grpcErrors = nest.grpcContract(model).errors;
    if (grpcErrors.length) return { errors: grpcErrors };
  }
  return { model, errors: [] };
}

/**
 * Logical backup schedule. With point-in-time recovery the archived WAL meets the RPO, so logical backups run at
 * most hourly; without it the schedule itself must meet the RPO.
 */
export function backupInterval(rpoMinutes: number, pitr: boolean): number {
  const every = pitr ? Math.max(60, rpoMinutes) : Math.max(5, rpoMinutes);
  return every < 60 ? every : every < 1440 ? Math.max(1, Math.floor(every / 60)) * 60 : 1440;
}

export function backupCron(rpoMinutes: number, pitr: boolean): string {
  const every = backupInterval(rpoMinutes, pitr);
  if (every < 60) return `*/${Math.max(5, every)} * * * *`;
  if (every < 1440) return `0 */${Math.max(1, Math.floor(every / 60))} * * *`;
  return '0 2 * * *';
}
