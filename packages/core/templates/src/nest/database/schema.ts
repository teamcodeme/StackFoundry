/**
 * The relational schema a project needs, as data (P3). The initial migration and every later migration are both
 * rendered from it: the initial one is the diff from an empty schema, a later one the diff between the schema
 * snapshot of the previous generation (.stackfoundry/snapshots/schema.json) and this one. One pipeline, no copies.
 *
 * Objects carry a stable `key` (model names, not SQL names) and a `name` (the SQL identifier). Constraint and index
 * definitions refer to columns by key, so a renamed table or column is matched with its old self and becomes a
 * RENAME, not a drop and an add.
 */
import { hasBroadcast } from '../broadcast/model.js';
import { syncRoutines } from '../offline/database.js';
import { createHash } from 'node:crypto';
import { AUDIT_COLUMNS, DELETED_COLUMN, DRAFT_COLUMNS, OWNER_COLUMN, OWNER_PROPERTY, type EntityModel, type FieldModel, type ProjectModel } from '../model.js';

/** PostgreSQL identifiers are limited to 63 bytes: long names keep a readable prefix plus a stable hash. */
export function pgName(name: string): string {
  if (name.length <= 63) return name;
  return name.slice(0, 54) + '_' + createHash('sha256').update(name).digest('hex').slice(0, 8);
}

export const SCHEMA_SNAPSHOT_VERSION = 1;

export interface DbColumn {
  readonly key: string;
  readonly name: string;
  /** SQL type; enum columns use `enum:<enum key>` and render with the enum's current name. */
  readonly type: string;
  readonly notNull: boolean;
  readonly default?: string | undefined;
}

export interface DbConstraint {
  readonly kind: 'pk' | 'unique' | 'check' | 'fk';
  readonly name: string;
  /** Column keys of this table. */
  readonly columns: readonly string[];
  /** Tells apart several checks on the same column (min, max, min_length…). */
  readonly suffix?: string | undefined;
  /** CHECK expression with {0}, {1}… standing for `columns`. */
  readonly check?: string | undefined;
  readonly ref?: { readonly table: string; readonly columns: readonly string[] } | undefined;
  /** ON DELETE action, may use {0}… for `columns` (`SET NULL ({1})`). */
  readonly onDelete?: string | undefined;
  /** Part of CREATE TABLE (the referenced table always exists first); otherwise added after every table exists. */
  readonly inline: boolean;
}

export interface DbIndex {
  readonly name: string;
  readonly columns: readonly string[];
  /** A unique index (used instead of a UNIQUE constraint when uniqueness has a condition). */
  readonly unique?: boolean | undefined;
  /** Partial index predicate in SQL (fixed column names only, e.g. `"deleted_at" IS NULL`). */
  readonly where?: string | undefined;
}

export interface DbTable {
  readonly key: string;
  readonly name: string;
  readonly kind: 'platform' | 'entity' | 'join';
  readonly columns: readonly DbColumn[];
  readonly constraints: readonly DbConstraint[];
  readonly indexes: readonly DbIndex[];
  /** Shared tenancy: row-level security policy name (ENABLE + FORCE + policy on tenant_id). */
  readonly rlsPolicy?: string | undefined;
  /**
   * @Federated (ADR 0053): a second, SELECT-only policy that opens the table inside a federated read transaction
   * (app.federated = 'on', set only by UnitOfWork.runFederated for the platform role), limited to app.federated_tenants.
   */
  readonly federatedPolicy?: string | undefined;
  /** Schema/database tenancy: `tenant` tables exist once per tenant schema or database, the others once in `public`. */
  readonly placement?: 'tenant' | undefined;
}

export interface DbEnum {
  readonly key: string;
  readonly name: string;
  readonly values: readonly string[];
}

/** Functions and triggers. `pre` objects are created before tables, `post` after. */
export interface DbRoutine {
  readonly key: string;
  /** hybrid (ADR 0058): also created in every dedicated tenant database. */
  readonly placement?: 'tenant';
  readonly phase: 'pre' | 'post';
  readonly create: string;
  readonly drop: string;
}

export interface DbSchema {
  readonly schemaVersion: typeof SCHEMA_SNAPSHOT_VERSION;
  readonly tenancy: 'single' | 'shared' | 'schema' | 'database' | 'hybrid';
  readonly routines: readonly DbRoutine[];
  readonly enums: readonly DbEnum[];
  readonly tables: readonly DbTable[];
}

export const EMPTY_SCHEMA: DbSchema = { schemaVersion: SCHEMA_SNAPSHOT_VERSION, tenancy: 'single', routines: [], enums: [], tables: [] };

export const constraintKey = (c: Pick<DbConstraint, 'kind' | 'columns' | 'suffix'>): string => `${c.kind}:${c.columns.join(',')}${c.suffix ? `:${c.suffix}` : ''}`;
export const indexKey = (i: Pick<DbIndex, 'columns' | 'unique' | 'where'>): string => `ix:${i.columns.join(',')}${i.unique ? ':unique' : ''}${i.where ? `:${i.where}` : ''}`;

const col = (key: string, name: string, type: string, notNull: boolean, def?: string): DbColumn => ({ key, name: pgName(name), type, notNull, ...(def !== undefined ? { default: def } : {}) });

function fieldColumns(f: FieldModel): DbColumn[] {
  const type = f.kind === 'enum' ? `enum:${f.enumName}` : f.version ? 'integer' : f.dbType;
  const out = [col(f.name, f.column, type, f.required || f.version, f.sqlDefault)];
  if (f.kind === 'imageBlob') out.push(col(`${f.name}#contentType`, f.column + '_content_type', 'varchar(100)', false));
  return out;
}

