/**
 * Standby databases (P5, ADR 0030). disasterRecovery.standby `warm` keeps a streaming replica that accepts no
 * queries; `hot` keeps one that also serves read-only queries. Both use a physical replication slot on the primary
 * (bounded by max_slot_wal_keep_size), a dedicated REPLICATION role and scram-sha-256. The status script measures the
 * replication lag against the RPO; the promote script turns the standby into the primary and says what to repoint.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { runbook } from './docs.js';

export const STANDBY_SLOT = 'standby_1';
export const hasStandby = (m: ProjectModel): boolean => m.dr.standby === 'warm' || m.dr.standby === 'hot';

/**
 * Server settings of the database (`-c` flags in compose). The standby runs with the same ones, because pg_basebackup
 * does not copy command-line settings: after a promotion it must archive WAL and log connections like the old primary.
 */
export function postgresSettings(m: ProjectModel): string[] {
  return [
    'password_encryption=scram-sha-256',
    'log_connections=on',
    ...(m.dr.pointInTimeRecovery || hasStandby(m) ? ['wal_level=replica'] : []),
    ...(m.dr.pointInTimeRecovery ? [
      'archive_mode=on',
      'archive_command=test ! -f /wal-archive/%f && cp %p /wal-archive/%f',
      `archive_timeout=${Math.min(300, m.dr.rpoMinutes * 60)}`,
    ] : []),
    ...(hasStandby(m) ? ['max_wal_senders=5', 'max_slot_wal_keep_size=4GB', 'wal_keep_size=256MB'] : []),
  ];
}

/**
 * infrastructure/docker/postgres-standby-init.generated.sh — the replication role, its pg_hba rule and the slot.
 * Idempotent: it runs on the first start of a new volume, and by hand on an existing database (failover.md).
 */
export function standbyInit(m: ProjectModel): string {
  if (!hasStandby(m)) {
    return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# No standby is configured (disasterRecovery.standby: none): nothing to set up.
exit 0
`);
  }
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Standby (disasterRecovery.standby: ${m.dr.standby}): a replication-only role, a pg_hba rule that allows it only for
# replication, and the slot ${STANDBY_SLOT}. Safe to run again. On a database created before the standby was configured:
#   docker compose -f infrastructure/docker/compose.generated.yaml exec -T postgres bash /docker-entrypoint-initdb.d/20-standby.sh
#   docker compose -f infrastructure/docker/compose.generated.yaml up -d postgres   # restart: wal settings changed
set -euo pipefail
: "\${REPLICATION_PASSWORD:?REPLICATION_PASSWORD must be set (disasterRecovery.standby is ${m.dr.standby})}"
psql -qAtX -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v replication_password="$REPLICATION_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE replicator LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'replication_password')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replicator') \\gexec
SELECT format('ALTER ROLE replicator LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'replication_password') \\gexec
SELECT pg_create_physical_replication_slot('${STANDBY_SLOT}') WHERE NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '${STANDBY_SLOT}');
SQL
hba="$(psql -AtX --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c 'SHOW hba_file')"
rule='host replication replicator all scram-sha-256'
grep -qxF "$rule" "$hba" || printf '%s\\n' "$rule" >> "$hba"
psql -AtqX --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c 'SELECT pg_reload_conf()' >/dev/null
`);
}

