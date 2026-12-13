import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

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
function leafEntity(m: ProjectModel): EntityModel | undefined {
  const referenced = new Set(m.entities.flatMap(e => e.relations.filter(r => r.joinColumn || r.joinTable).map(r => r.target)));
  return m.entities.find(e => e.scope === 'tenant' && !e.exampleBlocker && e.actions.includes('create') && e.actions.includes('delete') && !referenced.has(e.name));
}

/** tests/generated/disaster-recovery/tenant-restore.test.ts (shared tenancy) */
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
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

    const key = join(work, 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const backup = spawnSync('bash', [join(dr, 'backup/backup.generated.sh')], {
      env: { ...process.env, DATABASE_URL: adminUrl, BACKUP_DIR: join(work, 'backups'), BACKUP_AGE_RECIPIENT: recipient, BACKUP_REQUIRE_OFFSITE: 'false' }, encoding: 'utf8',
    });
    assert.equal(backup.status, 0, backup.stderr);
    const file = join(work, 'backups', readdirSync(join(work, 'backups')).filter(f => f.endsWith('.age')).sort().pop()!);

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

    const refused = spawnSync('bash', [join(dr, 'restore/restore-tenant.generated.sh'), file, a, adminUrl], { env: { ...process.env, BACKUP_AGE_IDENTITY: key }, encoding: 'utf8' });
    assert.notEqual(refused.status, 0, 'RESTORE_CONFIRM is required');
    const restore = spawnSync('bash', [join(dr, 'restore/restore-tenant.generated.sh'), file, a, adminUrl], {
      env: { ...process.env, BACKUP_AGE_IDENTITY: key, RESTORE_CONFIRM: a }, encoding: 'utf8',
    });
    assert.equal(restore.status, 0, restore.stderr);

    const ids = async (tenant: string) => {
      const rows: { id: unknown }[] = await t!.dataSource.query(${q(`SELECT id FROM "${e.table}" WHERE tenant_id = $1`)}, [tenant]);
      return rows.map(r => String(r.id)).sort();
    };
    assert.deepEqual(await ids(a), [a1.id, a2.id].map(String).sort(), 'tenant A is back to the backup');
    assert.deepEqual(await ids(b), [b1.id, b2.body.id].map(String).sort(), 'tenant B kept its later changes');
    const audit = await t.dataSource.query("SELECT tenant_id FROM audit_log WHERE action = 'dr.tenant_restore' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(audit, [{ tenant_id: a }]);
    const user = await t.user();
    assert.equal((await t.request('GET', \`${base}/\${a1.id}\`, { token: user })).status, 200, 'the API serves the restored record');
  });
});
`);
}