function fieldChecks(e: EntityModel): DbConstraint[] {
  const out: DbConstraint[] = [];
  const check = (f: FieldModel, suffix: string, expr: string) =>
    out.push({ kind: 'check', name: pgName(`ck_${e.table}_${f.column}_${suffix}`), columns: [f.name], suffix, check: expr, inline: true });
  for (const f of e.fields) {
    const num = ['integer', 'long', 'float', 'double', 'decimal'].includes(f.kind);
    if (num && f.min !== undefined) check(f, 'min', `{0} >= ${f.min}`);
    if (num && f.max !== undefined) check(f, 'max', `{0} <= ${f.max}`);
    if ((f.kind === 'string' || f.kind === 'text') && f.minLength !== undefined && f.minLength > 0) check(f, 'min_length', `char_length({0}) >= ${f.minLength}`);
    if (f.kind === 'text' && f.maxLength !== undefined) check(f, 'max_length', `char_length({0}) <= ${f.maxLength}`);
    if ((f.kind === 'blob' || f.kind === 'imageBlob') && f.maxBytes !== undefined) check(f, 'max_bytes', `octet_length({0}) <= ${f.maxBytes}`);
  }
  return out;
}

const TENANT_TABLE = '@tenant';

/**
 * The schema the model needs, without the tenant provisioning routine of schema tenancy (schemaOf in schema-diff.ts
 * adds it, since it is rendered from the tenant tables' DDL). Pure and deterministic.
 */