/** The standby service of the compose file. */
export function standbyCompose(m: ProjectModel): string | undefined {
  if (!hasStandby(m)) return undefined;
  return lines(
    '  postgres-standby:',
    `    # ${m.dr.standby === 'hot' ? 'Hot' : 'Warm'} standby (disasterRecovery.standby): streams WAL from postgres through slot ${STANDBY_SLOT}.`,
    '    # Run it on another host or zone in production. Promote with disaster-recovery/standby/promote-standby.generated.sh.',
    '    image: postgres:17-alpine',
    '    restart: unless-stopped',
    '    user: postgres',
    '    environment:',
    '      REPLICATION_PASSWORD: ${REPLICATION_PASSWORD:?set REPLICATION_PASSWORD}',
    '    entrypoint: [sh, -ec]',
    '    command:',
    '      - |',
    '        if [ ! -s "$$PGDATA/PG_VERSION" ]; then',
    '          until pg_isready -q -h postgres -U replicator -d postgres; do sleep 2; done',
    `          PGPASSWORD="$$REPLICATION_PASSWORD" pg_basebackup -h postgres -U replicator -D "$$PGDATA" -X stream -S ${STANDBY_SLOT} --checkpoint=fast`,
    '          touch "$$PGDATA/standby.signal"',
    '          chmod 0700 "$$PGDATA"',
    '        fi',
    '        # The connection settings live in the data directory (0600), not in the process arguments.',
    `        printf "primary_conninfo = 'host=postgres user=replicator password=%s application_name=${STANDBY_SLOT}'\\nprimary_slot_name = '${STANDBY_SLOT}'\\n" "$$REPLICATION_PASSWORD" > "$$PGDATA/standby.conf"`,
    '        grep -q "include_if_exists = \'standby.conf\'" "$$PGDATA/postgresql.auto.conf" 2>/dev/null || echo "include_if_exists = \'standby.conf\'" >> "$$PGDATA/postgresql.auto.conf"',
    '        # The same server settings as the primary (archiving included), so a promoted standby behaves like it.',
    `        exec postgres ${postgresSettings(m).map(setting => `-c '${setting}'`).join(' ')} -c hot_standby=${m.dr.standby === 'hot' ? 'on' : 'off'}`,
    '    volumes:',
    '      - pgdata-standby:/var/lib/postgresql/data',
    ...(m.dr.pointInTimeRecovery ? ['      # After a promotion it archives into the same WAL archive as the old primary (nothing is archived before).', '      # A standby on another host needs its own archive directory, owned by postgres (uid 70).', '      - wal-archive:/wal-archive'] : []),
    '    depends_on:',
    '      postgres:',
    '        condition: service_healthy',
    '    healthcheck:',
    m.dr.standby === 'hot'
      ? '      test: [CMD-SHELL, pg_isready -q -h 127.0.0.1 -d postgres]'
      : '      # A warm standby refuses connections by design (pg_isready exit 1); only "no response" (2) is unhealthy.\n      test: [CMD-SHELL, "pg_isready -q -h 127.0.0.1 -d postgres; [ $$? -ne 2 ]"]',
    '      interval: 10s',
    '      timeout: 3s',
    '      retries: 30',
    '    security_opt:',
    '      - no-new-privileges:true',
    '',
  );
}

/** disaster-recovery/standby/standby-status.generated.sh — lag against the RPO, from the primary. */
export function standbyStatusScript(m: ProjectModel): string {
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Replication status of the ${m.dr.standby} standby, read on the primary. Exits 1 when the standby is missing or its lag is
# above the RPO (${m.dr.rpo}), so it can run as a monitoring check. Prints one JSON line.
# Env: PRIMARY_DATABASE_URL (a role that can read pg_stat_replication, e.g. the owner), PSQL.
set -euo pipefail
PSQL="\${PSQL:-psql}"
${hasStandby(m) ? `RPO_SECONDS=${m.dr.rpoMinutes * 60}
: "\${PRIMARY_DATABASE_URL:?PRIMARY_DATABASE_URL is required}"
row="$("$PSQL" "$PRIMARY_DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -F ' ' -c "SELECT s.state, COALESCE(EXTRACT(EPOCH FROM s.replay_lag), 0)::numeric(12,3), pg_wal_lsn_diff(pg_current_wal_lsn(), s.replay_lsn) FROM pg_stat_replication s WHERE s.application_name = '${STANDBY_SLOT}'")"
if [ -z "$row" ]; then
  printf '{"standby":"${m.dr.standby}","state":"missing","ok":false}\\n'
  echo "No standby is streaming through slot ${STANDBY_SLOT}. New setup on an existing database: see disaster-recovery/runbooks/failover.md." >&2
  exit 1
fi
read -r state lag bytes <<<"$row"
ok=true
[ "$state" = streaming ] || ok=false
awk -v l="$lag" -v r="$RPO_SECONDS" 'BEGIN { exit !(l <= r) }' || ok=false
printf '{"standby":"${m.dr.standby}","state":"%s","lagSeconds":%s,"lagBytes":%s,"rpoSeconds":%s,"ok":%s}\\n' "$state" "$lag" "$bytes" "$RPO_SECONDS" "$ok"
[ "$ok" = true ]` : `printf '{"standby":"none","ok":true}\\n'
echo "No standby is configured (disasterRecovery.standby: none). Recovery is from backups: see disaster-recovery/runbooks/full-restore.md." >&2`}
`);
}

/** disaster-recovery/standby/promote-standby.generated.sh — failover. */
export function promoteStandbyScript(m: ProjectModel): string {
  if (!hasStandby(m)) {
    return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# No standby is configured (disasterRecovery.standby: none). Set warm or hot in config/stackfoundry.config.yaml to get one.
echo "No standby to promote: recover from backups (disaster-recovery/runbooks/full-restore.md)." >&2
exit 1
`);
  }
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Promotes the ${m.dr.standby} standby to primary (failover). Run it only when the primary is lost or fenced: two primaries
# would diverge. Usage:
#   CONFIRM_PROMOTE=yes bash disaster-recovery/standby/promote-standby.generated.sh
# Env: STANDBY_PGDATA + PG_CTL to promote a local data directory; otherwise the compose service postgres-standby.
#      PRIMARY_DATABASE_URL (optional): last replication status before promoting, if the primary still answers.
set -euo pipefail
[ "\${CONFIRM_PROMOTE:-}" = yes ] || { echo "Refusing to promote without CONFIRM_PROMOTE=yes (fence the old primary first)." >&2; exit 2; }
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
if [ -n "\${PRIMARY_DATABASE_URL:-}" ]; then
  bash "$SCRIPT_DIR/standby-status.generated.sh" || echo "warning: the standby was not fully caught up; writes after the shown lag are lost" >&2
