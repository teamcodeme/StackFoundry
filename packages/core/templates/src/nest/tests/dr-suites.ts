import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { tenantCollections } from '../documents/documents.js';

/**
 * Disaster recovery suites beyond the logical restore drill: point-in-time recovery on a throwaway PostgreSQL cluster,
 * and (shared tenancy) restoring one tenant without touching the others.
 */

/** tests/generated/disaster-recovery/point-in-time-recovery.test.ts */
export function pointInTimeRecoveryTest(m: ProjectModel): string {
  if (!m.dr.pointInTimeRecovery) {
    return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('point-in-time recovery', () => {", "  it.skip('disasterRecovery.backups.pointInTimeRecovery is off', () => {});", '});'));
  }
  return file(`${GENERATED_TS}
// Point-in-time recovery, end to end, with the generated scripts: a throwaway PostgreSQL cluster archives WAL, the
// backup script takes an encrypted base backup, rows are written before and after a target time, and the restore
// script rebuilds a cluster that replays WAL up to exactly that time.
// Needs PG_BIN (directory with initdb, pg_ctl, pg_basebackup and psql of one PostgreSQL version), age and a non-root user.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

const root = resolve(process.cwd(), '../..');
const dr = join(root, 'disaster-recovery');
const bin = process.env['PG_BIN'] ?? '';
const tool = (name: string) => join(bin, name);
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v "\${cmd}"\`]).status === 0;
const ready = !!bin && ['initdb', 'pg_ctl', 'pg_basebackup', 'psql'].every(t => existsSync(tool(t))) && has('age') && has('age-keygen') && process.getuid?.() !== 0;

const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer();
  s.once('error', fail);
  s.listen(0, '127.0.0.1', () => { const port = (s.address() as { port: number }).port; s.close(() => done(port)); });
});
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('point-in-time recovery (RPO ${m.dr.rpo}, RTO ${m.dr.rto})', () => {
  const work = mkdtempSync(join(tmpdir(), 'pitr-'));
  const clusters: string[] = [];
  after(() => {
    for (const dir of clusters) spawnSync(tool('pg_ctl'), ['-D', dir, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    rmSync(work, { recursive: true, force: true });
  });

  it('restores a cluster to a chosen moment from an encrypted base backup and archived WAL', { skip: ready ? false : 'needs PG_BIN with PostgreSQL server tools, age, and a non-root user', timeout: 300_000 }, async () => {
    const archive = join(work, 'wal-archive');
    const primary = join(work, 'primary');
    const restored = join(work, 'restored');
    mkdirSync(archive);
    execFileSync(tool('initdb'), ['-D', primary, '-U', 'postgres', '--auth=trust', '--no-instructions'], { stdio: 'ignore' });
    const port = await freePort();
    appendFileSync(join(primary, 'postgresql.conf'), [
      "listen_addresses = '127.0.0.1'", \`port = \${port}\`, \`unix_socket_directories = '\${work}'\`,
      'wal_level = replica', 'archive_mode = on', \`archive_command = 'test ! -f \${archive}/%f && cp %p \${archive}/%f'\`, 'max_wal_senders = 4', '',
    ].join('\\n'));
    execFileSync(tool('pg_ctl'), ['-D', primary, '-l', join(work, 'primary.log'), '-w', 'start'], { stdio: 'ignore' });
    clusters.push(primary);
    const url = \`postgres://postgres@127.0.0.1:\${port}/postgres\`;
    const sql = (target: string, query: string) => execFileSync(tool('psql'), [target, '-AtX', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();

    sql(url, 'CREATE TABLE pitr_probe (id int PRIMARY KEY, label text NOT NULL)');
    sql(url, "INSERT INTO pitr_probe VALUES (1, 'before-base-backup')");

    const key = join(work, 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const backupEnv = { ...process.env, DATABASE_URL: url, BACKUP_MODE: 'base', BACKUP_DIR: join(work, 'backups'), BACKUP_AGE_RECIPIENT: recipient, BACKUP_REQUIRE_OFFSITE: 'false', PG_BASEBACKUP: tool('pg_basebackup') };
    const backup = spawnSync('bash', [join(dr, 'backup/backup.generated.sh')], { env: backupEnv, encoding: 'utf8' });
    assert.equal(backup.status, 0, backup.stderr);
    const baseBackup = join(work, 'backups', readdirSync(join(work, 'backups')).filter(f => f.endsWith('.age')).sort().pop()!);
    assert.notEqual(readFileSync(baseBackup).subarray(0, 5).toString(), 'PGDMP');

    sql(url, "INSERT INTO pitr_probe VALUES (2, 'after-base-backup')");
    await sleep(1100);
    const target = sql(url, 'SELECT now()::text');
    await sleep(1100);
    sql(url, "INSERT INTO pitr_probe VALUES (3, 'after-target-time')");
    const lastWal = sql(url, 'SELECT pg_walfile_name(pg_switch_wal())');
    for (let i = 0; i < 60 && !existsSync(join(archive, lastWal)); i++) await sleep(500);
    assert.ok(existsSync(join(archive, lastWal)), 'WAL was not archived');
    execFileSync(tool('pg_ctl'), ['-D', primary, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });

    const started = Date.now();
    const restore = spawnSync('bash', [join(dr, 'restore/restore-full.generated.sh'), baseBackup, restored, target], {
      env: { ...process.env, BACKUP_AGE_IDENTITY: key, WAL_ARCHIVE_DIR: archive }, encoding: 'utf8',
    });
    assert.equal(restore.status, 0, restore.stderr);
    const port2 = await freePort();
    appendFileSync(join(restored, 'postgresql.auto.conf'), \`port = \${port2}\\narchive_mode = off\\n\`);
    execFileSync(tool('pg_ctl'), ['-D', restored, '-l', join(work, 'restored.log'), '-w', '-t', '240', 'start'], { stdio: 'ignore' });
    clusters.push(restored);
    const url2 = \`postgres://postgres@127.0.0.1:\${port2}/postgres\`;
    for (let i = 0; i < 240 && sql(url2, 'SELECT pg_is_in_recovery()') === 't'; i++) await sleep(500);
    assert.equal(sql(url2, 'SELECT pg_is_in_recovery()'), 'f', 'the restored cluster must promote at the target time');
    const restoreSeconds = (Date.now() - started) / 1000;

    assert.deepEqual(sql(url2, 'SELECT string_agg(label, \\',\\' ORDER BY id) FROM pitr_probe').split(','), ['before-base-backup', 'after-base-backup']);
    assert.ok(restoreSeconds <= ${m.dr.rtoMinutes * 60}, \`restore took \${restoreSeconds}s, RTO is ${m.dr.rtoMinutes * 60}s\`);
  });
});
`);
}

/** A tenant-owned entity no other entity points at (safe to delete over REST in a test). */
export function leafEntity(m: ProjectModel): EntityModel | undefined {
  const referenced = new Set(m.entities.flatMap(e => e.relations.filter(r => r.joinColumn || r.joinTable).map(r => r.target)));
  return m.entities.find(e => e.scope === 'tenant' && !e.exampleBlocker && e.actions.includes('create') && e.actions.includes('delete') && !referenced.has(e.name));
}

/** tests/generated/disaster-recovery/tenant-restore.test.ts (shared and schema tenancy) */
export function tenantRestoreTest(m: ProjectModel): string {
  const e = leafEntity(m);
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('tenant restore', () => {", "  it.skip('no tenant-owned leaf entity with a valid example to probe with', () => {});", '});'));
  const base = `/api/${e.resource}`;
  return file(`${GENERATED_TS}
// Restores ONE tenant from an encrypted logical backup with restore-tenant.generated.sh and proves that the other
// tenant's later changes survive. Needs age, PostgreSQL client tools matching the server, and a DATABASE_URL owner
// role with CREATEDB and CREATEROLE.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { startTestApp, type TestApp } from '../support/test-app.js';
import { ${e.camel}Body, insert${e.name}, setFixtureTenant } from '../support/fixtures.generated.js';

const adminUrl = process.env['DATABASE_URL'] ?? '';
const dr = join(resolve(process.cwd(), '../..'), 'disaster-recovery');
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v "\${cmd}"\`]).status === 0;
const ready = !!adminUrl && ['age', 'age-keygen', process.env['PG_DUMP'] ?? 'pg_dump', process.env['PG_RESTORE'] ?? 'pg_restore', process.env['PSQL'] ?? 'psql'].every(has);

describe('tenant restore', () => {
  const work = mkdtempSync(join(tmpdir(), 'tenant-restore-'));
  let t: TestApp | undefined;
  const key = join(work, 'key.txt');
  /** An encrypted logical backup of everything; returns its path. */
  const takeBackup = (): string => {
    if (!existsSync(key)) execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const dir = mkdtempSync(join(work, 'backups-'));
    const backup = spawnSync('bash', [join(dr, 'backup/backup.generated.sh')], {
      env: { ...process.env, DATABASE_URL: adminUrl, BACKUP_DIR: dir, BACKUP_AGE_RECIPIENT: recipient, BACKUP_REQUIRE_OFFSITE: 'false' }, encoding: 'utf8',
    });
    assert.equal(backup.status, 0, backup.stderr);
    return join(dir, readdirSync(dir).find(f => f.endsWith('.age'))!);
  };
  const restoreTenant = (backup: string, tenant: string, env: Record<string, string> = { RESTORE_CONFIRM: tenant }) =>
    spawnSync('bash', [join(dr, 'restore/restore-tenant.generated.sh'), backup, tenant, adminUrl], { env: { ...process.env, BACKUP_AGE_IDENTITY: key, ...env }, encoding: 'utf8' });
  after(async () => { await t?.close(); rmSync(work, { recursive: true, force: true }); });

  it('brings back one tenant and leaves the other tenants as they are', { skip: ready ? false : 'needs age, PostgreSQL client tools and DATABASE_URL' }, async () => {
    t = await startTestApp();
    await t.reset();
    const a = t.tenantId;
    const b = await t.createTenant();
    const a1 = await insert${e.name}(t.dataSource);
    const a2 = await insert${e.name}(t.dataSource);
    setFixtureTenant(b);
    const b1 = await insert${e.name}(t.dataSource);
    setFixtureTenant(a);

    const file = takeBackup();

    // The incident: tenant A loses a record and gains a bad one; tenant B keeps working meanwhile.
    const adminA = await t.admin();
    assert.equal((await t.request('DELETE', \`${base}/\${a1.id}\`, { token: adminA })).status, 204);
    const bad = await t.request('POST', ${q(base)}, { token: adminA, body: await ${e.camel}Body(t.dataSource) });
    assert.equal(bad.status, 201, JSON.stringify(bad.body));
    setFixtureTenant(b);
    const bodyB = await ${e.camel}Body(t.dataSource);
    setFixtureTenant(a);
    const adminB = await t.token(['ROLE_ADMIN'], { member: b });
    const b2 = await t.request('POST', ${q(base)}, { token: adminB, tenant: b, body: bodyB });
    assert.equal(b2.status, 201, JSON.stringify(b2.body));

    assert.notEqual(restoreTenant(file, a, {}).status, 0, 'RESTORE_CONFIRM is required');
    const restore = restoreTenant(file, a);
    assert.equal(restore.status, 0, restore.stderr);

    const ids = async (tenant: string) => {
${m.tenancy.mode === 'database'
    ? `      const rows: { id: unknown }[] = await (await t!.tenantDataSource(tenant, { fresh: true })).query('SELECT id FROM "${e.table}"');`
    : m.tenancy.mode === 'schema'
    ? `      const rows: { id: unknown }[] = await t!.dataSource.query(\`SELECT id FROM "t_\${tenant.replace(/-/g, '')}"."${e.table}"\`);`
    : `      const rows: { id: unknown }[] = await t!.dataSource.query(${q(`SELECT id FROM "${e.table}" WHERE tenant_id = $1`)}, [tenant]);`}
      return rows.map(r => String(r.id)).sort();
    };
    assert.deepEqual(await ids(a), [a1.id, a2.id].map(String).sort(), 'tenant A is back to the backup');
    assert.deepEqual(await ids(b), [b1.id, b2.body.id].map(String).sort(), 'tenant B kept its later changes');
    const audit = await t.dataSource.query("SELECT tenant_id FROM audit_log WHERE action = 'dr.tenant_restore' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(audit, [{ tenant_id: a }]);
    const user = await t.user();
    assert.equal((await t.request('GET', \`${base}/\${a1.id}\`, { token: user })).status, 200, 'the API serves the restored record');
  });${m.tenancy.mode === 'hybrid' ? hybridRestoreCases(e, base) : ''}
});
`);
}

/** Hybrid tenancy (ADR 0058): the rows come from where they were in the backup and go to where the tenant is now. */
function hybridRestoreCases(e: EntityModel, base: string): string {
  return `

  it('restores a tenant to its placement of today, wherever its rows were when the backup was taken', { skip: ready ? false : 'needs age, PostgreSQL client tools and DATABASE_URL' }, async () => {
    t ??= await startTestApp();
    const app = t;
    await app.reset();
    const inPool = app.tenantId;
    const own = await app.createTenant();
    const movedOut = await app.createTenant();
    const movedIn = await app.createTenant();
    /** The ids in the pool (row-level security does not bind a superuser, so the statement names the tenant). */
    const poolIds = async (tenant: string) => ((await app.dataSource.query('SELECT id FROM "${e.table}" WHERE tenant_id = $1', [tenant])) as { id: string }[]).map(r => r.id).sort();
    const ownIds = async (tenant: string) => ((await (await app.tenantDataSource(tenant)).query('SELECT id FROM "${e.table}"')) as { id: string }[]).map(r => r.id).sort();
    const insertFor = async (tenant: string, at: typeof app.dataSource) => {
      setFixtureTenant(tenant);
      try { return (await insert${e.name}(at)).id; } finally { setFixtureTenant(inPool); }
    };
    const viaApi = async (tenant: string) => {
      const list = await app.request('GET', '${base}?size=100', { token: await app.token(['ROLE_ADMIN'], { member: tenant }), tenant });
      assert.equal(list.status, 200, JSON.stringify(list.body));
      return (list.body.items as { id: string }[]).map(r => r.id).sort();
    };
    await app.dedicateTenant(own);
    await app.dedicateTenant(movedIn);
    const kept = {
      own: await insertFor(own, await app.tenantDataSource(own)),
      movedOut: await insertFor(movedOut, app.dataSource),
      movedIn: await insertFor(movedIn, await app.tenantDataSource(movedIn)),
    };
    const file = takeBackup();

    // After the backup two tenants move, and everybody gets a record that the restore must take away again.
    await app.moveTenant(movedOut, 'dedicated');
    await app.moveTenant(movedIn, 'shared');
    const later = {
      own: await insertFor(own, await app.tenantDataSource(own)),
      movedOut: await insertFor(movedOut, await app.tenantDataSource(movedOut)),
      movedIn: await insertFor(movedIn, app.dataSource),
    };
    const other = await insertFor(inPool, app.dataSource);

    for (const [tenant, name] of [[own, 'own'], [movedOut, 'movedOut'], [movedIn, 'movedIn']] as const) {
      assert.deepEqual(await viaApi(tenant), [kept[name], later[name]].sort(), name);
      const restore = restoreTenant(file, tenant);
      assert.equal(restore.status, 0, restore.stderr);
      assert.deepEqual(await viaApi(tenant), [kept[name]], name + ' is back to the backup');
    }
    // Every row is in one place only, and nobody else lost anything.
    assert.deepEqual([await ownIds(own), await poolIds(own)], [[kept.own], []]);
    assert.deepEqual([await ownIds(movedOut), await poolIds(movedOut)], [[kept.movedOut], []]);
    assert.deepEqual([await ownIds(movedIn), await poolIds(movedIn)], [[], [kept.movedIn]]);
    assert.deepEqual(await poolIds(inPool), [other]);
    const places: { id: string; placement: string }[] = await app.dataSource.query('SELECT id, placement FROM tenant WHERE id = ANY($1)', [[own, movedOut, movedIn]]);
    assert.deepEqual(Object.fromEntries(places.map(p => [p.id, p.placement])), { [own]: 'dedicated', [movedOut]: 'dedicated', [movedIn]: 'shared' });

    // Not while the tenant moves, and not next to a move of anybody.
    await app.dataSource.query("UPDATE tenant SET placement = 'moving' WHERE id = $1", [own]);
    const moving = restoreTenant(file, own);
    await app.dataSource.query("UPDATE tenant SET placement = 'dedicated' WHERE id = $1", [own]);
    assert.match(moving.stderr, /is being moved/);
    const runner = app.dataSource.createQueryRunner();
    try {
      await runner.query("SELECT pg_advisory_lock(hashtext('stackfoundry:tenant-databases'))");
      assert.match(restoreTenant(file, own).stderr, /a tenant move, provisioning or migration is running/);
    } finally {
      await runner.query("SELECT pg_advisory_unlock(hashtext('stackfoundry:tenant-databases'))");
      await runner.release();
    }
  });`;
}

/** What the rollback suite needs to know about the way a language migrates. */
interface RollbackParts { readonly imports: string; readonly admin: string; readonly test: string; readonly count: string }

const TYPEORM_ROLLBACK: RollbackParts = {
  imports: `import { DataSource } from 'typeorm';
import { MIGRATIONS } from '../../../apps/api/src/database/migrations/index.generated.js';
`,
  admin: `  const admin = async (sql: string) => {
    const ds = new DataSource({ type: 'postgres', url: url!, ssl: false });
    await ds.initialize();
    try { await ds.query(sql); } finally { await ds.destroy(); }
  };
`,
  test: `  const objects = (ds: DataSource) => ds.query(\`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'S', 'p') AND c.relname NOT IN ('migrations', 'migrations_id_seq') ORDER BY 1\`) as Promise<{ relname: string }[]>;

  it('runs every migration, reverts every one with down(), and runs them again', { skip: url ? false : 'needs DATABASE_URL (CREATEDB)' }, async () => {
    const ds = new DataSource({ type: 'postgres', url: await scratch('down'), ssl: false, migrations: MIGRATIONS, migrationsTransactionMode: 'each' });
    await ds.initialize();
    try {
      assert.equal((await ds.runMigrations({ transaction: 'each' })).length, MIGRATIONS.length);
      assert.ok((await objects(ds)).length > 0);
      for (let i = 0; i < MIGRATIONS.length; i++) await ds.undoLastMigration({ transaction: 'each' });
      assert.deepEqual(await objects(ds), [], 'down() of every migration must remove what up() created');
      const types = await ds.query(\`SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e'\`) as unknown[];
      assert.deepEqual(types, [], 'enum types are removed too');
      assert.equal((await ds.runMigrations({ transaction: 'each' })).length, MIGRATIONS.length, 'up() works again after down()');
    } finally { await ds.destroy(); }
  });

`,
  count: 'MIGRATIONS.length',
};

/** A service that is one program: the suite runs its migrate command and looks at the database with psql. */
function programRollback(m: ProjectModel): RollbackParts {
  const [command, ...before] = [...(stackOf(m).launcher ?? []).map(word => `'${word}'`), 'program'];
  return {
    imports: '',
    admin: `  const program = join(root, '${stackOf(m).migrateProgram}');
  const migrations = readdirSync(join(root, '${stackOf(m).migrationsDir}')).filter(f => f.endsWith('.sql')).length;
  const query = (target: string, sql: string) => execFileSync(psql, [target, '-AtXq', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
  const admin = async (sql: string) => { query(url!, sql); };
`,
    test: `  const objects = (target: string) => query(target, "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'S', 'p') AND c.relname NOT IN ('migrations', 'migrations_id_seq') ORDER BY 1");

  it('runs every migration, reverts every one, and runs them again', { skip: url && has(psql) && existsSync(program) ? false : 'needs DATABASE_URL (CREATEDB), psql and a built API (npm run build)' }, async () => {
    const target = await scratch('down');
    const migrate = (...args: string[]) => execFileSync(${command}, [${[...before, `'migrate'`].join(', ')}, ...args], { env: { ...process.env, DATABASE_URL: target, DATABASE_SSL: 'false' }, stdio: 'pipe' });
    const applied = () => query(target, 'SELECT count(*) FROM migrations');
    migrate();
    assert.equal(applied(), String(migrations));
    assert.notEqual(objects(target), '');
    migrate('--revert', String(migrations));
    assert.equal(objects(target), '', 'the way back of every migration must remove what it created');
    assert.equal(query(target, "SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e'"), '', 'enum types are removed too');
    migrate();
    assert.equal(applied(), String(migrations), 'the migrations run again after that');
  });

`,
    count: 'migrations',
  };
}

/** tests/generated/disaster-recovery/migration-rollback.test.ts */
export function migrationRollbackTest(m: ProjectModel): string {
  const parts = stackOf(m).language === 'nodejs' ? TYPEORM_ROLLBACK : programRollback(m);
  return file(`${GENERATED_TS}
// Tested rollback (P3): every migration's down() works, and safe-migrate takes a verified backup before migrating
// and leaves the database unchanged when a migration fails. Runs against throwaway databases created next to
// DATABASE_URL (needs CREATEDB); safe-migrate also needs age, the PostgreSQL client tools and a built API.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
${parts.imports}
const root = resolve(process.cwd(), '../..');
const dr = join(root, 'disaster-recovery');
const url = process.env['DATABASE_URL'];
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v "\${cmd}"\`]).status === 0;
const psql = process.env['PSQL'] ?? 'psql';
const at = (base: string, db: string) => { const u = new URL(base); u.pathname = '/' + db; return u.toString(); };

describe('migration rollback (${m.name})', () => {
  const work = mkdtempSync(join(tmpdir(), 'migrate-'));
  const dbs: string[] = [];
${parts.admin}  const scratch = async (tag: string) => {
    const name = \`migrate_\${tag}_\${process.pid}_\${dbs.length}\`;
    await admin(\`CREATE DATABASE "\${name}"\`);
    dbs.push(name);
    return at(url!, name);
  };
  after(async () => {
    if (url) for (const db of dbs) await admin(\`DROP DATABASE IF EXISTS "\${db}" WITH (FORCE)\`);
    rmSync(work, { recursive: true, force: true });
  });
${parts.test}  const tools = ['age', 'age-keygen', process.env['PG_DUMP'] ?? 'pg_dump', process.env['PG_RESTORE'] ?? 'pg_restore', psql].every(has) && existsSync(join(root, '${stackOf(m).migrateProgram}'));
  it('safe-migrate verifies a backup first, and a failing migration changes nothing', { skip: url && tools ? false : 'needs DATABASE_URL, age, PostgreSQL client tools and a built API (npm run build)', timeout: 180_000 }, async () => {
    const key = join(work, 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const env = (target: string, verify: string, backups: string) => ({ ...process.env, DATABASE_URL: target, DATABASE_SSL: 'false', MIGRATION_VERIFY_DATABASE_URL: verify, BACKUP_DIR: backups, BACKUP_AGE_RECIPIENT: recipient, BACKUP_AGE_IDENTITY: key, BACKUP_REQUIRE_OFFSITE: 'false' });

    const ok = await scratch('ok');
    const run = spawnSync('bash', [join(dr, 'migrations/safe-migrate.generated.sh')], { env: env(ok, await scratch('verify'), join(work, 'ok')), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /backup verified by restore/);
    const reports = readdirSync(join(work, 'ok')).filter(f => f.endsWith('.migration.json'));
    assert.equal(reports.length, 1);
    assert.equal(JSON.parse(readFileSync(join(work, 'ok', reports[0]!), 'utf8')).outcome, 'applied');
    assert.equal(execFileSync(psql, [ok, '-AtX', '-c', 'SELECT count(*) FROM migrations'], { encoding: 'utf8' }).trim(), String(${parts.count}));
    const again = spawnSync('bash', [join(dr, 'migrations/safe-migrate.generated.sh')], { env: env(ok, await scratch('verify'), join(work, 'ok')), encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stderr, /no pending migrations/);

    // A table in the way makes the first migration fail: nothing may change, and the backup stays.
    const bad = await scratch('fail');
    execFileSync(psql, [bad, '-AtX', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE TABLE audit_log (keep_me int); INSERT INTO audit_log VALUES (42)']);
    const failed = spawnSync('bash', [join(dr, 'migrations/safe-migrate.generated.sh')], { env: env(bad, await scratch('verify'), join(work, 'fail')), encoding: 'utf8' });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /migration failed/);
    assert.equal(execFileSync(psql, [bad, '-AtX', '-c', 'SELECT keep_me FROM audit_log'], { encoding: 'utf8' }).trim(), '42');
    assert.equal(execFileSync(psql, [bad, '-AtX', '-c', "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations'"], { encoding: 'utf8' }).trim(), '1');
    const failure = readdirSync(join(work, 'fail')).find(f => f.endsWith('.migration.json'))!;
    assert.equal(JSON.parse(readFileSync(join(work, 'fail', failure), 'utf8')).outcome, 'failed');
    assert.ok(readdirSync(join(work, 'fail')).some(f => f.endsWith('.age')), 'the pre-migration backup is kept');
  });
});
`);
}

/** tests/generated/disaster-recovery/tenant-export.test.ts — one tenant's export holds its rows and nobody else's. */
export function tenantExportTest(m: ProjectModel): string {
  const e = leafEntity(m);
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('tenant export', () => {", "  it.skip('no tenant-owned leaf entity with a valid example to probe with', () => {});", '});'));
  return file(`${GENERATED_TS}
// Exports ONE tenant with export-tenant.generated.sh, decrypts the archive and checks that it holds exactly that
// tenant's rows, its members and a manifest with matching counts. Needs age, tar and psql.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { startTestApp, type TestApp } from '../support/test-app.js';
import { insert${e.name}, setFixtureTenant } from '../support/fixtures.generated.js';

const adminUrl = process.env['DATABASE_URL'] ?? '';
const dr = join(resolve(process.cwd(), '../..'), 'disaster-recovery');
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v "\${cmd}"\`]).status === 0;
const ready = !!adminUrl && ['age', 'age-keygen', 'tar', process.env['PSQL'] ?? 'psql'].every(has);

describe('tenant export', () => {
  const work = mkdtempSync(join(tmpdir(), 'tenant-export-'));
  let t: TestApp | undefined;
  after(async () => { await t?.close(); rmSync(work, { recursive: true, force: true }); });

  it('exports one tenant as encrypted JSON Lines, without other tenants\\' rows', { skip: ready ? false : 'needs age, tar, psql and DATABASE_URL' }, async () => {
    t = await startTestApp();
    await t.reset();
    const a = t.tenantId;
    const b = await t.createTenant();
    const a1 = await insert${e.name}(t.dataSource);
    const a2 = await insert${e.name}(t.dataSource);
    setFixtureTenant(b);
    const b1 = await insert${e.name}(t.dataSource);
    setFixtureTenant(a);
    await t.token(['ROLE_USER'], { sub: 'export-member-' + a.slice(0, 8) });

    const key = join(work, 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const refused = spawnSync('bash', [join(dr, 'export/export-tenant.generated.sh'), a, adminUrl], { env: { ...process.env, EXPORT_DIR: join(work, 'out') }, encoding: 'utf8' });
    assert.notEqual(refused.status, 0, 'an export is always encrypted');
    const run = spawnSync('bash', [join(dr, 'export/export-tenant.generated.sh'), a, adminUrl], {
      env: { ...process.env, EXPORT_DIR: join(work, 'out'), EXPORT_AGE_RECIPIENT: recipient }, encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const archive = run.stdout.trim().split('\\n').pop()!;
    const manifest = JSON.parse(readFileSync(archive.replace(/\\.tar\\.age$/, '.json'), 'utf8'));
    assert.equal(manifest.tenant, a);
    assert.equal(manifest.sha256, execFileSync('sha256sum', [archive], { encoding: 'utf8' }).split(' ')[0]);

    const plain = join(work, 'plain');
    execFileSync('bash', ['-c', 'mkdir -p "$2" && age --decrypt --identity "$1" "$3" | tar -C "$2" -xf -', '_', key, plain, archive]);
    const rows = (table: string) => readFileSync(join(plain, table + '.jsonl'), 'utf8').split('\\n').filter(Boolean).map(l => JSON.parse(l) as { id: string });
    const ids = rows(${q(e.table)}).map(r => String(r.id)).sort();
    assert.deepEqual(ids, [a1.id, a2.id].map(String).sort(), 'exactly the tenant\\'s rows');
    assert.ok(!ids.includes(String(b1.id)), 'no row of another tenant');
    assert.equal(manifest.rowCounts[${q(e.table)}], 2);${tenantCollections(m).length ? `
    // Document entities (ADR 0044): the tenant's documents travel in the same archive.
    for (const c of ${JSON.stringify(tenantCollections(m))}) {
      assert.equal(typeof manifest.documentCounts[c], 'number', c);
      assert.equal(readFileSync(join(plain, 'documents', c + '.jsonl'), 'utf8').split('\\n').filter(Boolean).length, manifest.documentCounts[c]);
    }` : ''}
    assert.equal(JSON.parse(readFileSync(join(plain, 'tenant.json'), 'utf8')).id, a);
    assert.ok(readFileSync(join(plain, 'members.jsonl'), 'utf8').includes('export-member-'));
    const audit = await t.dataSource.query("SELECT tenant_id FROM audit_log WHERE action = 'dr.tenant_export' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(audit, [{ tenant_id: a }]);${m.tenancy.mode === 'hybrid' ? `

    // The same rows when the tenant has a database of its own (ADR 0058).
    await t.dedicateTenant(a);
    const own = spawnSync('bash', [join(dr, 'export/export-tenant.generated.sh'), a, adminUrl], {
      env: { ...process.env, EXPORT_DIR: join(work, 'own'), EXPORT_AGE_RECIPIENT: recipient }, encoding: 'utf8',
    });
    assert.equal(own.status, 0, own.stderr);
    assert.deepEqual(JSON.parse(readFileSync(own.stdout.trim().split('\\n').pop()!.replace(/\\.tar\\.age$/, '.json'), 'utf8')).rowCounts, manifest.rowCounts);` : ''}
  });
});
`);
}
