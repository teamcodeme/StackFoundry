import { auxiliaryTables, type EntityModel, type ProjectModel } from '../model.js';
import { GENERATED_TS, file, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { tenantCollections, tenantScoped, testedDocument } from '../documents/documents.js';
import { leafEntity } from './dr-suites.js';
import { SUPPORT, needs, programCall } from './service-parts.js';

/**
 * Tenant suites for a service that is one program, in whatever language: they start the built service on a database of
 * their own, make records through its API with the client of the conformance suites, and look at the database with psql.
 */

const empty = (title: string) => file(`${GENERATED_TS}
import { describe, it } from 'node:test';

describe('${title}', () => {
  it.skip('no tenant-owned leaf entity with a valid example to probe with', () => {});
});
`);

/** Tenants, or some of them, have databases of their own (ADR 0023, 0058). */
const ownDatabases = (m: ProjectModel): boolean => m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid';

/** tests/generated/support/service-database.ts */
export function serviceDatabaseSupport(m: ProjectModel): string {
  const own = ownDatabases(m);
  return file(`${GENERATED_TS}
// A migrated database for the built service, and a role for it that owns nothing and cannot get around row-level
// security. DATABASE_URL names the server and a role with CREATEDB and CREATEROLE.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const root = resolve(process.cwd(), '../..');
export const program = join(root, '${stackOf(m).migrateProgram}');
const server = process.env['DATABASE_URL'] ?? '';
const psql = process.env['PSQL'] ?? 'psql';

/** Whether this machine has what a suite needs: a server, a built service and these programs. */
export const capable = (...tools: string[]): boolean =>
  server !== '' && existsSync(program) && [psql, ...tools].every(tool => spawnSync('bash', ['-c', 'command -v "$1"', '_', tool]).status === 0);

export const run = (target: string, statements: readonly string[]): string =>
  execFileSync(psql, [target, '-AtXq', '-v', 'ON_ERROR_STOP=1', ...statements.flatMap(sql => ['-c', sql])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Whether the role in DATABASE_URL gets around row-level security. */
export const ownerIsFree = (): boolean => capable() && run(server, ['SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user']) === 't';

${own ? `/** The database of a tenant, on the server of the shared one that \`url\` names. */
export const databaseOf = (url: string, tenant: string): string => Object.assign(new URL(url), { pathname: '/t_' + tenant.replaceAll('-', '') }).toString();

` : ''}export interface ServiceDatabase {
  /** The database as its owner, and as the role of the service. */
  readonly url: string;
  readonly serviceUrl: string;
  remove(): void;
}

export function createServiceDatabase(): ServiceDatabase {
  const name = \`service_\${process.pid}_\${randomBytes(4).toString('hex')}\`;
  const password = randomBytes(24).toString('hex');
  const at = (user?: string) => {
    const url = new URL(server);
    url.pathname = '/' + name;
    if (user) [url.username, url.password] = [user, password];
    return url.toString();
  };
  const url = at();
${own ? `  // What makes databases of tenants, and what restores them, gives the role of the service its rights there.
  process.env['TENANT_APP_ROLE'] = name;
  const tenants = () => { try { return run(url, ["SELECT 't_' || replace(id::text, '-', '') FROM tenant"]).split('\\n').filter(Boolean); } catch { return []; } };
` : ''}  const remove = () => { run(server, [${own ? '...tenants().map(tenant => `DROP DATABASE IF EXISTS "${tenant}" WITH (FORCE)`), ' : ''}\`DROP DATABASE IF EXISTS "\${name}" WITH (FORCE)\`, \`DROP ROLE IF EXISTS "\${name}"\`]); };
  try {
    run(server, [\`CREATE DATABASE "\${name}"\`, \`CREATE ROLE "\${name}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '\${password}'\`]);
    execFileSync(${programCall(m, `'migrate'`)}, { env: { ...process.env, DATABASE_URL: url, DATABASE_SSL: 'false' }, stdio: 'pipe' });
    run(url, [
      \`GRANT USAGE ON SCHEMA public TO "\${name}"\`,
      \`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "\${name}"\`,
      \`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "\${name}"\`,
${m.tenancy.mode === 'schema' ? `      // The owner makes the schemas of tenants; this role only gets rights to their data.
      \`ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO "\${name}"\`,
      \`ALTER DEFAULT PRIVILEGES GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "\${name}"\`,
` : ''}    ]);
    return { url, serviceUrl: at(name), remove };
  } catch (error) {
    remove();
    throw error;
  }
}
`);
}

/** tests/generated/support/tenant-service.ts */
export function tenantServiceSupport(m: ProjectModel): string {
  const own = ownDatabases(m);
  return file(`${GENERATED_TS}