fi
started=$(date +%s)
if [ -n "\${STANDBY_PGDATA:-}" ]; then
  "\${PG_CTL:-pg_ctl}" -D "$STANDBY_PGDATA" -w -t 120 promote
else
  ROOT="$SCRIPT_DIR/../.."
  env_file=()
  [ -f "$ROOT/.env" ] && env_file=(--env-file "$ROOT/.env")
  docker compose "\${env_file[@]}" -f "$ROOT/infrastructure/docker/compose.generated.yaml" exec -T postgres-standby pg_ctl -D /var/lib/postgresql/data -w -t 120 promote
fi
echo "Promoted in $(( $(date +%s) - started ))s (RTO ${m.dr.rto})." >&2
cat >&2 <<'NEXT'
Next:
  1. Point DATABASE_URL (api) and the migration owner URL at the promoted server, then restart the api.
  2. Check: ${stackOf(m).migrateInImage.join(' ')} --status (same version as before), then the smoke checks.
  3. The old primary must not come back as a primary: rebuild it as the new standby (empty volume, new base backup).
  4. Take a fresh backup from the new primary: disaster-recovery/backup/backup.generated.sh.
NEXT
`);
}

/** tests/generated/disaster-recovery/standby.test.ts — replication lag within the RPO, promotion within the RTO. */
export function standbyTest(m: ProjectModel): string {
  if (!hasStandby(m)) {
    return file(`${GENERATED_TS}
// disasterRecovery.standby is none: recovery is from backups. The standby scripts must say so instead of pretending.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const standbyDir = join(resolve(process.cwd(), '../..'), 'disaster-recovery', 'standby');

describe('standby failover (none configured)', () => {
  it('reports that there is no standby and refuses to promote one', () => {
    const status = spawnSync('bash', [join(standbyDir, 'standby-status.generated.sh')], { encoding: 'utf8' });
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout), { standby: 'none', ok: true });
    const promote = spawnSync('bash', [join(standbyDir, 'promote-standby.generated.sh')], { encoding: 'utf8' });
    assert.equal(promote.status, 1);
    assert.match(promote.stderr, /recover from backups/);
  });
});
`);
  }
  return file(`${GENERATED_TS}
// Standby failover, end to end, with the generated scripts: a throwaway primary streams to a ${m.dr.standby} standby through
// slot ${STANDBY_SLOT}; the status script must report the lag within the RPO; the primary is then killed and the promote
// script must bring the standby up as a writable primary with every committed row, within the RTO.
// Needs PG_BIN (initdb, pg_ctl, pg_basebackup and psql of one PostgreSQL version) and a non-root user.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

