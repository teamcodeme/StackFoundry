// Observability (P5, ADR 0032): Prometheus metrics on their own port, alert rules tied to the runbooks, Helm wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-observability-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) {
    const config = at(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
  }
  return dir;
}

test('observability: metrics are on by default, on their own port, behind a token in production', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const metrics = read(dir, 'apps/api/src/observability/metrics.generated.ts');
    assert.match(metrics, /req\.url !== '\/metrics'/);
    assert.match(metrics, /timingSafeEqual/);
    assert.match(metrics, /route: route\.slice\(0, 200\)/);
    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /METRICS_PORT must differ from PORT/);
    assert.match(config, /Set METRICS_TOKEN in production/);
    const bootstrap = read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts');
    assert.match(bootstrap, /request\.routeOptions\.url \?\? 'unmatched'/, 'route templates, never raw URLs');
    assert.match(bootstrap, /await startMetricsServer\(config\.metrics\)/);
    assert.match(read(dir, 'apps/api/src/audit/audit.service.generated.ts'), /observeSecurityEvent\(action, outcome\)/);
    assert.match(read(dir, 'apps/api/src/messaging/outbox-relay.generated.ts'), /outboxMetrics\.oldestPendingAge\.set/);
    const alerts = read(dir, 'infrastructure/monitoring/alerts.generated.yaml');
    for (const a of ['ApiDown', 'ApiErrors', 'ApiSlow', 'AuthFailures', 'BackupStale', 'BackupMissing', 'OutboxBacklog']) assert.match(alerts, new RegExp(`alert: DemoStore${a}$`, 'm'), a);
    assert.match(alerts, /runbook: disaster-recovery\/runbooks\/backup-verification\.md/);
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    assert.doesNotMatch(compose, /9464:9464/, 'metrics are not published on the host');
    assert.match(read(dir, 'docs/observability.generated.md'), /never on the API port/);
    assert.match(read(dir, 'tests/generated/security/metrics.test.ts'), /are not served on the API port/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('observability: the Helm chart opens the metrics port to the monitoring namespace only', () => {
  const dir = project('kube-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const chart = read(dir, 'deploy/helm/kube-store/templates/network-policies.yaml');
    assert.match(chart, /monitoringNamespace/);
    assert.match(read(dir, 'deploy/helm/kube-store/values.yaml'), /monitoringNamespace: monitoring/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('observability: metrics: false generates none of it', () => {
  const dir = project('demo-store', text => `${text}observability:\n  metrics: false\n`);
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.ok(!existsSync(at(dir, 'apps/api/src/observability')));
    assert.doesNotMatch(read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts'), /metrics/);
    assert.doesNotMatch(read(dir, 'apps/api/package.json'), /prom-client/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