// The built service with two tenants, on a database of its own (service-database.ts).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServiceDatabase, ${own ? 'databaseOf, program, ' : ''}root, run } from './service-database.ts';

interface StoredRecord { readonly id: string }

/** What the suites use of the client of the conformance suites (tests/conformance/lib/api.generated.mjs). */
export interface Records {
  create(): Promise<StoredRecord>;
  read(id: string): Promise<StoredRecord>;
  expect(status: number, method: string, path: string): Promise<unknown>;
}

${own ? `/** A database, as its owner and as the role of the service. */
export interface Database {
  sql(statement: string): string[];
  asService(...statements: string[]): string[];
}

` : ''}export interface TenantService {
  /** The database as its owner${own ? ', and as the role of the service' : ''}. */
  readonly url: string;${own ? '\n  readonly serviceUrl: string;' : ''}
  /** The first of the two tenants, and another one. */
  readonly tenant: string;
  readonly other: string;
  /** A folder that is removed at the end. */
  readonly work: string;
  /** The rows that a statement returns, one per line, as the owner of the database. */
  sql(statement: string): string[];
  /** The same as the role of the service. The statements share a connection. */
  asService(...statements: string[]): string[];
  records(entity: string, tenant: string): Records;
${own ? `  /** The database of a tenant that has one of its own. */
  databaseOf(tenant: string): Database;
  /** The command for databases of tenants, as the owner. */
  tenants(...args: string[]): { status: number | null; stdout: string; stderr: string };
  /** A request to the register of tenants, by the operator of the platform. */
  platform(method: string, path: string, body: unknown, status: number): Promise<{ readonly id: string }>;
  createTenant(): Promise<string>;
` : ''}  /** Runs a script of disaster-recovery/ with these variables next to those of this process. */
  script(path: string, args: string[], env: Record<string, string>): { status: number | null; stdout: string; stderr: string };
  /** An age key: the file with the private half, and the public half. */
  ageKey(): { identity: string; recipient: string };
  close(): Promise<void>;
}