const standbyDir = join(resolve(process.cwd(), '../..'), 'disaster-recovery', 'standby');
const bin = process.env['PG_BIN'] ?? '';
const tool = (name: string) => join(bin, name);
const ready = !!bin && ['initdb', 'pg_ctl', 'pg_basebackup', 'psql'].every(t => existsSync(tool(t))) && process.getuid?.() !== 0;
const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer();
  s.once('error', fail);
  s.listen(0, '127.0.0.1', () => { const port = (s.address() as { port: number }).port; s.close(() => done(port)); });
});
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('standby failover (${m.dr.standby}, RPO ${m.dr.rpo}, RTO ${m.dr.rto})', () => {
  const work = mkdtempSync(join(tmpdir(), 'standby-'));
  const clusters: string[] = [];
  after(() => {
    for (const dir of clusters) spawnSync(tool('pg_ctl'), ['-D', dir, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    rmSync(work, { recursive: true, force: true });
  });

  it('keeps the standby within the RPO and promotes it within the RTO without losing committed rows', { skip: ready ? false : 'needs PG_BIN with PostgreSQL server tools and a non-root user', timeout: 300_000 }, async () => {
    const primary = join(work, 'primary');
    const standby = join(work, 'standby');
    execFileSync(tool('initdb'), ['-D', primary, '-U', 'postgres', '--auth=trust', '--no-instructions'], { stdio: 'ignore' });
    const port = await freePort();
    appendFileSync(join(primary, 'postgresql.conf'), [
      "listen_addresses = '127.0.0.1'", \`port = \${port}\`, \`unix_socket_directories = '\${work}'\`,
      'wal_level = replica', 'max_wal_senders = 5', 'max_slot_wal_keep_size = 1GB', '',
    ].join('\\n'));
    appendFileSync(join(primary, 'pg_hba.conf'), 'host replication replicator 127.0.0.1/32 trust\\n');
    execFileSync(tool('pg_ctl'), ['-D', primary, '-l', join(work, 'primary.log'), '-w', 'start'], { stdio: 'ignore' });
    clusters.push(primary);
    const url = \`postgres://postgres@127.0.0.1:\${port}/postgres\`;
    const sql = (target: string, query: string) => execFileSync(tool('psql'), [target, '-AtX', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();
    sql(url, 'CREATE ROLE replicator LOGIN REPLICATION');
    sql(url, "SELECT pg_create_physical_replication_slot('${STANDBY_SLOT}')");
    sql(url, 'CREATE TABLE standby_probe (id int PRIMARY KEY, label text NOT NULL)');
    sql(url, "INSERT INTO standby_probe SELECT g, 'before-standby' FROM generate_series(1, 100) g");

    execFileSync(tool('pg_basebackup'), ['-d', \`postgres://replicator@127.0.0.1:\${port}/postgres\`, '-D', standby, '-X', 'stream', '-S', '${STANDBY_SLOT}', '--checkpoint=fast'], { stdio: 'ignore' });
    const port2 = await freePort();
    writeFileSync(join(standby, 'standby.signal'), '');
    appendFileSync(join(standby, 'postgresql.auto.conf'), [
      \`port = \${port2}\`, \`primary_conninfo = 'host=127.0.0.1 port=\${port} user=replicator application_name=${STANDBY_SLOT}'\`,
      "primary_slot_name = '${STANDBY_SLOT}'", 'hot_standby = ${m.dr.standby === 'hot' ? 'on' : 'off'}', '',
    ].join('\\n'));
    execFileSync(tool('pg_ctl'), ['-D', standby, '-l', join(work, 'standby.log'), '-w', 'start'], { stdio: 'ignore' });
    clusters.push(standby);

    sql(url, "INSERT INTO standby_probe SELECT g, 'while-streaming' FROM generate_series(101, 200) g");
    const status = () => spawnSync('bash', [join(standbyDir, 'standby-status.generated.sh')], { env: { ...process.env, PRIMARY_DATABASE_URL: url, PSQL: tool('psql') }, encoding: 'utf8' });
    let report = status();
    for (let i = 0; i < 60 && report.status !== 0; i++) { await sleep(500); report = status(); }
    assert.equal(report.status, 0, report.stdout + report.stderr);
    const lag = JSON.parse(report.stdout) as { state: string; lagSeconds: number; ok: boolean };
    assert.equal(lag.state, 'streaming');
    assert.ok(lag.lagSeconds <= ${m.dr.rpoMinutes * 60}, \`lag \${lag.lagSeconds}s is above the RPO\`);
    // Every committed row has been replayed before the primary is lost.
    const target = sql(url, 'SELECT pg_current_wal_lsn()');
    for (let i = 0; i < 60 && sql(url, \`SELECT COALESCE(pg_wal_lsn_diff('\${target}', replay_lsn), 1) > 0 FROM pg_stat_replication WHERE application_name = '${STANDBY_SLOT}'\`) !== 'f'; i++) await sleep(250);

    execFileSync(tool('pg_ctl'), ['-D', primary, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
    clusters.splice(clusters.indexOf(primary), 1);
    const refused = spawnSync('bash', [join(standbyDir, 'promote-standby.generated.sh')], { env: { ...process.env, STANDBY_PGDATA: standby, PG_CTL: tool('pg_ctl') }, encoding: 'utf8' });
    assert.equal(refused.status, 2, 'promotion needs CONFIRM_PROMOTE=yes');
    const started = Date.now();
    const promote = spawnSync('bash', [join(standbyDir, 'promote-standby.generated.sh')], { env: { ...process.env, CONFIRM_PROMOTE: 'yes', STANDBY_PGDATA: standby, PG_CTL: tool('pg_ctl') }, encoding: 'utf8' });
    assert.equal(promote.status, 0, promote.stderr);
    const url2 = \`postgres://postgres@127.0.0.1:\${port2}/postgres\`;
    for (let i = 0; i < 240 && sql(url2, 'SELECT pg_is_in_recovery()') === 't'; i++) await sleep(250);
    const failoverSeconds = (Date.now() - started) / 1000;
    assert.equal(sql(url2, 'SELECT pg_is_in_recovery()'), 'f');
    assert.equal(sql(url2, 'SELECT count(*) FROM standby_probe'), '200');
    sql(url2, "INSERT INTO standby_probe VALUES (201, 'after-failover')");
    assert.ok(failoverSeconds <= ${m.dr.rtoMinutes * 60}, \`failover took \${failoverSeconds}s, RTO is ${m.dr.rtoMinutes * 60}s\`);
  });
});
`);
}

/** disaster-recovery/runbooks/failover.md */
export function failoverRunbook(m: ProjectModel): string {
  if (!hasStandby(m)) {
    return runbook('standby failover', m, [
      'No standby is configured (`disasterRecovery.standby: none`), so recovery is from backups: see [full restore](full-restore.md).',
      '',
      'To get one, set `disasterRecovery.standby: warm` (replica, no queries) or `hot` (replica that serves read-only queries) and regenerate.',
    ], 'failover-notes');
  }
  return runbook('standby failover', m, [
    `The ${m.dr.standby} standby streams WAL from the primary through replication slot \`${STANDBY_SLOT}\` with the \`replicator\` role (REPLICATION only, scram-sha-256).`,
    '',
    '## Set it up on an existing database',
    '',
    'A new database volume runs `infrastructure/docker/postgres-standby-init.generated.sh` on first start. For a database',
    'that existed before the standby was configured, run it once by hand, then restart the primary (WAL settings changed):',
    '',
    '```sh',
    'docker compose -f infrastructure/docker/compose.generated.yaml exec -T postgres bash /docker-entrypoint-initdb.d/20-standby.sh',
    'docker compose -f infrastructure/docker/compose.generated.yaml up -d postgres postgres-standby',
    '```',
    '',
    '## Watch it',
    '',
    `- \`PRIMARY_DATABASE_URL=... bash disaster-recovery/standby/standby-status.generated.sh\` prints the lag and exits 1 when the standby is missing or behind the RPO (${m.dr.rpo}). Run it from monitoring every minute.`,
    '- The slot keeps WAL for a standby that is down, up to `max_slot_wal_keep_size` (4GB). Past that, the slot is invalidated and the standby must be rebuilt (empty volume, it takes a new base backup on start).',
    '',
    '## Fail over',
    '',
    `1. Confirm the primary is lost and will not be back within the RTO (${m.dr.rto}). Fence it: stop it, or cut its network, so it can never take writes again.`,
    '2. `CONFIRM_PROMOTE=yes bash disaster-recovery/standby/promote-standby.generated.sh` (set `STANDBY_PGDATA` to promote a data directory directly).',
    '3. Point `DATABASE_URL` and the migration owner URL at the promoted server and restart the API. Run the smoke checks.',
    '4. Note the achieved RPO (lag at the last status check) and RTO (time from the incident to step 3) in the incident record.',
    '5. Take a fresh backup from the new primary, then rebuild the old primary as the new standby. Never start it as a primary.',
    '',
    '## Drill',
    '',
    '`tests/generated/disaster-recovery/standby.test.ts` runs this whole procedure on throwaway servers (lag within the RPO, promotion within the RTO, no lost rows) whenever `PG_BIN` is set.',
  ], 'failover-notes');
}
