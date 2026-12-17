// Standby and cluster-loss recovery (P5, ADR 0030): warm/hot standby through a replication slot, status and promote
// scripts with a generated failover test, and a Kubernetes cluster-loss drill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';
import { parseConfig } from '../../packages/core/compiler/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-standby-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) {
    const config = at(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
  }
  return dir;
}

test('standby: a warm standby streams through a slot with a replication-only role and is promoted on purpose', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    assert.match(compose, /^ {2}postgres-standby:$/m);
    assert.match(compose, /pg_basebackup -h postgres -U replicator .* -S standby_1/);
    assert.match(compose, /hot_standby=off/, 'warm: no queries on the standby');
    assert.match(compose, /max_slot_wal_keep_size=4GB/, 'the slot cannot fill the primary disk');
    assert.doesNotMatch(compose, /primary_conninfo = 'host=postgres user=replicator password=[^%]/, 'no password in the compose file');
    assert.match(compose, /^ {2}pgdata-standby:$/m);
    assert.match(compose, /exec postgres -c 'password_encryption=scram-sha-256' .*-c 'archive_mode=on'/, 'a promoted standby archives WAL like the primary');
    assert.match(compose, /20-standby\.sh:ro/);
    const init = read(dir, 'infrastructure/docker/postgres-standby-init.generated.sh');
    assert.match(init, /CREATE ROLE replicator LOGIN REPLICATION NOSUPERUSER/);
    assert.match(init, /WHERE NOT EXISTS \(SELECT 1 FROM pg_roles/, 'idempotent, so it can run on an existing database');
    assert.match(init, /host replication replicator all scram-sha-256/);
    assert.match(read(dir, '.env.example'), /^REPLICATION_PASSWORD=$/m);

    for (const f of ['standby-status', 'promote-standby']) assert.ok(statSync(at(dir, `disaster-recovery/standby/${f}.generated.sh`)).mode & 0o100, f);
    const promote = spawnSync('bash', [at(dir, 'disaster-recovery/standby/promote-standby.generated.sh')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(promote.status, 2, 'promotion needs CONFIRM_PROMOTE=yes');
    assert.match(read(dir, 'disaster-recovery/runbooks/failover.md'), /Fence it/);
    assert.match(read(dir, 'disaster-recovery/runbooks/region-loss.md'), /\(failover\.md\)/);
    const suite = read(dir, 'tests/generated/disaster-recovery/standby.test.ts');
    assert.match(suite, /promote-standby\.generated\.sh/);
    assert.match(suite, /RTO is 14400s/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('standby: none generates honest stand-ins, and the critical tier still requires a standby', () => {
  const dir = project('demo-store', text => text.replace(/^ {2}standby: warm\n/m, ''));
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.doesNotMatch(read(dir, 'infrastructure/docker/compose.generated.yaml'), /postgres-standby/);
    assert.doesNotMatch(read(dir, 'infrastructure/docker/postgres-standby-init.generated.sh'), /replicator/);
    const promote = spawnSync('bash', [at(dir, 'disaster-recovery/standby/promote-standby.generated.sh')], { encoding: 'utf8' });
    assert.equal(promote.status, 1);
    assert.match(read(dir, 'tests/generated/disaster-recovery/standby.test.ts'), /refuses to promote one/);
    assert.doesNotMatch(read(dir, 'tests/generated/disaster-recovery/standby.test.ts'), /skip/, 'CI requires every DR test to run');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const fixture = readFileSync(new URL('../fixtures/generator/demo-store/config/stackfoundry.config.yaml', import.meta.url), 'utf8');
  const { diagnostics } = parseConfig(fixture.replace(/^ {2}standby: warm\n/m, '').replace(/^ {2}tier: standard$/m, '  tier: critical'), 'x.yaml');
  assert.ok(diagnostics.some(d => /needs a warm or hot standby/.test(d.message)), JSON.stringify(diagnostics));
});

test('cluster loss: Kubernetes projects get the drill, a Velero schedule option and zone spreading', () => {
  const dir = project('kube-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const drill = read(dir, 'deploy/kind/cluster-loss-drill.generated.sh');
    assert.ok(statSync(at(dir, 'deploy/kind/cluster-loss-drill.generated.sh')).mode & 0o100);
    assert.match(drill, /kind delete cluster/);
    assert.match(drill, /age -r "\$BACKUP_AGE_RECIPIENT"/, 'the backup is encrypted');
    assert.match(drill, /RTO_SECONDS=1800/, 'critical tier: RTO 30m');
    assert.match(read(dir, '.github/workflows/kubernetes.generated.yml'), /cluster-loss-drill\.generated\.sh/);
    assert.match(read(dir, 'deploy/helm/kube-store/values.yaml'), /velero:\n\s+enabled: false/);
    assert.match(read(dir, 'deploy/helm/kube-store/templates/velero-schedule.yaml'), /kind: Schedule/);
    assert.match(read(dir, 'deploy/helm/kube-store/templates/workloads.yaml'), /topology\.kubernetes\.io\/zone/);
    assert.doesNotMatch(read(dir, 'deploy/kind/up.generated.sh'), /REPLICATION_PASSWORD/, 'no unused replication slot in the kind databases');
    assert.match(read(dir, 'infrastructure/docker/compose.generated.yaml'), /hot_standby=on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