export async function startTenantService(): Promise<TenantService> {
  const { url, serviceUrl, remove } = createServiceDatabase();
  const work = mkdtempSync(join(tmpdir(), 'tenants-'));
  let stop = async (): Promise<void> => undefined;
  const close = async () => {
    await stop();
    rmSync(work, { recursive: true, force: true });
    remove();
  };
  try {
    const suites = join(root, 'tests/conformance');
    const { createSecrets, startProject } = await import(join(suites, 'lib/service.generated.mjs'));
    const model = JSON.parse(readFileSync(join(suites, 'model.generated.json'), 'utf8'));
    const service = await startProject(root, model, createSecrets(model.auth === 'jwt'), { DATABASE_URL: serviceUrl, RATE_LIMIT_PER_MINUTE: '100000' });
    stop = service.stop;
    Object.assign(process.env, service.suites);
${own ? `    // Whoever makes a tenant here also makes its database, as the owner.
    process.env['CONFORMANCE_OWNER_DATABASE_URL'] = url;
    // Nothing but the suite sends requests, so a move need not wait long for those that were just let in.
    const owner = { ...process.env, DATABASE_URL: url, DATABASE_SSL: 'false', TENANT_MOVE_GRACE_MS: '50' };
` : ''}    const { Api } = await import(join(suites, 'lib/api.generated.mjs'));
    const api = await Api.connect();
    const lines = (text: string) => text.split('\\n').filter(Boolean);
    return {
      url, ${own ? 'serviceUrl, ' : ''}work, close, tenant: api.tenant, other: await api.createTenant(),
      sql: statement => lines(run(url, [statement])),
      asService: (...statements) => lines(run(serviceUrl, statements)),
      records: (entity, tenant) => api.records(entity, tenant),
${own ? `      databaseOf: tenant => ({
        sql: statement => lines(run(databaseOf(url, tenant), [statement])),
        asService: (...statements) => lines(run(databaseOf(serviceUrl, tenant), statements)),
      }),
      tenants: (...args) => spawnSync(${programCall(m, `'tenants'`, '...args')}, { env: owner, encoding: 'utf8' }),
      platform: (...args) => api.operate(...args),
      createTenant: () => api.createTenant(),
` : ''}      script: (path, args, env) => spawnSync('bash', [join(root, 'disaster-recovery', path), ...args], { env: { ...process.env, ...env }, encoding: 'utf8' }),
      ageKey: () => {
        const identity = join(work, 'key.txt');
        if (!existsSync(identity)) execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
        const recipient = /^# public key: (\\S+)$/m.exec(readFileSync(identity, 'utf8'))?.[1];
        assert.ok(recipient);
        return { identity, recipient };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
`);
}

/** tests/generated/tenancy/row-level-security.test.ts */
export function serviceRowLevelSecurityTest(m: ProjectModel): string {
  const owned = m.entities.filter(e => e.scope === 'tenant');
  const tables = [...owned.map(e => e.table), ...owned.flatMap(auxiliaryTables)].sort();
  const probe = leafEntity(m);
  return file(`${GENERATED_TS}
// Row-level security, checked in PostgreSQL itself through the login role of the service. What callers of the API see of
// it is up to the suite tests/conformance/suites/tenancy.generated.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { capable, ownerIsFree, program } from '../support/service-database.ts';
import { startTenantService, type TenantService } from '../support/tenant-service.ts';

const TENANT_TABLES: readonly string[] = ${JSON.stringify(tables)};

describe('row-level security', { ${needs('', [])} }, () => {
  let t: TenantService;
  before(async () => { t = await startTenantService(); });
  after(async () => t?.close());

  it('is enabled and forced, with a policy, on every table that holds records of tenants', () => {
    const guarded = t.sql(\`SELECT DISTINCT c.relname FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname AND p.schemaname = 'public'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity ORDER BY 1\`);
    assert.deepEqual(TENANT_TABLES.filter(table => !guarded.includes(table)), []);
  });

  it('is not left to luck: the service does not start as a role that gets around it', { skip: !ownerIsFree() && 'row-level security binds the role in DATABASE_URL' }, () => {
    const settings = {
      DATABASE_URL: t.url, DATABASE_SSL: 'false', DATABASE_MIGRATIONS_RUN: 'false', JWT_SECRET: 'only-for-this-test-0123456789abcdef0123456789abcdef', JWT_JWKS_URL: '', STORAGE_BUCKET: 'tests',
      JWT_ISSUER: 'https://tests.example', JWT_AUDIENCE: 'tests', OIDC_ISSUER_URL: 'https://tests.example', OIDC_AUDIENCE: 'tests', OIDC_JWKS_URL: 'http://127.0.0.1:1/keys',
    };
    const refused = spawnSync(${programCall(m)}, { env: { ...process.env, ...settings }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /gets around row-level security/);
  });

  it('binds the service, which owns nothing and cannot bypass it', () => {
    assert.deepEqual(t.asService('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'), ['f|f']);
    assert.deepEqual(t.asService("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user"), []);
  });
${probe ? isolation(probe) : ''}
  it('forgets the tenant when the transaction ends', () => {
    const select = \`SELECT set_config('app.tenant_id', '\${t.tenant}', true)\`;
    const current = "SELECT coalesce(current_tenant_id()::text, 'none')";
    assert.deepEqual(t.asService('BEGIN', select, current, 'COMMIT', current), [t.tenant, t.tenant, 'none']);
  });
});
`);
}

/** tests/generated/tenancy/tenant-schemas.test.ts (schema tenancy, ADR 0022) */
export function serviceTenantSchemasTest(m: ProjectModel): string {
  const owned = m.entities.filter(e => e.scope === 'tenant');
  const tables = [...owned.map(e => e.table), ...owned.flatMap(auxiliaryTables)].sort();
  const probe = leafEntity(m);
  return file(`${GENERATED_TS}
// One schema per tenant, checked in PostgreSQL itself through the login role of the service. What callers of the API see of
// it is up to the suite tests/conformance/suites/tenancy.generated.test.mjs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
${SUPPORT}

const TENANT_TABLES: readonly string[] = ${JSON.stringify(tables)};
const schemaOf = (tenant: string) => 't_' + tenant.replaceAll('-', '');
const within = (tenant: string) => \`SELECT set_config('search_path', '"\${schemaOf(tenant)}", public', true)\`;

describe('schemas of tenants', { ${needs('', [])} }, () => {
  let t: TenantService;
  before(async () => { t = await startTenantService(); });
  after(async () => t?.close());

  it('hold exactly the tables of tenants, and the shared schema holds none of them', () => {
    const tablesIn = (schema: string) => t.sql(\`SELECT tablename FROM pg_tables WHERE schemaname = '\${schema}'\`).sort();
    for (const tenant of [t.tenant, t.other]) assert.deepEqual(tablesIn(schemaOf(tenant)), TENANT_TABLES);
    assert.deepEqual(tablesIn('public').filter(table => TENANT_TABLES.includes(table)), []);
  });

  it('belong to the owner: the service owns nothing and can make no schema', () => {
    assert.deepEqual(t.asService("SELECT rolsuper, rolbypassrls, has_database_privilege(current_user, current_database(), 'CREATE') FROM pg_roles WHERE rolname = current_user"), ['f|f|f']);
    assert.deepEqual(t.asService('SELECT nspname FROM pg_namespace WHERE nspowner = current_user::regrole UNION ALL SELECT tablename FROM pg_tables WHERE tableowner = current_user'), []);
  });

  it('are made once, and for registered tenants only', () => {
    assert.throws(() => t.asService(\`SELECT provision_tenant_schema('\${randomUUID()}')\`), /unknown tenant/);
    assert.deepEqual(t.asService(\`SELECT provision_tenant_schema('\${t.tenant}')\`), ['f']);
  });
${probe ? `
  it('are found in the transaction of their tenant only', async () => {
    const mine = await t.records(${q(probe.name)}, t.tenant).create();
    const theirs = await t.records(${q(probe.name)}, t.other).create();
    const select = \`SELECT id FROM "${probe.table}" WHERE id IN ('\${mine.id}', '\${theirs.id}')\`;
    assert.throws(() => t.asService(select), /does not exist/);
    assert.deepEqual(t.asService('BEGIN', within(t.tenant), select, 'COMMIT').slice(1), [mine.id]);
    assert.throws(() => t.asService('BEGIN', within(t.tenant), 'COMMIT', select), /does not exist/);
  });
` : ''}
});
`);
}

function isolation(e: EntityModel): string {
  const table = `"${e.table}"`;
  return `
  it('shows and changes nothing without a tenant, and only its own rows with one', async () => {
    const mine = await t.records(${q(e.name)}, t.tenant).create();
    const theirs = await t.records(${q(e.name)}, t.other).create();
    const within = (statement: string) => t.asService('BEGIN', \`SELECT set_config('app.tenant_id', '\${t.tenant}', true)\`, statement, 'COMMIT').slice(1);
    assert.deepEqual(t.asService('SELECT id FROM ${table}'), []);
    assert.deepEqual(within(\`SELECT id FROM ${table} WHERE id IN ('\${mine.id}', '\${theirs.id}')\`), [mine.id]);
    assert.deepEqual(within(\`DELETE FROM ${table} WHERE id = '\${theirs.id}' RETURNING id\`), []);
    assert.throws(() => within(\`UPDATE ${table} SET tenant_id = '\${t.other}' WHERE id = '\${mine.id}'\`), /row-level security/);
    assert.deepEqual(t.sql(\`SELECT tenant_id FROM ${table} WHERE id = '\${mine.id}'\`), [t.tenant]);
  });
`;
}

/** tests/generated/tenancy/conformance.test.ts */
export function serviceTenantConformanceTest(): string {
  return file(`${GENERATED_TS}
// The conformance suites (tests/conformance) on a database of their own, with the service in the role that it has in
// production. The owner of the database would get around row-level security, and the service refuses to start as such a role.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { it } from 'node:test';
import { capable, createServiceDatabase, root } from '../support/service-database.ts';

it('passes the conformance suites', { ${needs('', [])}, timeout: 900_000 }, () => {
  const { url, serviceUrl, remove } = createServiceDatabase();
  try {
    // Without NODE_TEST_CONTEXT, or the suites would report to this test instead of running as tests of their own.
    const { NODE_TEST_CONTEXT: _, ...environment } = process.env;
    const suites = spawnSync(process.execPath, [join(root, 'tests/conformance/run.generated.mjs')], {
      env: { ...environment, DATABASE_URL: serviceUrl, CONFORMANCE_OWNER_DATABASE_URL: url }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(suites.status, 0, suites.stdout.split('\\n').filter(line => /not ok|✖|[Ee]rror/.test(line)).join('\\n') + suites.stderr);
  } finally {
    remove();
  }
});
`);
}

/** tests/generated/disaster-recovery/tenant-restore.test.ts */
export function serviceTenantRestoreTest(m: ProjectModel): string {
  const e = leafEntity(m);
  if (!e) return empty('tenant restore');
  return file(`${GENERATED_TS}
// Restores ONE tenant from an encrypted logical backup with restore-tenant.generated.sh and proves that the other
// tenant's later changes survive. The PostgreSQL client tools must match the server.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
${SUPPORT}

const tools = ['age', 'age-keygen', process.env['PG_DUMP'] ?? 'pg_dump', process.env['PG_RESTORE'] ?? 'pg_restore'];

describe('tenant restore', () => {
  let t: TenantService | undefined;
  after(async () => t?.close());

  it('brings back one tenant and leaves the others as they are', { ${needs('...tools', ['age', 'pg_dump', 'pg_restore'])}, timeout: 180_000 }, async () => {
    const service = t = await startTenantService();
    const { tenant, other, url } = service;
    const here = service.records(${q(e.name)}, tenant);
    const there = service.records(${q(e.name)}, other);
    const kept = [await here.create(), await here.create()];
    const before = await there.create();
    const key = service.ageKey();
    const backups = join(service.work, 'backups');
    const backup = service.script('backup/backup.generated.sh', [], { DATABASE_URL: url, BACKUP_DIR: backups, BACKUP_AGE_RECIPIENT: key.recipient, BACKUP_REQUIRE_OFFSITE: 'false' });
    assert.equal(backup.status, 0, backup.stderr);
    const archive = join(backups, readdirSync(backups).find(name => name.endsWith('.age'))!);

    // The incident: one tenant loses a record and gets a bad one, while the other keeps working.
    await here.expect(204, 'DELETE', \`/\${kept[0]!.id}\`);
    await here.create();
    const later = await there.create();

    const restore = (env: Record<string, string>) => service.script('restore/restore-tenant.generated.sh', [archive, tenant, url], { BACKUP_AGE_IDENTITY: key.identity, ...env });
    assert.notEqual(restore({}).status, 0, 'RESTORE_CONFIRM is required');
    const restored = restore({ RESTORE_CONFIRM: tenant });
    assert.equal(restored.status, 0, restored.stderr);

    const ids = (of: string) => ${m.tenancy.mode === 'database' ? `service.databaseOf(of).sql('SELECT id FROM "${e.table}"')` : `service.sql(\`${m.tenancy.mode === 'schema' ? `SELECT id FROM "t_\${of.replaceAll('-', '')}"."${e.table}"` : `SELECT id FROM "${e.table}" WHERE tenant_id = '\${of}'`}\`)`}.sort();
    assert.deepEqual(ids(tenant), kept.map(r => r.id).sort(), 'the tenant is back to the backup');
    assert.deepEqual(ids(other), [before.id, later.id].sort(), 'the other tenant kept its later changes');
    assert.deepEqual(service.sql("SELECT tenant_id FROM audit_log WHERE action = 'dr.tenant_restore'"), [tenant]);
    assert.equal((await here.read(kept[0]!.id)).id, kept[0]!.id, 'the API serves the restored record');
  });${m.tenancy.mode === 'hybrid' ? placementRestore(e) : ''}
});
`);
}

/** Hybrid tenancy (ADR 0058): the records come from where they were in the backup and go to where the tenant is now. */
function placementRestore(e: EntityModel): string {
  return `

  it('restores a tenant to its place of today, wherever its records were in the backup', { ${needs('...tools', ['age', 'pg_dump', 'pg_restore'])}, timeout: 300_000 }, async () => {
    const service = t ??= await startTenantService();
    const move = (tenant: string, to: string) => { const moved = service.tenants('move', tenant, to); assert.equal(moved.status, 0, moved.stderr); };
    const create = async (tenant: string) => (await service.records(${q(e.name)}, tenant).create()).id;
    const shared = (tenant: string) => service.sql(\`SELECT id FROM "${e.table}" WHERE tenant_id = '\${tenant}'\`);
    const own = (tenant: string) => service.databaseOf(tenant).sql('SELECT id FROM "${e.table}"');
    const [stays, movesOut, movesIn] = [await service.createTenant(), await service.createTenant(), await service.createTenant()];
    move(stays, 'dedicated');
    move(movesIn, 'dedicated');
    const kept = [await create(stays), await create(movesOut), await create(movesIn)];
    const key = service.ageKey();
    const backups = join(service.work, 'placements');
    const backup = service.script('backup/backup.generated.sh', [], { DATABASE_URL: service.url, BACKUP_DIR: backups, BACKUP_AGE_RECIPIENT: key.recipient, BACKUP_REQUIRE_OFFSITE: 'false' });
    assert.equal(backup.status, 0, backup.stderr);
    const archive = join(backups, readdirSync(backups).find(name => name.endsWith('.age'))!);

    // After the backup two tenants move, and everybody gets a record that the restore takes away again.
    move(movesOut, 'dedicated');
    move(movesIn, 'shared');
    for (const tenant of [stays, movesOut, movesIn]) await create(tenant);
    const others = shared(service.other);
    const restore = (tenant: string) => service.script('restore/restore-tenant.generated.sh', [archive, tenant, service.url], { BACKUP_AGE_IDENTITY: key.identity, RESTORE_CONFIRM: tenant });
    for (const [n, tenant] of [stays, movesOut, movesIn].entries()) {
      const restored = restore(tenant);
      assert.equal(restored.status, 0, restored.stderr);
      assert.equal((await service.records(${q(e.name)}, tenant).read(kept[n]!)).id, kept[n], 'the API serves the restored record');
    }
    assert.deepEqual([own(stays), shared(stays)], [[kept[0]], []]);
    assert.deepEqual([own(movesOut), shared(movesOut)], [[kept[1]], []]);
    assert.deepEqual([own(movesIn), shared(movesIn)], [[], [kept[2]]]);
    assert.deepEqual(shared(service.other), others, 'nobody else lost anything');

    // Not while the tenant moves.
    service.sql(\`UPDATE tenant SET placement = 'moving' WHERE id = '\${stays}'\`);
    const refused = restore(stays);
    service.sql(\`UPDATE tenant SET placement = 'dedicated' WHERE id = '\${stays}'\`);
    assert.match(refused.stderr, /is being moved/);
  });`;
}

/** tests/generated/disaster-recovery/tenant-export.test.ts */
export function serviceTenantExportTest(m: ProjectModel): string {
  const e = leafEntity(m);
  if (!e) return empty('tenant export');
  return file(`${GENERATED_TS}
// Exports ONE tenant with export-tenant.generated.sh, decrypts the archive and checks that it holds exactly that tenant's
// rows and members, and a manifest with matching counts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
${SUPPORT}

describe('tenant export', () => {
  let t: TenantService | undefined;
  after(async () => t?.close());

  it('holds the rows of one tenant, encrypted, and nothing of the others', { ${needs("'age', 'age-keygen', 'tar'", ['age', 'tar'])}, timeout: 120_000 }, async () => {
    const service = t = await startTenantService();
    const { tenant, other, url, work } = service;
    const here = service.records(${q(e.name)}, tenant);
    const mine = [await here.create(), await here.create()];
    await service.records(${q(e.name)}, other).create();
    const key = service.ageKey();
    const exportTenant = (env: Record<string, string>) => service.script('export/export-tenant.generated.sh', [tenant, url], { EXPORT_DIR: join(work, 'out'), ...env });
    assert.notEqual(exportTenant({}).status, 0, 'an export is always encrypted');
    const exported = exportTenant({ EXPORT_AGE_RECIPIENT: key.recipient });
    assert.equal(exported.status, 0, exported.stderr);

    const archive = exported.stdout.trim().split('\\n').pop()!;
    const manifest = JSON.parse(readFileSync(archive.replace(/\\.tar\\.age$/, '.json'), 'utf8')) as { tenant: string; sha256: string; rowCounts: Record<string, number>${tenantCollections(m).length ? '; documentCounts: Record<string, number>' : ''} };
    assert.equal(manifest.tenant, tenant);
    assert.equal(manifest.sha256, execFileSync('sha256sum', [archive], { encoding: 'utf8' }).split(' ')[0]);
    assert.equal(manifest.rowCounts[${q(e.table)}], mine.length);

    const plain = join(work, 'plain');
    mkdirSync(plain);
    execFileSync('tar', ['-C', plain, '-xf', '-'], { input: execFileSync('age', ['--decrypt', '--identity', key.identity, archive]) });
    const lines = (name: string) => readFileSync(join(plain, name), 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(lines(${q(`${e.table}.jsonl`)}).map(row => row['id']).sort(), mine.map(r => r.id).sort());
    assert.equal(lines('tenant.json')[0]?.['id'], tenant);
    assert.ok(lines('members.jsonl').length > 0);
${tenantCollections(m).length ? `    // Document entities (ADR 0044): the tenant's documents travel in the same archive.
    for (const name of ${JSON.stringify(tenantCollections(m))}) assert.equal(lines(\`documents/\${name}.jsonl\`).length, manifest.documentCounts[name], name);
` : ''}    assert.deepEqual(service.sql("SELECT tenant_id FROM audit_log WHERE action = 'dr.tenant_export'"), [tenant]);${m.tenancy.mode === 'hybrid' ? `

    // The same records when the tenant has a database of its own (ADR 0058).
    const moved = service.tenants('move', tenant, 'dedicated');
    assert.equal(moved.status, 0, moved.stderr);
    const own = exportTenant({ EXPORT_AGE_RECIPIENT: key.recipient, EXPORT_DIR: join(work, 'own') });
    assert.equal(own.status, 0, own.stderr);
    assert.deepEqual(JSON.parse(readFileSync(own.stdout.trim().split('\\n').pop()!.replace(/\\.tar\\.age$/, '.json'), 'utf8')).rowCounts, manifest.rowCounts);` : ''}
  });
});
`);
}

/** tests/generated/disaster-recovery/documents-restore.test.ts: the documents in MongoDB, for a service in any language. */
export function serviceDocumentsRestoreTest(m: ProjectModel): string {
  const d = testedDocument(m);
  if (!d) return empty('document store recovery');
  const tenants = tenantScoped(m, d);
  return file(`${GENERATED_TS}
// Document store recovery (ADR 0044): an encrypted archive brings back documents that were lost, and a damaged one is
// refused before anything is touched.${tenants ? ' One tenant can go back to a backup without the others.' : ''} Everything runs against the built service.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { capable, createServiceDatabase, root, type ServiceDatabase } from '../support/service-database.ts';

interface Documents {
  create(): Promise<{ readonly id: string }>;
  call(method: string, path: string): Promise<{ readonly status: number }>;
}

const mongo = process.env['TEST_MONGO_URL'] ?? '';
const ready = mongo !== '' && capable('mongodump', 'mongorestore', 'age', 'age-keygen', 'sha256sum');

describe('document store recovery', { skip: ready ? false : 'needs DATABASE_URL (CREATEDB, CREATEROLE), TEST_MONGO_URL, mongodump, mongorestore, age and a built API (npm run build)' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'documents-'));
  const identity = join(work, 'key.txt');
  let database: ServiceDatabase | undefined;
  let stop = async (): Promise<void> => undefined;
  let env: NodeJS.ProcessEnv;
  let mine: Documents;
${tenants ? `  let others: Documents;
  let tenant: string;
` : ''}  let archive: string;
  const ids: string[] = [];

  const script = (path: string, args: readonly string[] = [], more: Record<string, string> = {}) => spawnSync('bash', [join(root, 'disaster-recovery', path), ...args], { env: { ...env, ...more }, encoding: 'utf8' });
  const backUp = (): string => {
    const made = script('mongodb/backup-mongodb.generated.sh');
    assert.equal(made.status, 0, made.stderr);
    return made.stdout.trim().split('\\n').pop()!;
  };
  const status = async (documents: Documents, id: string) => (await documents.call('GET', \`/\${id}\`)).status;

  before(async () => {
    database = createServiceDatabase();
    const suites = join(root, 'tests/conformance');
    const { createSecrets, startProject } = await import(join(suites, 'lib/service.generated.mjs'));
    const model = JSON.parse(readFileSync(join(suites, 'model.generated.json'), 'utf8'));
    const service = await startProject(root, model, createSecrets(model.auth === 'jwt'), { DATABASE_URL: database.serviceUrl, RATE_LIMIT_PER_MINUTE: '100000' });
    stop = service.stop;
    Object.assign(process.env, service.suites);
    const { Api } = await import(join(suites, 'lib/api.generated.mjs'));
    const api = await Api.connect();
${tenants ? `    tenant = api.tenant;
    mine = api.records(${q(d.name)}, tenant);
    others = api.records(${q(d.name)}, await api.createTenant());` : `    mine = api.records(${q(d.name)});`}
    for (let i = 0; i < 3; i++) ids.push((await mine.create()).id);
    execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
    env = {
      ...process.env, MONGO_BACKUP_URL: mongo, MONGO_RESTORE_URL: mongo,
      BACKUP_DIR: join(work, 'backups'), BACKUP_AGE_IDENTITY: identity, BACKUP_AGE_RECIPIENT: /^# public key: (\\S+)$/m.exec(readFileSync(identity, 'utf8'))![1]!,
    };
  });

  after(async () => {
    await stop();
    database?.remove();
    rmSync(work, { recursive: true, force: true });
  });

  it('backs up into an encrypted archive with a checksum', () => {
    archive = backUp();
    assert.ok(readFileSync(archive, 'latin1').startsWith('age-encryption.org/'), 'the archive must be encrypted');
    assert.match(readFileSync(\`\${archive}.sha256\`, 'utf8'), /^[0-9a-f]{64} /);
  });

  it('refuses a damaged archive before it touches the documents', async () => {
    const damaged = join(work, 'damaged.archive.gz.age');
    const bytes = readFileSync(archive);
    bytes[bytes.length - 1]! ^= 0xff;
    writeFileSync(damaged, bytes);
    writeFileSync(\`\${damaged}.sha256\`, readFileSync(\`\${archive}.sha256\`, 'utf8').replace(archive, damaged));
    assert.equal(script('mongodb/restore-mongodb.generated.sh', [damaged]).status, 3);
    for (const id of ids) assert.equal(await status(mine, id), 200);
  });

  it('brings back documents that were deleted', async () => {
    for (const id of ids) assert.equal((await mine.call('DELETE', \`/\${id}\`)).status, 204);
    for (const id of ids) assert.equal(await status(mine, id), 404);
    const restored = script('mongodb/restore-mongodb.generated.sh', [archive]);
    assert.equal(restored.status, 0, restored.stderr);
    for (const id of ids) assert.equal(await status(mine, id), 200);
  });
${tenants ? `
  it('takes one tenant back to a backup, and leaves the others alone', async () => {
    const theirs = [(await others.create()).id];
    const snapshot = backUp();
    assert.equal((await mine.call('DELETE', \`/\${ids[0]}\`)).status, 204);
    const added = (await mine.create()).id;
    theirs.push((await others.create()).id);

    assert.equal(script('mongodb/restore-tenant-documents.generated.sh', [tenant, snapshot]).status, 2, 'it needs RESTORE_CONFIRM');
    const restored = script('mongodb/restore-tenant-documents.generated.sh', [tenant, snapshot], { RESTORE_CONFIRM: tenant });
    assert.equal(restored.status, 0, restored.stderr);
    for (const id of ids) assert.equal(await status(mine, id), 200);
    assert.equal(await status(mine, added), 404, 'it came after the backup');
    for (const id of theirs) assert.equal(await status(others, id), 200, 'other tenants keep their newer documents');
  });
` : ''}});
`);
}
