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
import { DataSource } from 'typeorm';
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

export interface MoveResult { readonly tenant: string; readonly to: 'shared' | 'dedicated'; readonly rows: Record<string, number> }` : ''}

export class TenantMigrator {
  private constructor(
    private readonly control: DataSource,
    private readonly ownerUrl: string,
    private readonly appRole: string | undefined,
    private readonly roleRequired: boolean,
  ) {}

  /** Connects to the control database as the schema owner (DATABASE_URL). */
  static async open(env: NodeJS.ProcessEnv = process.env): Promise<TenantMigrator> {
    const database = loadDatabaseConfig(env);
    const explicit = env['TENANT_APP_ROLE'];
    const role = explicit === undefined || explicit === '' ? 'app' : explicit;
    if (!ROLE.test(role)) throw new Error('TENANT_APP_ROLE must be a plain PostgreSQL role name');
    const control = new DataSource({
      type: 'postgres',
      url: database.url,
      ssl: database.ssl ? { rejectUnauthorized: database.sslRejectUnauthorized } : false,
      entities: [],
      synchronize: false,
      logging: false,
      extra: { max: 2, application_name: ${q(m.name + '-tenant-migrator')} },
    });
    await control.initialize();
    return new TenantMigrator(control, database.url, role, explicit !== undefined && explicit !== '');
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

${hybrid ? `  /**
   * Hybrid tenancy (ADR 0058): moves one tenant's rows between the pool and its own database. The tenant is marked
   * \`moving\` (the API answers 503) while its rows are copied in one transaction on the target, parents first, and
   * the row count of every table is checked against the source. Only then does the registry switch placement, and
   * the source rows are deleted. An interrupted move leaves the tenant \`moving\` with the source intact: run it again.
   */
  async move(tenantId: string, to: 'shared' | 'dedicated'): Promise<MoveResult> {
    if (!TENANT_ID.test(tenantId)) throw new Error('tenant id must be a lowercase uuid');
    if (to !== 'shared' && to !== 'dedicated') throw new Error('move target must be shared or dedicated');${order!.cyclic ? `
    throw new Error('this schema has cyclic foreign keys between tenant tables: moving tenants is not supported for it yet');` : `
    return this.locked(async () => {
      const from = to === 'dedicated' ? 'shared' : 'dedicated';
      const [row] = await this.control.query('SELECT placement, status FROM tenant WHERE id = $1', [tenantId]) as { placement: string; status: string }[];
      if (!row) throw new Error('unknown tenant ' + tenantId);
      if (row.placement === to) throw new Error(\`tenant \${tenantId} is already \${to}\`);
      if (row.placement !== from && row.placement !== 'moving') throw new Error(\`tenant \${tenantId} is \${row.placement}\`);
      await this.control.query("UPDATE tenant SET placement = 'moving' WHERE id = $1", [tenantId]);
      if (to === 'dedicated') await this.provisionUnlocked(tenantId);
      return this.withTenant(tenantId, async dedicated => {
        const source = to === 'dedicated' ? this.control : dedicated;
        const target = to === 'dedicated' ? dedicated : this.control;
        const rows: Record<string, number> = {};
        // Row-level security is forced on tenant tables, for the owner too: both sides select the tenant.
        await target.transaction(async t => {
          await t.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
          // A rerun after an interrupted move starts from an empty target.
          for (const table of [...MOVE_ORDER].reverse()) await t.query(\`DELETE FROM \${ident(table)} WHERE tenant_id = $1\`, [tenantId]);
          await source.transaction(async s => {
            await s.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
            await s.query('SET TRANSACTION READ ONLY');
            for (const table of MOVE_ORDER) {
              let copied = 0;
              for (;;) {
                // The tenant is not served while moving, so its rows do not change between pages.
                const page = await s.query(\`SELECT row_to_json(x) AS r FROM \${ident(table)} x WHERE tenant_id = $1 ORDER BY ctid LIMIT \${MOVE_BATCH} OFFSET \${copied}\`, [tenantId]) as { r: unknown }[];
                if (!page.length) break;
                await t.query(\`INSERT INTO \${ident(table)} SELECT * FROM json_populate_recordset(NULL::\${ident(table)}, $1::json)\`, [JSON.stringify(page.map(p => p.r))]);
                copied += page.length;
              }
              const count = async (q: { query: (sql: string, params: unknown[]) => Promise<unknown> }) => ((await q.query(\`SELECT count(*)::int AS n FROM \${ident(table)} WHERE tenant_id = $1\`, [tenantId])) as { n: number }[])[0]!.n;
              const [inSource, inTarget] = [await count(s), await count(t)];
              if (inSource !== copied || inTarget !== copied) throw new Error(\`move verification failed for \${table}: source \${inSource}, copied \${copied}, target \${inTarget}\`);
              rows[table] = copied;
            }
          });
        });
        await this.control.query('UPDATE tenant SET placement = $2 WHERE id = $1', [tenantId, to]);
        await source.transaction(async s => {
          await s.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
          for (const table of [...MOVE_ORDER].reverse()) await s.query(\`DELETE FROM \${ident(table)} WHERE tenant_id = $1\`, [tenantId]);
        });
        await this.control.query(
          "INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ('tenant.move', 'tenant', $1, 'success', $2, $3)",
          [tenantId, JSON.stringify({ from: row.placement, to, rows }), tenantId],
        );
        return { tenant: tenantId, to, rows };
      });
    });`}
  }

` : ''}  private async provisionUnlocked(tenantId: string): Promise<void> {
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
//                   verified row by table, audited; the tenant is not served while it moves` : ''}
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
