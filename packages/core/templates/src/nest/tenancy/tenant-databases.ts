import { entityClasses, type ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { tenantRestoreOrder } from '../disaster-recovery/scripts.js';

/**
 * Database per tenant (tenancy.mode database, ADR 0023). The control database (DATABASE_URL) holds the tenant
 * registry, membership, identity, the audit log and global entities; every tenant has its own PostgreSQL database
 * `t_<32 hex digits of its id>` with the tenant-owned tables. The API opens tenant databases on demand through a
 * bounded cache; only the tenant migrator (owner credentials) creates or changes them.
 */

const TENANT_ID_RE = "/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/";

/** apps/api/src/database/tenant-databases.generated.ts — tenant database names, connection options and the cache. */
export function tenantDatabasesRuntime(m: ProjectModel): string {
  const tenantEntities = m.entities.filter(e => e.scope === 'tenant');
  return file(lines(
    GENERATED_TS,
    '// Database tenancy (ADR 0023): each tenant\'s tables live in their own database. The API connects to a tenant',
    '// database only for a request whose tenant the tenant guard resolved, through a bounded cache of small pools.',
    "import { Global, Injectable, InternalServerErrorException, Module, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';",
    "import { DataSource, type DataSourceOptions } from 'typeorm';",
    "import { loadDatabaseConfig, type AppConfig } from '../config/configuration.generated.js';",
    "import { MIGRATIONS } from './migrations/index.generated.js';",
    ...tenantEntities.map(e => `import { ${entityClasses(e).join(', ')} } from '../modules/${m.domain}/entities/${e.kebab}/models/${e.kebab}.entity.generated.js';`),
    '',
    '/** Entities whose tables are in every tenant database. */',
    `export const TENANT_ENTITIES = [${tenantEntities.flatMap(entityClasses).join(', ')}];`,
    '',
    '/** The migration a tenant database must be at for the API to use it (the registry keeps each tenant\'s). */',
    'export const TENANT_SCHEMA_VERSION = MIGRATIONS.length;',
    '',
    `const TENANT_ID = ${TENANT_ID_RE};`,
    '',
    '/** `t_` + the 32 hex digits of the tenant id (the registry stores the same name). Anything else is refused. */',
    'export function tenantDatabaseName(tenantId: string): string {',
    "  if (!TENANT_ID.test(tenantId)) throw new InternalServerErrorException('Invalid tenant context.');",
    "  return 't_' + tenantId.replace(/-/g, '');",
    '}',
    '',
    '/** Connection options for one tenant database: the server and role of `url`, the tenant\'s database name. */',
    "export function tenantDataSourceOptions(database: AppConfig['database'], url: string, tenantId: string, poolSize: number): DataSourceOptions {",
    '  const target = new URL(url);',
    "  target.pathname = '/' + tenantDatabaseName(tenantId);",
    '  return {',
    "    type: 'postgres',",
    '    url: target.toString(),',
    '    ssl: database.ssl ? { rejectUnauthorized: database.sslRejectUnauthorized } : false,',
    '    entities: TENANT_ENTITIES,',
    '    migrations: [],',
    '    migrationsRun: false,',
    '    synchronize: false,',
    '    logging: false,',
    `    extra: { max: poolSize, statement_timeout: database.statementTimeoutMs, application_name: ${q(m.name + '-api')} },`,
    '  };',
    '}',
    '',
    '/** Open tenant databases, least recently used first out. Each is a small pool; evicted pools close when idle. */',
    '@Injectable()',
    'export class TenantDataSources implements OnApplicationBootstrap, OnApplicationShutdown {',
    '  private readonly database = loadDatabaseConfig();',
    '  private readonly open = new Map<string, Promise<DataSource>>();',
    '',
    '  /** Development convenience: with DATABASE_MIGRATIONS_RUN the API also brings tenant databases up to date. */',
    '  async onApplicationBootstrap(): Promise<void> {',
    '    if (!this.database.migrationsRun) return;',
    "    const { TenantMigrator } = await import('./tenant-migrator.generated.js');",
    '    const migrator = await TenantMigrator.open();',
    '    try { await migrator.migrate(); } finally { await migrator.close(); }',
    '  }',
    '',
    '  async get(tenantId: string): Promise<DataSource> {',
    '    const cached = this.open.get(tenantId);',
    '    if (cached) {',
    '      this.open.delete(tenantId);',
    '      this.open.set(tenantId, cached);',
    '      return cached;',
    '    }',
    '    const { url, poolSize, cacheSize } = this.database.tenants;',
    '    const opening = new DataSource(tenantDataSourceOptions(this.database, url, tenantId, poolSize)).initialize();',
    '    this.open.set(tenantId, opening);',
    '    opening.catch(() => { if (this.open.get(tenantId) === opening) this.open.delete(tenantId); });',
    '    while (this.open.size > cacheSize) {',
    '      const [oldest, entry] = this.open.entries().next().value as [string, Promise<DataSource>];',
    '      this.open.delete(oldest);',
    '      void entry.then(ds => ds.destroy()).catch(() => undefined);',
    '    }',
    '    return opening;',
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    const all = [...this.open.values()];',
    '    this.open.clear();',
    '    await Promise.allSettled(all.map(entry => entry.then(ds => ds.destroy())));',
    '  }',
    '}',
    '',
    '@Global()',
    '@Module({ providers: [TenantDataSources], exports: [TenantDataSources] })',
    'export class TenantDatabasesModule {}',
  ));
}

/**
 * apps/api/src/database/tenant-migrator.generated.ts — creates tenant databases and applies the [tenant] part of
 * every migration to each of them. Runs with the schema owner's credentials (DATABASE_URL of the migrate job), never
 * inside a request.
 */
export function tenantMigrator(m: ProjectModel): string {
  const hybrid = m.tenancy.mode === 'hybrid';
  const order = hybrid ? tenantRestoreOrder(m) : undefined;
  const moveOrder = order ? [...order.tables, ...order.joins] : [];
  return file(`${GENERATED_TS}
// Tenant migrator (ADR 0023). Every migration class may carry static tenantUp/tenantDown statements: the part of
// the schema that lives in tenant databases. This applies them to each tenant database in order, one transaction
// per migration and database, and records them in that database (stackfoundry_tenant_migrations). The registry
// keeps each tenant's version: the API serves a tenant only when it matches the migrations it was built with.
//
// Provisioning: CREATE DATABASE t_<id>, CONNECT revoked from PUBLIC and granted to the API role (TENANT_APP_ROLE,
// default "app"), data rights on its tables through default privileges, then every migration. A failure marks the
// tenant failed; running it again continues where it stopped.
${hybrid ? "import { setTimeout as sleep } from 'node:timers/promises';\n" : ''}import { DataSource${hybrid && !order!.cyclic ? ', type EntityManager' : ''} } from 'typeorm';
import { loadDatabaseConfig } from '../config/configuration.generated.js';
import { MIGRATIONS } from './migrations/index.generated.js';
import { tenantDataSourceOptions, tenantDatabaseName } from './tenant-databases.generated.js';

interface TenantSteps { readonly name: string; readonly up: readonly string[]; readonly down: readonly string[] }
type MigrationClass = { readonly name: string; readonly tenantUp?: readonly string[]; readonly tenantDown?: readonly string[] };

/** The tenant part of every migration, in apply order (empty for migrations that change only the control database). */
export const TENANT_MIGRATIONS: readonly TenantSteps[] = (MIGRATIONS as unknown as readonly MigrationClass[]).map(c => ({ name: c.name, up: c.tenantUp ?? [], down: c.tenantDown ?? [] }));

export interface TenantState { readonly id: string; readonly database: string; readonly status: string; readonly version: number }
export interface MigrateResult { readonly provisioned: string[]; readonly migrated: string[]; readonly current: number; readonly failed: { id: string; error: string }[] }

const LOCK = "SELECT pg_advisory_lock(hashtext('stackfoundry:tenant-databases'))";
const UNLOCK = "SELECT pg_advisory_unlock(hashtext('stackfoundry:tenant-databases'))";
const ROLE = /^[a-z_][a-z0-9_]{0,62}$/;
const ident = (name: string) => '"' + name.replace(/"/g, '""') + '"';${hybrid ? `
const TENANT_ID = ${TENANT_ID_RE};
/** Hybrid tenancy (ADR 0058): tenant tables, parents first, in the order a move copies them. */
const MOVE_ORDER: readonly string[] = ${JSON.stringify(moveOrder)};
const MOVE_BATCH = 500;
/** How long a move waits for the transactions that were open when the tenant was held. */
const MOVE_DRAIN_MS = 60_000;

export type Placement = 'shared' | 'dedicated';
export interface MoveResult { readonly tenant: string; readonly to: Placement; readonly rows: Record<string, number> }` : ''}

export class TenantMigrator {
  private constructor(
    private readonly control: DataSource,
    private readonly ownerUrl: string,
    private readonly appRole: string | undefined,
    private readonly roleRequired: boolean,${hybrid ? `
    private readonly moveGraceMs: number,` : ''}
  ) {}

  /** Connects to the control database as the schema owner (DATABASE_URL). */
  static async open(env: NodeJS.ProcessEnv = process.env): Promise<TenantMigrator> {
    const database = loadDatabaseConfig(env);
    const explicit = env['TENANT_APP_ROLE'];
    const role = explicit === undefined || explicit === '' ? 'app' : explicit;
    if (!ROLE.test(role)) throw new Error('TENANT_APP_ROLE must be a plain PostgreSQL role name');
${hybrid ? `    const grace = Number(env['TENANT_MOVE_GRACE_MS'] || 5000);
    if (!Number.isInteger(grace) || grace < 0 || grace > 60_000) throw new Error('TENANT_MOVE_GRACE_MS must be 0-60000');
` : ''}    const control = new DataSource({
      type: 'postgres',
      url: database.url,
      ssl: database.ssl ? { rejectUnauthorized: database.sslRejectUnauthorized } : false,
      entities: [],
      synchronize: false,
      logging: false,
      extra: { max: 2, application_name: ${q(m.name + '-tenant-migrator')} },
    });
    await control.initialize();
    return new TenantMigrator(control, database.url, role, explicit !== undefined && explicit !== ''${hybrid ? ', grace' : ''});
  }

  async close(): Promise<void> {
    await this.control.destroy();
  }

  async status(): Promise<TenantState[]> {
    const rows: { id: string; database_name: string; status: string; schema_version: number }[] = await this.control.query(
      ${m.tenancy.mode === 'hybrid' ? `"SELECT id, database_name, status, schema_version FROM tenant WHERE placement = 'dedicated' ORDER BY created_at, id"` : "'SELECT id, database_name, status, schema_version FROM tenant ORDER BY created_at, id'"},
    );
    return rows.map(r => ({ id: r.id, database: r.database_name, status: r.status, version: r.schema_version }));
  }

  /** Provisions tenants waiting for it (or failed), then brings every other tenant database up to date. */
  async migrate(options: { onlyPending?: boolean } = {}): Promise<MigrateResult> {
    return this.locked(async () => {
      const provisioned: string[] = []; const migrated: string[] = []; const failed: MigrateResult['failed'] = [];
      let current = 0;
      for (const tenant of await this.status()) {
        // watch (onlyPending) picks up new tenants only; a failed one waits for an operator (provision <id>).
        const pending = tenant.status === 'provisioning' || (!options.onlyPending && tenant.status === 'failed');
        if (options.onlyPending && !pending) continue;
        try {
          if (pending) {
            await this.provisionUnlocked(tenant.id);
            provisioned.push(tenant.id);
          } else if (await this.upgrade(tenant.id) > 0) migrated.push(tenant.id);
          else current++;
        } catch (error) {
          failed.push({ id: tenant.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { provisioned, migrated, current, failed };
    });
  }

  /** Creates (or finishes creating) one tenant's database and marks the tenant active. */
  async provision(tenantId: string): Promise<void> {
    await this.locked(() => this.provisionUnlocked(tenantId));
  }

  /**
   * Runs tenantDown of the named migrations (newest first) in every tenant database that has them: the same
   * migrations the control database reverts, so a tenant that never got them is left alone.
   */
  async revert(names: readonly string[]): Promise<void> {
    const wanted = new Set(names);
    const steps = TENANT_MIGRATIONS.filter(t => wanted.has(t.name)).reverse();
    await this.locked(async () => {
      for (const tenant of await this.status()) {
        if (tenant.status === 'provisioning' || tenant.status === 'failed') continue;
        await this.withTenant(tenant.id, async ds => {
          const applied: { name: string }[] = await ds.query('SELECT name FROM stackfoundry_tenant_migrations');
          const done = new Set(applied.map(r => r.name));
          for (const migration of steps.filter(t => done.has(t.name))) {
            await ds.transaction(async manager => {
              for (const sql of migration.down) await manager.query(sql);
              await manager.query('DELETE FROM stackfoundry_tenant_migrations WHERE name = $1', [migration.name]);
            });
          }
          await this.recordVersion(tenant.id, ds);
        });
      }
    });
  }

${hybrid ? moveMethods(order!.cyclic) : ''}  private async provisionUnlocked(tenantId: string): Promise<void> {
    const name = tenantDatabaseName(tenantId);
    const [tenant] = await this.control.query('SELECT status FROM tenant WHERE id = $1', [tenantId]) as { status: string }[];
    if (!tenant) throw new Error('unknown tenant ' + tenantId);
    try {
      const [exists] = await this.control.query('SELECT 1 AS present FROM pg_database WHERE datname = $1', [name]) as unknown[];
      if (!exists) await this.control.query(\`CREATE DATABASE \${ident(name)}\`);
      await this.control.query(\`REVOKE ALL ON DATABASE \${ident(name)} FROM PUBLIC\`);
      const role = await this.grantee();
      if (role) await this.control.query(\`GRANT CONNECT ON DATABASE \${ident(name)} TO \${ident(role)}\`);
      await this.withTenant(tenantId, async ds => {
        await ds.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
        if (role) {
          await ds.query(\`GRANT USAGE ON SCHEMA public TO \${ident(role)}\`);
          await ds.query(\`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO \${ident(role)}\`);
          await ds.query(\`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO \${ident(role)}\`);
        }
        await this.apply(ds);
        await this.recordVersion(tenantId, ds);
      });
      await this.control.query("UPDATE tenant SET status = 'active' WHERE id = $1 AND status IN ('provisioning', 'failed')", [tenantId]);
    } catch (error) {
      await this.control.query("UPDATE tenant SET status = 'failed' WHERE id = $1 AND status = 'provisioning'", [tenantId]).catch(() => undefined);
      throw error;
    }
  }

  /** Applies pending migrations to one provisioned tenant database; returns how many ran. */
  private async upgrade(tenantId: string): Promise<number> {
    return this.withTenant(tenantId, async ds => {
      const ran = await this.apply(ds);
      await this.recordVersion(tenantId, ds);
      return ran;
    });
  }

  private async apply(ds: DataSource): Promise<number> {
    await ds.query('CREATE TABLE IF NOT EXISTS stackfoundry_tenant_migrations (name varchar(255) PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied: { name: string }[] = await ds.query('SELECT name FROM stackfoundry_tenant_migrations');
    const done = new Set(applied.map(r => r.name));
    let ran = 0;
    for (const migration of TENANT_MIGRATIONS) {
      if (done.has(migration.name)) continue;
      await ds.transaction(async manager => {
        for (const sql of migration.up) await manager.query(sql);
        await manager.query('INSERT INTO stackfoundry_tenant_migrations (name) VALUES ($1)', [migration.name]);
      });
      ran++;
    }
    return ran;
  }

  /** The registry's version: how many of this build's migrations the tenant database has, in order. */
  private async recordVersion(tenantId: string, ds: DataSource): Promise<void> {
    const applied: { name: string }[] = await ds.query('SELECT name FROM stackfoundry_tenant_migrations');
    const done = new Set(applied.map(r => r.name));
    let version = 0;
    while (version < TENANT_MIGRATIONS.length && done.has(TENANT_MIGRATIONS[version]!.name)) version++;
    await this.control.query('UPDATE tenant SET schema_version = $2 WHERE id = $1', [tenantId, version]);
  }

  private async grantee(): Promise<string | undefined> {
    if (!this.appRole) return undefined;
    const [row] = await this.control.query('SELECT 1 AS present FROM pg_roles WHERE rolname = $1', [this.appRole]) as unknown[];
    if (row) return this.appRole;
    if (this.roleRequired) throw new Error(\`TENANT_APP_ROLE \${this.appRole} does not exist\`);
    return undefined; // single-role development setup: the owner is also the API role
  }

  private async withTenant<T>(tenantId: string, work: (ds: DataSource) => Promise<T>): Promise<T> {
    const database = loadDatabaseConfig({ ...process.env, DATABASE_URL: this.ownerUrl });
    const ds = new DataSource({ ...tenantDataSourceOptions(database, this.ownerUrl, tenantId, 1), entities: [] });
    await ds.initialize();
    try { return await work(ds); } finally { await ds.destroy(); }
  }

  private async locked<T>(work: () => Promise<T>): Promise<T> {
    const runner = this.control.createQueryRunner();
    await runner.connect();
    try {
      await runner.query(LOCK);
      try { return await work(); } finally { await runner.query(UNLOCK); }
    } finally {
      await runner.release();
    }
  }
}
`);
}

/** apps/api/src/database/tenants.generated.ts — operator CLI for tenant databases (npm run tenants:*). */
export function tenantsCli(hybrid = false): string {
  return file(`${GENERATED_TS}
// Tenant databases (ADR 0023), run with the schema owner's DATABASE_URL:
//   status          print every tenant's database, status and version as JSON
//   migrate         provision waiting tenants, then apply pending migrations to every tenant database
//   provision <id>  create (or finish creating) one tenant's database
//   revert <n>      run tenantDown of the last n migrations in every tenant database, newest first (tenants only;
//                   migrate.generated.js --revert reverts both)
//   watch [secs]    keep provisioning tenants created through the platform API (the tenant-provisioner service)${hybrid ? `
//   move <id> dedicated|shared
//                   hybrid tenancy (ADR 0058): move one tenant's rows between the pool and its own database,
//                   verified table by table, audited; the tenant is not served while it moves. After an
//                   interrupted move: the same command finishes it, the old placement calls it off` : ''}
import 'reflect-metadata';
import { setTimeout as sleep } from 'node:timers/promises';
import { TENANT_MIGRATIONS, TenantMigrator } from './tenant-migrator.generated.js';

const [command, value] = process.argv.slice(2);
const migrator = await TenantMigrator.open();
let stopping = false;
process.once('SIGTERM', () => { stopping = true; });
process.once('SIGINT', () => { stopping = true; });
try {
  if (command === 'status') {
    const tenants = await migrator.status();
    const target = TENANT_MIGRATIONS.length;
    console.log(JSON.stringify({ target, behind: tenants.filter(t => t.version !== target).length, tenants }));
  } else if (command === 'migrate') {
    const result = await migrator.migrate();
    console.log(JSON.stringify(result));
    if (result.failed.length) process.exitCode = 1;
  } else if (command === 'provision' && value) {
    await migrator.provision(value);
    console.log(\`Provisioned tenant \${value}.\`);
  } else if (command === 'revert') {
    // Tenant databases only (migrate.generated.js --revert also reverts the control database, and these first).
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) throw new Error('revert needs a positive number of migrations');
    await migrator.revert(TENANT_MIGRATIONS.slice(-count).map(t => t.name));
    console.log(\`Reverted the last \${count} migration(s) in every tenant database.\`);
  } else if (command === 'watch') {
    const seconds = value ? Number(value) : 5;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error('watch interval must be 1-3600 seconds');
    while (!stopping) {
      const result = await migrator.migrate({ onlyPending: true });
      if (result.provisioned.length || result.failed.length) console.log(JSON.stringify(result));
      await sleep(seconds * 1000);
    }
  }${hybrid ? ` else if (command === 'move' && value) {
    const to = process.argv[4];
    if (to !== 'dedicated' && to !== 'shared') throw new Error('usage: tenants move <id> dedicated|shared');
    console.log(JSON.stringify(await migrator.move(value, to)));
  }` : ''} else {
    throw new Error(${hybrid ? "'usage: tenants status | migrate | provision <id> | revert <n> | watch [seconds] | move <id> dedicated|shared'" : "'usage: tenants status | migrate | provision <id> | revert <n> | watch [seconds]'"});
  }
} finally {
  await migrator.close();
}
`);
}

/** Hybrid tenancy (ADR 0058): the move tool, part of the tenant migrator. */
function moveMethods(cyclic: boolean): string {
  const doc = `  /**
   * Hybrid tenancy (ADR 0058): moves one tenant's rows between the pool and its own database.
   *
   * 1. Hold: the tenant is marked \`moving\` (the API answers 503) and the direction goes to the audit log.
   * 2. Drain: requests that passed the tenant guard before that finish first, so no write lands behind the copy.
   * 3. Copy: one transaction on the target, parents first; the row count of every table must equal the source's.
   * 4. Switch: the registry names the new placement, and the rows leave the source.
   *
   * The source keeps every row until the switch. A step that fails puts the tenant back where it was. A move whose
   * process died leaves the tenant \`moving\`: run it again to finish it, or name the old placement to call it off.
   */
  async move(tenantId: string, to: Placement): Promise<MoveResult> {
    if (!TENANT_ID.test(tenantId)) throw new Error('tenant id must be a lowercase uuid');
    if (to !== 'shared' && to !== 'dedicated') throw new Error('move target must be shared or dedicated');`;
  if (cyclic) return `${doc}
    throw new Error('this schema has cyclic foreign keys between tenant tables: moving tenants is not supported for it yet');
  }

`;
  return `${doc}
    return this.locked(async () => {
      const [row] = await this.control.query('SELECT placement FROM tenant WHERE id = $1', [tenantId]) as { placement: Placement | 'moving' }[];
      if (!row) throw new Error('unknown tenant ' + tenantId);
      if (row.placement === to) throw new Error(\`tenant \${tenantId} is already \${to}\`);
      const from = row.placement === 'moving' ? await this.interruptedMove(tenantId) : row.placement;
      if (from === to) return this.callOff(tenantId, from);
      await this.control.transaction(async c => {
        await c.query("UPDATE tenant SET placement = 'moving' WHERE id = $1", [tenantId]);
        await this.auditMove(c, tenantId, 'tenant.move.start', { from, to });
      });
      try {
        if (to === 'dedicated') await this.provisionUnlocked(tenantId);
        return await this.withTenant(tenantId, async dedicated => {
          const [source, target] = to === 'dedicated' ? [this.control, dedicated] : [dedicated, this.control];
          await this.drain(source);
          return to === 'dedicated' ? this.moveOut(tenantId, source, target) : this.moveIn(tenantId, source, target);
        });
      } catch (error) {
        // The source still holds every row unless the switch was committed, and then the tenant is not moving.
        await this.control.transaction(async c => {
          const [, held] = await c.query("UPDATE tenant SET placement = $2 WHERE id = $1 AND placement = 'moving'", [tenantId, from]) as [unknown, number];
          if (held) await this.auditMove(c, tenantId, 'tenant.move', { from, to }, 'failure');
        }).catch(() => undefined);
        throw error;
      }
    });
  }

  /** Pool to dedicated: the copy is committed first; the switch and the delete are one transaction in the pool. */
  private async moveOut(tenantId: string, pool: DataSource, dedicated: DataSource): Promise<MoveResult> {
    const rows = await dedicated.transaction(t => this.copyRows(tenantId, pool, t));
    await pool.transaction(async p => {
      await this.deleteRows(p, tenantId);
      await this.switchPlacement(p, tenantId, 'shared', 'dedicated', rows);
    });
    return { tenant: tenantId, to: 'dedicated', rows };
  }

  /** Dedicated to pool: the copy and the switch are one transaction in the pool; then the old database is emptied. */
  private async moveIn(tenantId: string, dedicated: DataSource, pool: DataSource): Promise<MoveResult> {
    const rows = await pool.transaction(async p => {
      const copied = await this.copyRows(tenantId, dedicated, p);
      await this.switchPlacement(p, tenantId, 'dedicated', 'shared', copied);
      return copied;
    });
    await dedicated.transaction(d => this.deleteRows(d, tenantId));
    return { tenant: tenantId, to: 'shared', rows };
  }

  /** Copies every row of the tenant into the target transaction and checks the row count of every table. */
  private async copyRows(tenantId: string, source: DataSource, target: EntityManager): Promise<Record<string, number>> {
    // What an earlier attempt left behind.
    await this.deleteRows(target, tenantId);
    const count = async (at: EntityManager, table: string) => ((await at.query(\`SELECT count(*)::int AS n FROM \${ident(table)} WHERE tenant_id = $1\`, [tenantId])) as { n: number }[])[0]!.n;
    return source.transaction('REPEATABLE READ', async s => {
      await s.query('SET TRANSACTION READ ONLY');
      await this.selectTenant(s, tenantId);
      const rows: Record<string, number> = {};
      for (const table of MOVE_ORDER) {
        let copied = 0;
        for (;;) {
          const page = await s.query(\`SELECT row_to_json(x) AS r FROM \${ident(table)} x WHERE tenant_id = $1 ORDER BY ctid LIMIT \${MOVE_BATCH} OFFSET \${copied}\`, [tenantId]) as { r: unknown }[];
          if (!page.length) break;
          await target.query(\`INSERT INTO \${ident(table)} SELECT * FROM json_populate_recordset(NULL::\${ident(table)}, $1::json)\`, [JSON.stringify(page.map(p => p.r))]);
          copied += page.length;
        }
        const [inSource, inTarget] = [await count(s, table), await count(target, table)];
        if (inSource !== copied || inTarget !== copied) throw new Error(\`move verification failed for \${table}: source \${inSource}, copied \${copied}, target \${inTarget}\`);
        rows[table] = copied;
      }
      return rows;
    });
  }

  private async deleteRows(at: EntityManager, tenantId: string): Promise<void> {
    await this.selectTenant(at, tenantId);
    for (const table of [...MOVE_ORDER].reverse()) await at.query(\`DELETE FROM \${ident(table)} WHERE tenant_id = $1\`, [tenantId]);
  }

  /** Row-level security is forced on tenant tables, for the owner too. */
  private async selectTenant(at: EntityManager, tenantId: string): Promise<void> {
    await at.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  }

  private async switchPlacement(pool: EntityManager, tenantId: string, from: Placement, to: Placement, rows: Record<string, number>): Promise<void> {
    await pool.query("UPDATE tenant SET placement = $2 WHERE id = $1 AND placement = 'moving'", [tenantId, to]);
    await this.auditMove(pool, tenantId, 'tenant.move', { from, to, rows });
  }

  /**
   * Waits until nothing can write to the source for this tenant any more: first for requests that read the registry
   * just before the hold but have no transaction yet (TENANT_MOVE_GRACE_MS), then for every transaction open by then.
   */
  private async drain(source: DataSource): Promise<void> {
    await sleep(this.moveGraceMs);
    const open = (await source.query(
      "SELECT l.virtualtransaction AS id FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.locktype = 'virtualxid' AND l.virtualxid = l.virtualtransaction AND a.datname = current_database() AND a.usesysid IS NOT NULL AND a.pid <> pg_backend_pid()",
    ) as { id: string }[]).map(r => r.id);
    const deadline = Date.now() + MOVE_DRAIN_MS;
    for (;;) {
      const [left] = await source.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'virtualxid' AND virtualxid = virtualtransaction AND virtualtransaction = ANY($1)", [open]) as { n: number }[];
      if (!left!.n) return;
      if (Date.now() > deadline) throw new Error(\`\${left!.n} transaction(s) are still open after \${MOVE_DRAIN_MS / 1000} seconds; try again when they are done\`);
      await sleep(100);
    }
  }

  /** Where the rows of a tenant are whose move was interrupted: the source of the last move that started. */
  private async interruptedMove(tenantId: string): Promise<Placement> {
    const [last] = await this.control.query("SELECT details->>'from' AS source FROM audit_log WHERE action = 'tenant.move.start' AND tenant_id = $1 ORDER BY id DESC LIMIT 1", [tenantId]) as { source: Placement }[];
    if (!last) throw new Error(\`tenant \${tenantId} is moving, and the audit log does not say from where: check where its rows are, then set its placement\`);
    return last.source;
  }

  /** Puts an interrupted move back: the source kept every row, so only the placement changes. */
  private async callOff(tenantId: string, placement: Placement): Promise<MoveResult> {
    await this.control.transaction(async c => {
      await c.query("UPDATE tenant SET placement = $2 WHERE id = $1 AND placement = 'moving'", [tenantId, placement]);
      await this.auditMove(c, tenantId, 'tenant.move.cancel', { to: placement });
    });
    return { tenant: tenantId, to: placement, rows: {} };
  }

  private async auditMove(at: DataSource | EntityManager, tenantId: string, action: string, details: Record<string, unknown>, outcome: 'success' | 'failure' = 'success'): Promise<void> {
    await at.query("INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ($2, 'tenant', $1::text, $3, $4, $1::uuid)", [tenantId, action, outcome, JSON.stringify(details)]);
  }

`;
}