export function baseSchemaOf(m: ProjectModel): DbSchema {
  // Hybrid (ADR 0058): shared-mode tables and RLS everywhere, plus the dedicated-database registry columns.
  const hybrid = m.tenancy.mode === 'hybrid';
  const shared = m.tenancy.mode === 'shared' || hybrid;
  const multi = m.tenancy.mode !== 'single';
  const perSchema = m.tenancy.mode === 'schema';
  const perDatabase = m.tenancy.mode === 'database' || hybrid;
  const tenantOwned = (e: EntityModel) => shared && e.scope === 'tenant';
  // @Federated entities, and the tenant tables their responses join (owner-side references), are readable in a
  // federated read transaction; nothing else is. Only shared tenancy has that transaction, so only there is the policy made.
  const federatedReadable = new Set<string>();
  for (const e of m.entities) if (m.tenancy.mode === 'shared' && e.features.federated) {
    federatedReadable.add(e.name);
    for (const r of e.relations) if (r.writable) federatedReadable.add(r.target);
  }
  const fed = (e: EntityModel, table: string): { federatedPolicy?: string } => (tenantOwned(e) && federatedReadable.has(e.name) ? { federatedPolicy: pgName(`federated_read_${table}`) } : {});
  const placed = (e: EntityModel): { placement?: 'tenant' } => ((perSchema || perDatabase) && e.scope === 'tenant' ? { placement: 'tenant' } : {});
  const routines: DbRoutine[] = [];
  const tables: DbTable[] = [];
  const tenantCol = () => col('tenant_id', 'tenant_id', 'uuid', true, '"current_tenant_id"()');
  const tenantFk = (table: string): DbConstraint => ({ kind: 'fk', name: pgName(`fk_${table}_tenant_id`), columns: ['tenant_id'], ref: { table: TENANT_TABLE, columns: ['id'] }, onDelete: 'RESTRICT', inline: true });
  if (shared) {
    // The tenant of the current transaction (SET LOCAL by the unit of work). NULL when unset: policies then match no
    // row and the NOT NULL tenant columns reject inserts, so a missing tenant context fails closed.
    routines.push({ key: 'current_tenant_id', phase: 'pre', ...(hybrid ? { placement: 'tenant' as const } : {}), drop: 'DROP FUNCTION IF EXISTS "current_tenant_id"()', create: `CREATE OR REPLACE FUNCTION "current_tenant_id"() RETURNS uuid LANGUAGE sql STABLE AS $fn$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$fn$` });
  }
  if (multi) {
    // Tenant registry and membership (platform tables, no RLS: the tenant guard reads them before a tenant is set).
    // Schema tenancy: the tenant's schema name is derived from its opaque id by the database, never chosen by a caller.
    tables.push({
      key: TENANT_TABLE, name: 'tenant', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'), col('slug', 'slug', 'varchar(63)', true), col('name', 'name', 'varchar(200)', true), col('status', 'status', 'varchar(16)', true, "'active'"), col('created_at', 'created_at', 'timestamptz', true, 'now()'),
        // Quotas (P4): most records per tenant-owned resource, set through the platform API; {} = no limits.
        col('quotas', 'quotas', 'jsonb', true, "'{}'::jsonb"),
        ...(perSchema ? [col('schema_name', 'schema_name', "varchar(63) GENERATED ALWAYS AS ('t_' || replace(id::text, '-', '')) STORED", false)] : []),
        // Database tenancy: the tenant's database, and the migration its database is at (the tenant migrator sets it).
        ...(perDatabase ? [col('database_name', 'database_name', "varchar(63) GENERATED ALWAYS AS ('t_' || replace(id::text, '-', '')) STORED", false), col('schema_version', 'schema_version', 'integer', true, '0')] : []),
        // Hybrid: where the tenant's rows live; only the move tool changes it (ADR 0058).
        ...(hybrid ? [col('placement', 'placement', 'varchar(16)', true, "'shared'")] : []),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_tenant', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_tenant_slug', columns: ['slug'], inline: true },
        { kind: 'check', name: 'ck_tenant_slug', columns: ['slug'], suffix: 'format', check: "{0} ~ '^[a-z0-9][a-z0-9-]{1,62}$'", inline: true },
        { kind: 'check', name: 'ck_tenant_status', columns: ['status'], suffix: 'values', check: perDatabase && !hybrid ? "{0} IN ('provisioning', 'active', 'suspended', 'failed')" : "{0} IN ('active', 'suspended')", inline: true },
        ...(hybrid ? [{ kind: 'check' as const, name: 'ck_tenant_placement', columns: ['placement'], suffix: 'values', check: "{0} IN ('shared', 'dedicated', 'moving')", inline: true }] : []),
      ],
      indexes: [],
    });
    tables.push({
      key: '@tenant_member', name: 'tenant_member', kind: 'platform',
      columns: [col('tenant_id', 'tenant_id', 'uuid', true), col('subject', 'subject', 'varchar(255)', true), col('roles', 'roles', 'text[]', true, "'{}'"), col('created_at', 'created_at', 'timestamptz', true, 'now()')],
      constraints: [
        { kind: 'pk', name: 'pk_tenant_member', columns: ['tenant_id', 'subject'], inline: true },
        { kind: 'fk', name: 'fk_tenant_member_tenant_id', columns: ['tenant_id'], ref: { table: TENANT_TABLE, columns: ['id'] }, onDelete: 'CASCADE', inline: true },
      ],
      indexes: [{ name: 'ix_tenant_member_subject', columns: ['subject'] }],
    });
  }
  if (m.identity) {
    // Built-in identity (jwt in full-stack mode): users with scrypt hashes and rotating refresh-token sessions.
    // Platform tables without row-level security; tenant access still comes from tenant_member (subject = user id).
    tables.push({
      key: '@app_user', name: 'app_user', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'), col('username', 'username', 'varchar(64)', true), col('password_hash', 'password_hash', 'varchar(255)', true),
        col('roles', 'roles', 'text[]', true, "'{}'"), col('status', 'status', 'varchar(16)', true, "'active'"), col('failed_logins', 'failed_logins', 'integer', true, '0'),
        col('locked_until', 'locked_until', 'timestamptz', false), col('last_login_at', 'last_login_at', 'timestamptz', false),
        col('password_changed_at', 'password_changed_at', 'timestamptz', true, 'now()'), col('created_at', 'created_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_app_user', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_app_user_username', columns: ['username'], inline: true },
        { kind: 'check', name: 'ck_app_user_username', columns: ['username'], suffix: 'format', check: "{0} ~ '^[a-z0-9][a-z0-9._@-]{2,63}$'", inline: true },
        { kind: 'check', name: 'ck_app_user_status', columns: ['status'], suffix: 'values', check: "{0} IN ('active', 'disabled')", inline: true },
        { kind: 'check', name: 'ck_app_user_password_hash', columns: ['password_hash'], suffix: 'format', check: "{0} LIKE 'scrypt$%'", inline: true },
      ],
      indexes: [],
    });
    tables.push({
      key: '@app_session', name: 'app_session', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true), col('user_id', 'user_id', 'uuid', true), col('family_id', 'family_id', 'uuid', true),
        col('token_hash', 'token_hash', 'char(64)', true), col('expires_at', 'expires_at', 'timestamptz', true),
        col('revoked_at', 'revoked_at', 'timestamptz', false), col('created_at', 'created_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_app_session', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_app_session_token_hash', columns: ['token_hash'], inline: true },
        { kind: 'fk', name: 'fk_app_session_user_id', columns: ['user_id'], ref: { table: '@app_user', columns: ['id'] }, onDelete: 'CASCADE', inline: true },
      ],
      indexes: [{ name: 'ix_app_session_family_id', columns: ['family_id'] }, { name: 'ix_app_session_user_id', columns: ['user_id'] }],
    });
  }
  // Append-only audit log (security.auditLog): rows can be inserted and read, never changed or removed.
  routines.push({ key: 'audit_log_append_only', phase: 'pre', drop: 'DROP FUNCTION IF EXISTS "audit_log_append_only"()', create: `CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END
$fn$` });
  routines.push({ key: 'audit_log_no_change', phase: 'post', drop: 'DROP TRIGGER IF EXISTS "audit_log_no_change" ON "audit_log"', create: 'CREATE TRIGGER "audit_log_no_change" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"()' });
  routines.push({ key: 'audit_log_no_truncate', phase: 'post', drop: 'DROP TRIGGER IF EXISTS "audit_log_no_truncate" ON "audit_log"', create: 'CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_append_only"()' });

  const enums: DbEnum[] = m.enums.map(en => ({ key: en.name, name: pgName(en.dbName), values: en.values.map(v => v.name) }));
  const joins: DbTable[] = [];
  for (const e of m.entities) {
    const owned = tenantOwned(e);
    const columns: DbColumn[] = [col('id', 'id', 'uuid', true, 'gen_random_uuid()'), ...(owned ? [tenantCol()] : []), ...e.fields.flatMap(fieldColumns), ...(e.files ?? []).map(f => col(f.name, f.column, 'jsonb', false))];
    const scoped = (key: string) => (owned ? ['tenant_id', key] : [key]);
    const constraints: DbConstraint[] = [{ kind: 'pk', name: pgName(`pk_${e.table}`), columns: ['id'], inline: true }];
    // In shared tenancy uniqueness is per tenant, and (tenant_id, id) is the target of tenant-scoped foreign keys.
    // Hybrid: no foreign key to the registry, which only the pool has; RLS and NOT NULL still bind every row to a tenant.
    if (owned) constraints.push({ kind: 'unique', name: pgName(`uq_${e.table}_tenant_id_id`), columns: ['tenant_id', 'id'], inline: true }, ...(hybrid ? [] : [tenantFk(e.table)]));
    const indexes: DbIndex[] = [];
    // Soft-deleted rows and drafts (ADR 0025) do not hold unique values: uniqueness is a partial unique index over the
    // live, published rows, so a draft can copy its original and a deleted value can be used again.
    const live = [...(e.features.softDelete ? [`"${DELETED_COLUMN}" IS NULL`] : []), ...(e.features.draftable ? [`NOT "${DRAFT_COLUMNS.isDraft}"`] : [])].join(' AND ');
    const unique = (column: string, key: string) => live
      ? indexes.push({ name: pgName(`uq_${e.table}_${column}`), columns: scoped(key), unique: true, where: live })
      : constraints.push({ kind: 'unique', name: pgName(`uq_${e.table}_${column}`), columns: scoped(key), inline: true });
    for (const f of e.fields.filter(x => x.unique)) unique(f.column, f.name);
    if (e.features.audited) {
      // Stamped by the service from the caller's subject; the dates default to now() for rows inserted elsewhere.
      for (const c of AUDIT_COLUMNS) columns.push(c.property.endsWith('By') ? col(c.property, c.column, 'varchar(255)', false) : col(c.property, c.column, 'timestamptz', true, 'now()'));
    }
    if (e.features.softDelete) {
      columns.push(col('deletedAt', DELETED_COLUMN, 'timestamptz', false));
      indexes.push({ name: pgName(`ix_${e.table}_${DELETED_COLUMN}`), columns: ['deletedAt'] });
    }
    if (e.features.draftable) {
      columns.push(col('isDraft', DRAFT_COLUMNS.isDraft, 'boolean', true, 'false'), col('draftOfId', DRAFT_COLUMNS.draftOfId, 'uuid', false));
      // A draft belongs to its original (same tenant): removing the original removes its drafts.
      constraints.push(owned
        ? { kind: 'fk', name: pgName(`fk_${e.table}_${DRAFT_COLUMNS.draftOfId}`), columns: ['tenant_id', 'draftOfId'], ref: { table: e.name, columns: ['tenant_id', 'id'] }, onDelete: 'CASCADE', inline: false }
        : { kind: 'fk', name: pgName(`fk_${e.table}_${DRAFT_COLUMNS.draftOfId}`), columns: ['draftOfId'], ref: { table: e.name, columns: ['id'] }, onDelete: 'CASCADE', inline: false });
      constraints.push({ kind: 'check', name: pgName(`ck_${e.table}_${DRAFT_COLUMNS.draftOfId}`), columns: ['draftOfId', 'isDraft', 'id'], suffix: 'draft', check: '{0} IS NULL OR ({1} AND {0} <> {2})', inline: true });
      indexes.push({ name: pgName(`ix_${e.table}_${DRAFT_COLUMNS.draftOfId}`), columns: ['draftOfId'] });
    }
    // rows: owner (ADR 0021): the creator's subject; every query of a caller without a bypass role filters on it.
    if (e.policy.rows === 'owner') {
      columns.push(col(OWNER_PROPERTY, OWNER_COLUMN, 'varchar(255)', false));
      indexes.push({ name: pgName(`ix_${e.table}_${OWNER_COLUMN}`), columns: [OWNER_PROPERTY] });
    }
    for (const r of e.relations) {
      if (!r.joinColumn) continue;
      columns.push(col(r.name, r.joinColumn, 'uuid', r.required));
      if (r.side === 'one-to-one-owner') unique(r.joinColumn, r.name);
    }
    constraints.push(...fieldChecks(e));
    for (const r of e.relations) {
      const target = m.entities.find(x => x.name === r.target)!;
      // A tenant-owned row may only reference rows of its own tenant: the foreign key includes tenant_id.
      const sameTenant = owned && tenantOwned(target);
      if (r.joinColumn) {
        const onDelete = r.required ? 'RESTRICT' : sameTenant ? 'SET NULL ({1})' : 'SET NULL';
        constraints.push(sameTenant
          ? { kind: 'fk', name: pgName(`fk_${e.table}_${r.joinColumn}`), columns: ['tenant_id', r.name], ref: { table: target.name, columns: ['tenant_id', 'id'] }, onDelete, inline: false }
          : { kind: 'fk', name: pgName(`fk_${e.table}_${r.joinColumn}`), columns: [r.name], ref: { table: target.name, columns: ['id'] }, onDelete, inline: false });
        if (r.side === 'many-to-one') indexes.push({ name: pgName(`ix_${e.table}_${r.joinColumn}`), columns: [r.name] });
      }
      if (r.joinTable) {
        const jt = r.joinTable;
        const owner = `${r.name}#owner`; const other = `${r.name}#target`;
        joins.push({
          key: `${e.name}.${r.name}`, name: pgName(jt.name), kind: 'join',
          columns: [...(owned ? [tenantCol()] : []), col(owner, jt.ownerColumn, 'uuid', true), col(other, jt.targetColumn, 'uuid', true)],
          constraints: [
            { kind: 'pk', name: pgName(`pk_${jt.name}`), columns: [owner, other], inline: true },
            owned
              ? { kind: 'fk', name: pgName(`fk_${jt.name}_${jt.ownerColumn}`), columns: ['tenant_id', owner], ref: { table: e.name, columns: ['tenant_id', 'id'] }, onDelete: 'CASCADE', inline: true }
              : { kind: 'fk', name: pgName(`fk_${jt.name}_${jt.ownerColumn}`), columns: [owner], ref: { table: e.name, columns: ['id'] }, onDelete: 'CASCADE', inline: true },
            sameTenant
              ? { kind: 'fk', name: pgName(`fk_${jt.name}_${jt.targetColumn}`), columns: ['tenant_id', other], ref: { table: target.name, columns: ['tenant_id', 'id'] }, onDelete: 'CASCADE', inline: true }
              : { kind: 'fk', name: pgName(`fk_${jt.name}_${jt.targetColumn}`), columns: [other], ref: { table: target.name, columns: ['id'] }, onDelete: 'CASCADE', inline: true },
          ],
          indexes: [{ name: pgName(`ix_${jt.name}_${jt.targetColumn}`), columns: [other] }],
          ...(owned ? { rlsPolicy: pgName(`tenant_isolation_${jt.name}`) } : {}),
          ...fed(e, jt.name),
          ...placed(e),
        });
      }
    }
    tables.push({ key: e.name, name: pgName(e.table), kind: 'entity', columns, constraints, indexes, ...(owned ? { rlsPolicy: pgName(`tenant_isolation_${e.table}`) } : {}), ...fed(e, e.table), ...placed(e) });
    if (e.receiptTable) {
      // Read receipts (trackViews): who was asked to read a record and when they first did. Removed with the record.
      const rt = e.receiptTable;
      joins.push({
        key: `${e.name}.@read_receipt`, name: pgName(rt), kind: 'join',
        columns: [
          ...(owned ? [tenantCol()] : []), col('@record', 'record_id', 'uuid', true), col('@receiver', 'receiver_subject', 'varchar(255)', true),
          col('@seen', 'is_seen', 'boolean', true, 'false'), col('@seenAt', 'seen_at', 'timestamptz', false), col('@createdAt', 'created_at', 'timestamptz', true, 'now()'),
        ],
        constraints: [
          { kind: 'pk', name: pgName(`pk_${rt}`), columns: ['@record', '@receiver'], inline: true },
          owned
            ? { kind: 'fk', name: pgName(`fk_${rt}_record_id`), columns: ['tenant_id', '@record'], ref: { table: e.name, columns: ['tenant_id', 'id'] }, onDelete: 'CASCADE', inline: true }
            : { kind: 'fk', name: pgName(`fk_${rt}_record_id`), columns: ['@record'], ref: { table: e.name, columns: ['id'] }, onDelete: 'CASCADE', inline: true },
        ],
        indexes: [{ name: pgName(`ix_${rt}_receiver_subject`), columns: ['@receiver'] }],
        ...(owned ? { rlsPolicy: pgName(`tenant_isolation_${rt}`) } : {}),
        ...placed(e),
      });
    }
  }
  tables.push(...joins);
  if (m.messaging) {
    // Transactional outbox (ADR 0031): a trigger on every entity table records each change in the same transaction, so
    // an event exists exactly when its change committed. Thin events: ids only, no field values (readers fetch through
    // the API, where policies apply). The relay publishes pending rows in id order and marks them published.
    tables.push({
      key: '@outbox_event', name: 'outbox_event', kind: 'platform',
      columns: [
        // id orders delivery; event_id is the event's identity for consumers. It is random, not the sequence value, so a
        // restore that rewinds the sequence never reuses an id that consumers already saw.
        col('id', 'id', 'bigint GENERATED ALWAYS AS IDENTITY', false),
        col('event_id', 'event_id', 'uuid', true, 'gen_random_uuid()'),
        col('occurred_at', 'occurred_at', 'timestamptz', true, 'now()'),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
        col('resource', 'resource', 'varchar(128)', true),
        col('action', 'action', 'varchar(16)', true),
        col('resource_id', 'resource_id', 'uuid', true),
        col('published_at', 'published_at', 'timestamptz', false),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('last_error', 'last_error', 'varchar(500)', false),
        // W3C traceparent of the request that made the change (ADR 0033), so consumers can join the trace.
        ...(m.observability.tracing ? [col('traceparent', 'traceparent', 'varchar(55)', false)] : []),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_outbox_event', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_outbox_event_event_id', columns: ['event_id'], inline: true },
        { kind: 'check', name: 'ck_outbox_event_action', columns: ['action'], suffix: 'values', check: "{0} IN ('created', 'updated', 'deleted')", inline: true },
      ],
      indexes: [{ name: 'ix_outbox_event_pending', columns: ['id'], where: '"published_at" IS NULL' }, { name: 'ix_outbox_event_published_at', columns: ['published_at'] }],
    });
    routines.push({ key: 'outbox_record', phase: 'pre', drop: 'DROP FUNCTION IF EXISTS "outbox_record"()', create: `CREATE OR REPLACE FUNCTION "outbox_record"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  rec jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  INSERT INTO "outbox_event" (${multi ? '"tenant_id", ' : ''}"resource", "action", "resource_id"${m.observability.tracing ? ', "traceparent"' : ''})
  VALUES (${multi ? "(rec->>'tenant_id')::uuid, " : ''}TG_ARGV[0], CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END, (rec->>'id')::uuid${m.observability.tracing ? `,
    -- Set per transaction by the unit of work; anything that is not a well-formed traceparent is dropped.
    substring(current_setting('stackfoundry.traceparent', true) FROM '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$')` : ''});
  RETURN NULL;
END
$fn$` });
    for (const e of m.entities) {
      const trigger = pgName(`outbox_${e.table}`);
      routines.push({ key: `outbox:${e.name}`, phase: 'post', drop: `DROP TRIGGER IF EXISTS "${trigger}" ON "${pgName(e.table)}"`, create: `CREATE TRIGGER "${trigger}" AFTER INSERT OR UPDATE OR DELETE ON "${pgName(e.table)}" FOR EACH ROW EXECUTE FUNCTION "outbox_record"('${e.name}')` });
    }
  }
  if (m.messaging) {
    // Event consumer inbox (ADR 0039): one row per (consumer, event id). The handler runs in the transaction that claims
    // the row, so a redelivered or replayed event is handled once; events a handler keeps failing on are parked here
    // as failed, with their payload and error, until a replay handles them.
    tables.push({
      key: '@inbox_event', name: 'inbox_event', kind: 'platform',
      columns: [
        col('consumer', 'consumer', 'varchar(64)', true),
        col('event_id', 'event_id', 'uuid', true),
        col('type', 'type', 'varchar(200)', true),
        col('status', 'status', 'varchar(16)', true),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('received_at', 'received_at', 'timestamptz', true, 'now()'),
        col('handled_at', 'handled_at', 'timestamptz', false),
        col('last_error', 'last_error', 'varchar(500)', false),
        col('payload', 'payload', 'text', false),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_inbox_event', columns: ['consumer', 'event_id'], inline: true },
        { kind: 'check', name: 'ck_inbox_event_status', columns: ['status'], suffix: 'values', check: "{0} IN ('handled', 'failed')", inline: true },
      ],
      indexes: [{ name: 'ix_inbox_event_failed', columns: ['consumer'], where: `"status" = 'failed'` }, { name: 'ix_inbox_event_handled_at', columns: ['handled_at'] }],
    });
    // WebSocket tickets (ADR 0041): single-use, 30 s, only the SHA-256 of the ticket is stored. They carry the access
    // decided when they were issued, so they work on any API replica.
    tables.push({
      key: '@event_ticket', name: 'event_ticket', kind: 'platform',
      columns: [
        col('ticket_hash', 'ticket_hash', 'char(64)', true),
        col('subject', 'subject', 'varchar(255)', true),
        col('tenant_id', 'tenant_id', 'uuid', false),
        col('resources', 'resources', 'text', true),
        col('token_expires_at', 'token_expires_at', 'timestamptz', true),
        col('expires_at', 'expires_at', 'timestamptz', true),
      ],
      constraints: [{ kind: 'pk', name: 'pk_event_ticket', columns: ['ticket_hash'], inline: true }],
      indexes: [{ name: 'ix_event_ticket_expires_at', columns: ['expires_at'] }],
    });
    // Sagas (ADR 0042): one row per instance; the runner claims due rows with a lease and saves each step's outcome.
    tables.push({
      key: '@saga_instance', name: 'saga_instance', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'),
        col('saga', 'saga', 'varchar(64)', true),
        col('saga_key', 'saga_key', 'varchar(200)', false),
        col('status', 'status', 'varchar(16)', true),
        col('step', 'step', 'integer', true, '0'),
        col('data', 'data', 'text', true),
        col('tenant_id', 'tenant_id', 'uuid', false),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('next_run_at', 'next_run_at', 'timestamptz', true, 'now()'),
        col('locked_until', 'locked_until', 'timestamptz', false),
        col('last_error', 'last_error', 'varchar(500)', false),
        col('created_at', 'created_at', 'timestamptz', true, 'now()'),
        col('updated_at', 'updated_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_saga_instance', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_saga_instance_saga_key', columns: ['saga', 'saga_key'], inline: true },
        { kind: 'check', name: 'ck_saga_instance_status', columns: ['status'], suffix: 'values', check: "{0} IN ('running', 'compensating', 'completed', 'compensated', 'failed')", inline: true },
      ],
      indexes: [{ name: 'ix_saga_instance_due', columns: ['next_run_at'], where: `"status" IN ('running', 'compensating')` }, { name: 'ix_saga_instance_failed', columns: ['saga'], where: `"status" = 'failed'` }],
    });
  }
  if (m.search) {
    // Search index queue (ADR 0034): a trigger on every searchable table queues each change in the same transaction;
    // the indexer reads the current row and updates the index, then deletes the queue rows.
    tables.push({
      key: '@search_queue', name: 'search_queue', kind: 'platform',
      columns: [
        col('id', 'id', 'bigint GENERATED ALWAYS AS IDENTITY', false),
        col('resource', 'resource', 'varchar(128)', true),
        col('resource_id', 'resource_id', 'uuid', true),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
        col('enqueued_at', 'enqueued_at', 'timestamptz', true, 'now()'),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('last_error', 'last_error', 'varchar(500)', false),
      ],
      constraints: [{ kind: 'pk', name: 'pk_search_queue', columns: ['id'], inline: true }],
      indexes: [],
    });
    routines.push({ key: 'search_enqueue', phase: 'pre', drop: 'DROP FUNCTION IF EXISTS "search_enqueue"()', create: `CREATE OR REPLACE FUNCTION "search_enqueue"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  rec jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  INSERT INTO "search_queue" ("resource", "resource_id"${multi ? ', "tenant_id"' : ''}) VALUES (TG_ARGV[0], (rec->>'id')::uuid${multi ? ", (rec->>'tenant_id')::uuid" : ''});
  RETURN NULL;
END
$fn$` });
    for (const e of m.entities.filter(x => x.features.searchable)) {
      const trigger = pgName(`search_${e.table}`);
      routines.push({ key: `search:${e.name}`, phase: 'post', drop: `DROP TRIGGER IF EXISTS "${trigger}" ON "${pgName(e.table)}"`, create: `CREATE TRIGGER "${trigger}" AFTER INSERT OR UPDATE OR DELETE ON "${pgName(e.table)}" FOR EACH ROW EXECUTE FUNCTION "search_enqueue"('${e.name}')` });
    }
  }
  if (m.offline) {
    // Offline clients (ADR 0077): the last change of each record, and the name of this database.
    tables.push({
      key: '@sync_change', name: 'sync_change', kind: 'platform',
      columns: [
        col('resource', 'resource', 'varchar(128)', true),
        col('resource_id', 'resource_id', 'uuid', true),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
        col('xid', 'xid', 'xid8', true),
        col('revision', 'revision', 'uuid', true),
        col('deleted', 'deleted', 'boolean', true, 'false'),
        col('changed_at', 'changed_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [{ kind: 'pk', name: 'pk_sync_change', columns: ['resource', 'resource_id'], inline: true }],
      indexes: [
        { name: 'ix_sync_change_order', columns: [...(multi ? ['tenant_id'] : []), 'xid', 'resource', 'resource_id'] },
        { name: 'ix_sync_change_deleted', columns: ['changed_at'], where: '"deleted"' },
      ],
    }, {
      key: '@sync_state', name: 'sync_state', kind: 'platform',
      columns: [col('id', 'id', 'boolean', true, 'true'), col('epoch', 'epoch', 'uuid', true, 'gen_random_uuid()')],
      constraints: [
        { kind: 'pk', name: 'pk_sync_state', columns: ['id'], inline: true },
        { kind: 'check', name: 'ck_sync_state_id', columns: ['id'], suffix: 'one', check: '{0}', inline: true },
      ],
      indexes: [],
    });
    routines.push(...syncRoutines(m, pgName));
  }
  if (m.security.accessRules) {
    // Access rules (ADR 0072): changes to who may do what, made while the application runs.
    tables.push({
      key: '@access_rule', name: 'access_rule', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'),
        col('permission', 'permission', 'varchar(128)', true),
        col('effect', 'effect', 'varchar(8)', true),
        col('role', 'role', 'varchar(64)', false),
        col('subject', 'subject', 'varchar(255)', false),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
        col('reason', 'reason', 'varchar(500)', true),
        col('active', 'active', 'boolean', true, 'true'),
        col('expires_at', 'expires_at', 'timestamptz', false),
        col('version', 'version', 'integer', true, '1'),
        col('created_at', 'created_at', 'timestamptz', true, 'now()'),
        col('created_by', 'created_by', 'varchar(255)', false),
        col('updated_at', 'updated_at', 'timestamptz', true, 'now()'),
        col('updated_by', 'updated_by', 'varchar(255)', false),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_access_rule', columns: ['id'], inline: true },
        { kind: 'check', name: 'ck_access_rule_effect', columns: ['effect'], suffix: 'values', check: "{0} IN ('allow', 'deny')", inline: true },
        { kind: 'check', name: 'ck_access_rule_who', columns: ['role', 'subject'], suffix: 'one', check: '({0} IS NULL) <> ({1} IS NULL)', inline: true },
      ],
      indexes: [],
    });
  }
  if (hasBroadcast(m)) {
    // Broadcasts (ADR 0073): the record, and one delivery for each tenant. A newer delivery (higher id) for the same target wins.
    tables.push({
      key: '@broadcast', name: 'broadcast', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'),
        col('resource', 'resource', 'varchar(128)', true),
        col('match_field', 'match_field', 'varchar(64)', true),
        col('match_value', 'match_value', 'varchar(255)', true),
        col('record', 'record', 'jsonb', true),
        col('created_at', 'created_at', 'timestamptz', true, 'now()'),
        col('created_by', 'created_by', 'varchar(255)', false),
      ],
      constraints: [{ kind: 'pk', name: 'pk_broadcast', columns: ['id'], inline: true }],
      indexes: [{ name: 'ix_broadcast_created_at', columns: ['created_at'] }],
    }, {
      key: '@broadcast_delivery', name: 'broadcast_delivery', kind: 'platform',
      columns: [
        col('id', 'id', 'bigint GENERATED ALWAYS AS IDENTITY', false),
        col('broadcast_id', 'broadcast_id', 'uuid', true),
        col('tenant_id', 'tenant_id', 'uuid', true),
        col('target', 'target', 'varchar(64)', true),
        col('status', 'status', 'varchar(16)', true, "'queued'"),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('run_after', 'run_after', 'timestamptz', true, 'now()'),
        col('lock_token', 'lock_token', 'uuid', false),
        col('locked_until', 'locked_until', 'timestamptz', false),
        col('finished_at', 'finished_at', 'timestamptz', false),
        col('last_error', 'last_error', 'varchar(500)', false),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_broadcast_delivery', columns: ['id'], inline: true },
        { kind: 'unique', name: 'uq_broadcast_delivery_tenant', columns: ['broadcast_id', 'tenant_id'], inline: true },
        { kind: 'check', name: 'ck_broadcast_delivery_status', columns: ['status'], suffix: 'values', check: "{0} IN ('queued', 'running', 'succeeded', 'failed', 'skipped', 'superseded')", inline: true },
      ],
      indexes: [
        { name: 'ix_broadcast_delivery_open', columns: ['status', 'run_after'], where: `"status" IN ('queued', 'running')` },
        { name: 'ix_broadcast_delivery_target', columns: ['tenant_id', 'target', 'id'] },
      ],
    });
  }
  if (m.jobs) {
    // Scheduled jobs (ADR 0071): the next time of each job, and its runs. Their row locks and leases keep replicas apart.
    tables.push({
      key: '@scheduled_job', name: 'scheduled_job', kind: 'platform',
      columns: [
        col('name', 'name', 'varchar(64)', true),
        col('schedule', 'schedule', 'varchar(255)', true),
        col('time_zone', 'time_zone', 'varchar(64)', true),
        col('next_run_at', 'next_run_at', 'timestamptz', true),
        col('updated_at', 'updated_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [{ kind: 'pk', name: 'pk_scheduled_job', columns: ['name'], inline: true }],
      indexes: [],
    }, {
      key: '@job_run', name: 'job_run', kind: 'platform',
      columns: [
        col('id', 'id', 'uuid', true, 'gen_random_uuid()'),
        col('job', 'job', 'varchar(64)', true),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
        col('trigger', 'trigger', 'varchar(16)', true),
        col('status', 'status', 'varchar(16)', true, "'queued'"),
        col('due_at', 'due_at', 'timestamptz', true),
        col('attempts', 'attempts', 'integer', true, '0'),
        col('run_after', 'run_after', 'timestamptz', true, 'now()'),
        col('lock_token', 'lock_token', 'uuid', false),
        col('locked_until', 'locked_until', 'timestamptz', false),
        col('started_at', 'started_at', 'timestamptz', false),
        col('finished_at', 'finished_at', 'timestamptz', false),
        col('last_error', 'last_error', 'varchar(500)', false),
        col('requested_by', 'requested_by', 'varchar(255)', false),
        col('created_at', 'created_at', 'timestamptz', true, 'now()'),
      ],
      constraints: [
        { kind: 'pk', name: 'pk_job_run', columns: ['id'], inline: true },
        { kind: 'check', name: 'ck_job_run_status', columns: ['status'], suffix: 'values', check: "{0} IN ('queued', 'running', 'succeeded', 'failed', 'skipped')", inline: true },
      ],
      indexes: [
        { name: 'ix_job_run_open', columns: ['job', 'run_after'], where: `"status" IN ('queued', 'running')` },
        { name: 'ix_job_run_job_created_at', columns: ['job', 'created_at'] },
        { name: 'ix_job_run_finished_at', columns: ['finished_at'] },
      ],
    });
  }
  if (m.observability.metering) {
    // Usage metering (ADR 0055): one row per hour, ${multi ? 'tenant, ' : ''}caller and route; the API adds to it in batches.
    tables.push({
      key: '@usage_counter', name: 'usage_counter', kind: 'platform',
      columns: [
        col('period_start', 'period_start', 'timestamptz', true),
        ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', true)] : []),
        col('subject', 'subject', 'varchar(255)', true),
        col('route', 'route', 'varchar(255)', true),
        col('requests', 'requests', 'bigint', true, '0'),
        col('client_errors', 'client_errors', 'bigint', true, '0'),
        col('server_errors', 'server_errors', 'bigint', true, '0'),
        col('duration_ms', 'duration_ms', 'bigint', true, '0'),
      ],
      constraints: [{ kind: 'pk', name: 'pk_usage_counter', columns: ['period_start', ...(multi ? ['tenant_id'] : []), 'subject', 'route'], inline: true }],
      indexes: multi ? [{ name: 'ix_usage_counter_tenant_period', columns: ['tenant_id', 'period_start'] }] : [],
    });
  }
  tables.push({
    key: '@audit_log', name: 'audit_log', kind: 'platform',
    columns: [
      col('id', 'id', 'bigint GENERATED ALWAYS AS IDENTITY', false),
      col('occurred_at', 'occurred_at', 'timestamptz', true, 'now()'),
      col('request_id', 'request_id', 'varchar(128)', false),
      ...(multi ? [col('tenant_id', 'tenant_id', 'uuid', false)] : []),
      col('actor', 'actor', 'varchar(255)', false),
      col('ip', 'ip', 'varchar(64)', false),
      col('action', 'action', 'varchar(64)', true),
      col('resource', 'resource', 'varchar(128)', false),
      col('resource_id', 'resource_id', 'varchar(128)', false),
      col('outcome', 'outcome', 'varchar(16)', true),
      col('details', 'details', 'jsonb', false),
    ],
    constraints: [{ kind: 'pk', name: 'pk_audit_log', columns: ['id'], inline: true }],
    indexes: [
      { name: 'ix_audit_log_occurred_at', columns: ['occurred_at'] },
      // Audit history (GET /api/admin/audit): one record's history, and one tenant's trail.
      { name: 'ix_audit_log_resource', columns: ['resource', 'resource_id'] },
      ...(multi ? [{ name: 'ix_audit_log_tenant_occurred_at', columns: ['tenant_id', 'occurred_at'] }] : []),
    ],
  });
  return { schemaVersion: SCHEMA_SNAPSHOT_VERSION, tenancy: m.tenancy.mode, routines, enums, tables };
}

export function isDbSchema(v: unknown): v is DbSchema {
  return typeof v === 'object' && v !== null && (v as { schemaVersion?: unknown }).schemaVersion === SCHEMA_SNAPSHOT_VERSION && Array.isArray((v as DbSchema).tables);
}
