// Observability (P5, ADR 0032): Prometheus metrics on their own port, alert rules tied to the runbooks, Helm wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const dir = project('demo-store', text => text.replace('observability:\n  tracing: true\n', 'observability:\n  metrics: false\n'));
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.deepEqual(readdirSync(at(dir, 'apps/api/src/observability')).sort(), ['logging.generated.ts', 'system-status.controller.generated.ts', 'system-status.generated.ts', 'system-status.module.generated.ts'], 'only the logs and the status API, which every project has');
    assert.doesNotMatch(read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts'), /metrics/);
    assert.doesNotMatch(read(dir, 'apps/api/package.json'), /prom-client/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('observability: tracing exports OTLP spans with no private data and carries traceparent into change events', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const tracing = read(dir, 'apps/api/src/observability/tracing.generated.ts');
    assert.match(tracing, /new OTLPTraceExporter\(/);
    assert.match(tracing, /new ParentBasedSampler\(\{ root: new TraceIdRatioBasedSampler/);
    assert.match(tracing, /attributes: \{ 'http\.request\.method': request\.method, 'http\.route': route \}/, 'method and route template only');
    assert.doesNotMatch(tracing, /request\.url|request\.ip|url\.full|http\.target/);
    assert.match(tracing, /config\.trustParent \? trace\.setSpanContext/, 'untrusted parents are linked, not continued');
    assert.match(tracing, /addHook\('onClose'/, 'spans are flushed on shutdown');
    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /OTEL_EXPORTER_OTLP_TRACES_ENDPOINT must use https:\/\/ in production/);
    assert.match(config, /Put collector credentials in OTEL_EXPORTER_OTLP_TRACES_HEADERS, not in the endpoint URL/);
    assert.match(config, /bool\(env, 'TRACING_TRUST_PARENT', !production\)/);
    assert.match(config, /production \? '0\.1' : '1'/);
    // With messaging: the outbox keeps the traceparent and the relay continues the trace.
    const sql = readFileSync(at(dir, 'apps/api/src/database/migrations/0001-initial-schema.generated.ts'), 'utf8');
    assert.match(sql, /"traceparent" varchar\(55\)/);
    assert.match(sql, /substring\(current_setting\('stackfoundry\.traceparent', true\) FROM '\^00-\[0-9a-f\]\{32\}-\[0-9a-f\]\{16\}-\[0-9a-f\]\{2\}\$'\)/);
    assert.match(read(dir, 'apps/api/src/database/unit-of-work.generated.ts'), /await recordTraceparent\(manager\)/);
    const relay = read(dir, 'apps/api/src/messaging/outbox-relay.generated.ts');
    assert.match(read(dir, 'apps/api/src/messaging/events.generated.ts'), /traceparent: row\.traceparent/);
    assert.match(relay, /withPublishSpan\(/);
    assert.match(read(dir, 'packages/contracts/asyncapi/asyncapi.generated.yaml'), /traceparent: \{ type: string, pattern:/);
    assert.match(read(dir, 'docs/observability.generated.md'), /## Tracing/);
    assert.match(read(dir, '.env.example'), /^OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=$/m);
    assert.ok(existsSync(at(dir, 'tests/generated/security/tracing.test.ts')));
    assert.match(read(dir, 'apps/api/package.json'), /"@opentelemetry\/sdk-trace": "3\.2\.0"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('observability: tracing is off by default and adds nothing', () => {
  const dir = project('tenant-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.ok(!existsSync(at(dir, 'apps/api/src/observability/tracing.generated.ts')));
    assert.doesNotMatch(read(dir, 'apps/api/package.json'), /@opentelemetry/);
    assert.doesNotMatch(read(dir, 'apps/api/src/messaging/outbox-relay.generated.ts'), /traceparent/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rate limits are shared over replicas only with a cache and rate limiting (ADR 0065)', () => {
  const on = project('demo-store');
  const off = project('demo-store', text => text.replace('security:\n', 'security:\n  level: standard\n  acceptReducedSecurity: true\n  rateLimiting: false\n'));
  try {
    assert.equal(cli(on, 'generate').exitCode, 0);
    assert.match(read(on, 'apps/api/src/security/security.module.generated.ts'), /storage: new SharedRateLimit\(cache\)/);
    const out = cli(off, 'generate', '--approve', 'security');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.ok(!existsSync(at(off, 'apps/api/src/cache/shared-rate-limit.generated.ts')));
  } finally { for (const dir of [on, off]) rmSync(dir, { recursive: true, force: true }); }
});
