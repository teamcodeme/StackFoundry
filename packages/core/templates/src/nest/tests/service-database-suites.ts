import { auxiliaryTables, type EntityModel, type ProjectModel } from '../model.js';
import { GENERATED_TS, file, q } from '../shared/code.js';
import { leafEntity } from './dr-suites.js';
import { SUPPORT, needs, programCall } from './service-parts.js';

/** Suites for tenants with databases of their own, for a service that is one program (see service-suites.ts). */

/** What callers of the API see of it is up to the suites that every language shares. */
const HEADER = (what: string) => `${GENERATED_TS}
// ${what} What callers of the API see of it is up to
// the suite tests/conformance/suites/tenancy.generated.test.mjs.
import assert from 'node:assert/strict';`;

/** How many rights to connect everybody has in this database. */
const CONNECT = `const PUBLIC_CONNECT = "SELECT count(*) FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT' AND d.datname = current_database()";`;

/** tests/generated/tenancy/tenant-databases.test.ts (database tenancy, ADR 0023) */
export function serviceTenantDatabasesTest(m: ProjectModel): string {
  const owned = m.entities.filter(e => e.scope === 'tenant');
  const tables = [...owned.map(e => e.table), ...owned.flatMap(auxiliaryTables)].sort();
  const probe = leafEntity(m);
  return file(`${HEADER('One database per tenant, checked in PostgreSQL itself and with the command of the operators.')}
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
${SUPPORT}

const TENANT_TABLES: readonly string[] = ${JSON.stringify(tables)};
const TABLES = "SELECT tablename FROM pg_tables WHERE schemaname = 'public'";
${CONNECT}

describe('databases of tenants', { ${needs('', [])} }, () => {
  let t: TenantService;
  before(async () => { t = await startTenantService(); });
  after(async () => t?.close());

  it('hold exactly the tables of tenants, and the shared database holds none of them', () => {
    for (const tenant of [t.tenant, t.other]) {
      assert.deepEqual(t.databaseOf(tenant).sql(TABLES).filter(table => table !== 'stackfoundry_tenant_migrations').sort(), TENANT_TABLES);
      const version = t.databaseOf(tenant).sql('SELECT count(*) FROM stackfoundry_tenant_migrations');
      assert.deepEqual(t.sql(\`SELECT schema_version FROM tenant WHERE id = '\${tenant}'\`), version, 'the register knows the version of the database');
    }
    assert.deepEqual(t.sql(TABLES).filter(table => TENANT_TABLES.includes(table)), []);
  });

  it('belong to the owner: the service owns nothing and can make no database', () => {
    assert.deepEqual(t.asService('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user'), ['f|f|f|f']);
    assert.deepEqual(t.asService('SELECT datname FROM pg_database WHERE datdba = current_user::regrole'), []);
    assert.deepEqual(t.databaseOf(t.tenant).asService('SELECT tablename FROM pg_tables WHERE tableowner = current_user'), []);
    assert.throws(() => t.asService(\`CREATE DATABASE "t_\${randomUUID().replaceAll('-', '')}"\`), /permission denied/);
  });

  it('let nobody connect but their owner and the service', () => {
    assert.deepEqual(t.databaseOf(t.tenant).sql(PUBLIC_CONNECT), ['0']);
  });
${probe ? `
  it('keep the records of their tenant only', async () => {
    const mine = await t.records(${q(probe.name)}, t.tenant).create();
    const theirs = await t.records(${q(probe.name)}, t.other).create();
    const select = \`SELECT id FROM "${probe.table}" WHERE id IN ('\${mine.id}', '\${theirs.id}')\`;
    assert.deepEqual([t.databaseOf(t.tenant).sql(select), t.databaseOf(t.other).sql(select)], [[mine.id], [theirs.id]]);
  });

  it('are not used at another version than that of the service (503) until they are migrated', async () => {
    const records = t.records(${q(probe.name)}, t.other);
    await records.expect(200, 'GET', '');
    t.sql(\`UPDATE tenant SET schema_version = schema_version - 1 WHERE id = '\${t.other}'\`);
    await records.expect(503, 'GET', '');
    const migrated = t.tenants('migrate');
    assert.equal(migrated.status, 0, migrated.stderr);
    await records.expect(200, 'GET', '');
  });
` : ''}
  it('come first: a tenant without one cannot be active, and is once it is there', async () => {
    const { id } = await t.platform('POST', '', { slug: \`waiting-\${randomUUID().slice(0, 8)}\`, name: 'Waiting' }, 201);
    const status = () => t.sql(\`SELECT status FROM tenant WHERE id = '\${id}'\`);
    assert.deepEqual(status(), ['provisioning']);
    await t.platform('PATCH', \`/\${id}\`, { status: 'active' }, 409);
    const provisioned = t.tenants('provision', id);
    assert.equal(provisioned.status, 0, provisioned.stderr);
    assert.deepEqual(status(), ['active']);
  });

  it('have names that the platform API keeps to itself', async () => {
    const shown = JSON.stringify(await t.platform('GET', \`/\${t.tenant}\`, undefined, 200));
    assert.ok(shown.includes(t.tenant) && !shown.includes(t.tenant.replaceAll('-', '')));
  });
});
`);
}

/** tests/generated/tenancy/tenant-placement.test.ts (hybrid tenancy, ADR 0058) */
export function serviceTenantPlacementTest(m: ProjectModel): string {
  const probe = leafEntity(m);
  return file(`${HEADER('Shared tables for most tenants and a database for some, checked in PostgreSQL itself and with the command of the operators.')}
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { capable, program } from '../support/service-database.ts';
import { startTenantService, type TenantService } from '../support/tenant-service.ts';
${probe ? `\n${CONNECT}\n` : ''}
describe('the place of a tenant', { ${needs('', [])}, timeout: 300_000 }, () => {
  let t: TenantService;
  before(async () => { t = await startTenantService(); });
  after(async () => t?.close());

  const placement = (tenant: string) => t.sql(\`SELECT placement FROM tenant WHERE id = '\${tenant}'\`)[0];
  const move = (tenant: string, to: string) => {
    const moved = t.tenants('move', tenant, to);
    assert.equal(moved.status, 0, moved.stderr);
    return JSON.parse(moved.stdout) as { rows: Record<string, number> };
  };

  it('is the shared tables at first, without a database', () => {
    assert.equal(placement(t.tenant), 'shared');
    assert.deepEqual(t.sql(\`SELECT datname FROM pg_database WHERE datname = 't_\${t.tenant.replaceAll('-', '')}'\`), []);
    assert.throws(() => t.sql(\`UPDATE tenant SET placement = 'elsewhere' WHERE id = '\${t.tenant}'\`), /ck_tenant_placement/);
  });
${probe ? moves(m, probe) : ''}
});
`);
}

function moves(m: ProjectModel, e: EntityModel): string {
  const table = `"${e.table}"`;
  return `
  const records = (tenant: string) => t.records(${q(e.name)}, tenant);
  const shared = (tenant: string) => t.sql(\`SELECT id FROM ${table} WHERE tenant_id = '\${tenant}'\`);
  const own = (tenant: string) => t.databaseOf(tenant).sql('SELECT id FROM ${table}');

  it('can be a database of its own and the shared tables again, with every record, counted and audited', async () => {
    const tenant = await t.createTenant();
    const { id } = await records(tenant).create();
    const others = await records(t.other).create();
    assert.ok(move(tenant, 'dedicated').rows[${q(e.table)}]! >= 1);
    assert.deepEqual([own(tenant), shared(tenant)], [[id], []]);
    assert.equal((await records(tenant).read(id)).id, id);
    const later = await records(tenant).create();
    assert.deepEqual([own(tenant).sort(), shared(tenant)], [[id, later.id].sort(), []], 'new records go to the database of the tenant');
    assert.match(t.tenants('move', tenant, 'dedicated').stderr, /is dedicated already/);
    assert.ok(shared(t.other).includes(others.id) && !own(tenant).includes(others.id));

    assert.deepEqual(t.databaseOf(tenant).sql(PUBLIC_CONNECT), ['0'], 'nobody else may connect');
    assert.deepEqual(t.databaseOf(tenant).sql("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = '${e.table}' AND relkind = 'r'"), ['t'], 'row-level security applies there too');
    assert.deepEqual(t.databaseOf(tenant).asService('SELECT id FROM ${table}'), []);

    move(tenant, 'shared');
    assert.deepEqual([own(tenant), shared(tenant).sort()], [[], [id, later.id].sort()]);
    assert.equal((await records(tenant).read(later.id)).id, later.id);
    assert.deepEqual(t.sql(\`SELECT count(*) FROM audit_log WHERE action = 'tenant.move' AND resource_id = '\${tenant}'\`), ['2']);
  });

  it('changes only after the transactions that were open, so a late write is not lost', async () => {
    const tenant = await t.createTenant();
    const [kept, deleted] = [await records(tenant).create(), await records(tenant).create()];
    const session = spawn(process.env['PSQL'] ?? 'psql', [t.serviceUrl, '-AtXq', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      session.stdin.write(\`BEGIN;\\nSELECT set_config('app.tenant_id', '\${tenant}', true);\\n\`);
      await once(session.stdout, 'data');
      const moving = spawn(${programCall(m, `'tenants'`, `'move'`, 'tenant', `'dedicated'`)}, { env: { ...process.env, DATABASE_URL: t.url, DATABASE_SSL: 'false' }, stdio: ['ignore', 'ignore', 'inherit'] });
      const moved = once(moving, 'exit');
      for (let n = 0; placement(tenant) !== 'moving' && n < 200; n++) await sleep(50);
      await sleep(1000);
      assert.equal(placement(tenant), 'moving', 'the move waits');
      session.stdin.end(\`DELETE FROM ${table} WHERE id = '\${deleted.id}';\\nCOMMIT;\\n\`);
      assert.deepEqual(await moved, [0, null]);
    } finally {
      session.kill();
    }
    assert.deepEqual(own(tenant), [kept.id]);
  });

  it('is known after a move that was cut off: the same move finishes it, the old place calls it off', async () => {
    const tenant = await t.createTenant();
    const { id } = await records(tenant).create();
    // What a program that died in the middle leaves: the direction in the audit log, and a tenant that is not served.
    const cutOff = async (from: string, to: string) => {
      t.sql(\`WITH held AS (UPDATE tenant SET placement = 'moving' WHERE id = '\${tenant}' RETURNING id)
        INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id)
        SELECT 'tenant.move.start', 'tenant', id::text, 'success', '{"from":"\${from}","to":"\${to}"}', id FROM held\`);
      await records(tenant).expect(503, 'GET', '');
    };
    await cutOff('shared', 'dedicated');
    move(tenant, 'shared');
    assert.deepEqual([placement(tenant), shared(tenant)], ['shared', [id]], 'called off');
    await cutOff('shared', 'dedicated');
    move(tenant, 'dedicated');
    assert.deepEqual([placement(tenant), own(tenant), shared(tenant)], ['dedicated', [id], []], 'finished');
    await cutOff('dedicated', 'shared');
    move(tenant, 'dedicated');
    assert.deepEqual([placement(tenant), own(tenant)], ['dedicated', [id]], 'called off');
    assert.equal((await records(tenant).read(id)).id, id);
  });

  it('stays what it was when a move fails', async () => {
    const tenant = await t.createTenant();
    const { id } = await records(tenant).create();
    move(tenant, 'dedicated');
    move(tenant, 'shared');
    t.databaseOf(tenant).sql('ALTER TABLE ${table} ADD CONSTRAINT refuse_all CHECK (false)');
    const failed = t.tenants('move', tenant, 'dedicated');
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /refuse_all/);
    assert.deepEqual([placement(tenant), shared(tenant)], ['shared', [id]]);
    assert.deepEqual(t.sql(\`SELECT outcome FROM audit_log WHERE action = 'tenant.move' AND resource_id = '\${tenant}' ORDER BY id DESC LIMIT 1\`), ['failure']);
    assert.equal((await records(tenant).read(id)).id, id);
  });

  it('is not used while its database is at another version than the service (503)', async () => {
    const tenant = await t.createTenant();
    move(tenant, 'dedicated');
    await records(tenant).expect(200, 'GET', '');
    t.sql(\`UPDATE tenant SET schema_version = schema_version - 1 WHERE id = '\${tenant}'\`);
    await records(tenant).expect(503, 'GET', '');
    const migrated = t.tenants('migrate');
    assert.equal(migrated.status, 0, migrated.stderr);
    await records(tenant).expect(200, 'GET', '');
  });
`;
}
