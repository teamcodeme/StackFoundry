/**
 * Observability (P5, ADR 0032): `observability.metrics` (default true). Prometheus metrics on their own port
 * (METRICS_PORT, never the API port, never behind the gateway or ingress), request metrics by route template, security
 * event and outbox counters, and alert rules for the API and its recovery signals (backups, outbox, restore drill).
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines, q } from '../shared/code.js';
import { tracingDoc } from './tracing.js';

/** apps/api/src/observability/metrics.generated.ts */
export function metricsFile(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    '// Prometheus metrics (ADR 0032). Labels are bounded: route templates, methods, status classes and event names, never',
    '// ids, tenants, subjects or URLs. The metrics server listens on METRICS_PORT only and answers GET /metrics; with',
    '// METRICS_TOKEN set it needs `Authorization: Bearer <token>`.',
    "import { createServer, type Server } from 'node:http';",
    "import { timingSafeEqual } from 'node:crypto';",
    "import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';",
    "import type { AppConfig } from '../config/configuration.generated.js';",
    '',
    'export const registry = new Registry();',
    `registry.setDefaultLabels({ project: ${q(m.name)} });`,
    'collectDefaultMetrics({ register: registry });',
    '',
    "new Gauge({ name: 'stackfoundry_app_info', help: 'Generated application (always 1).', labelNames: ['generator'], registers: [registry] })",
    `  .set({ generator: ${q(`${m.generator.name}@${m.generator.version}`)} }, 1);`,
    '',
    'const requests = new Histogram({',
    "  name: 'http_server_request_duration_seconds',",
    "  help: 'API request duration by route template and status class.',",
    "  labelNames: ['method', 'route', 'status_class'],",
    '  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],',
    '  registers: [registry],',
    '});',
    '',
    'const securityEvents = new Counter({',
    "  name: 'stackfoundry_security_events_total',",
    "  help: 'Security events written to the audit log (authentication, authorization, tenancy), by action and outcome.',",
    "  labelNames: ['action', 'outcome'],",
    '  registers: [registry],',
    '});',
    m.messaging ? lines(
      '',
      '/** Outbox relay (ADR 0031): published and failed events, and the backlog after each batch. */',
      'export const outboxMetrics = {',
      "  published: new Counter({ name: 'stackfoundry_outbox_published_total', help: 'Change events published to the broker.', registers: [registry] }),",
      "  failures: new Counter({ name: 'stackfoundry_outbox_publish_failures_total', help: 'Failed publish attempts (the event stays pending).', registers: [registry] }),",
      "  pending: new Gauge({ name: 'stackfoundry_outbox_pending_events', help: 'Events waiting in the outbox.', registers: [registry] }),",
      "  oldestPendingAge: new Gauge({ name: 'stackfoundry_outbox_oldest_pending_age_seconds', help: 'Age of the oldest pending event (0 when none).', registers: [registry] }),",
      '};',
    ) : undefined,
    '',
    'const METHODS = new Set([\'GET\', \'HEAD\', \'POST\', \'PUT\', \'PATCH\', \'DELETE\', \'OPTIONS\']);',
    '',
    '/** Called once per response (bootstrap hook). Unknown methods and unmatched routes are folded into one label. */',
    'export function observeRequest(method: string, route: string, status: number, seconds: number): void {',
    "  requests.observe({ method: METHODS.has(method) ? method : 'OTHER', route: route.slice(0, 200), status_class: `${Math.floor(status / 100)}xx` }, seconds);",
    '}',
    '',
    '/** Security event names are generated constants (audit actions), so they are safe as labels. */',
    'export function observeSecurityEvent(action: string, outcome: string): void {',
    "  if (/^[a-z][a-z._-]{0,63}$/.test(action)) securityEvents.inc({ action, outcome: outcome === 'success' ? 'success' : 'failure' });",
    '}',
    '',
    'function authorized(header: string | undefined, token: string | undefined): boolean {',
    '  if (token === undefined) return true;',
    "  const given = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '');",
    '  const expected = Buffer.from(token);',
    '  return given.length === expected.length && timingSafeEqual(given, expected);',
    '}',
    '',
    '/** Starts the metrics server (bootstrap, after the API listens). It does not keep the process alive. */',
    "export async function startMetricsServer(config: Pick<AppConfig['metrics'], 'port' | 'host' | 'token'>): Promise<Server> {",
    '  const server = createServer((req, res) => {',
    "    res.setHeader('cache-control', 'no-store');",
    "    res.setHeader('x-content-type-options', 'nosniff');",
    "    if (req.method !== 'GET' || req.url !== '/metrics') { res.statusCode = 404; res.end(); return; }",
    "    if (!authorized(req.headers['authorization'], config.token)) { res.statusCode = 401; res.setHeader('www-authenticate', 'Bearer'); res.end(); return; }",
    '    registry.metrics().then(',
    "      body => { res.setHeader('content-type', registry.contentType); res.end(body); },",
    '      () => { res.statusCode = 500; res.end(); },',
    '    );',
    '  });',
    '  server.requestTimeout = 10_000;',
    '  server.headersTimeout = 5_000;',
    '  await new Promise<void>((resolve, reject) => { server.once(\'error\', reject); server.listen(config.port, config.host, resolve); });',
    '  server.unref();',
    '  return server;',
    '}',
  ));
}

/** infrastructure/monitoring/alerts.generated.yaml — Prometheus alert rules. */
export function alertRules(m: ProjectModel): string {
  const p = m.name;
  const rpo = m.dr.rpoMinutes * 60;
  const backupAge = (m.dr.pointInTimeRecovery ? m.dr.backupIntervalMinutes : m.dr.rpoMinutes) * 60;
  const rule = (alert: string, expr: string, forDuration: string, severity: string, summary: string, runbook: string) => [
    `      - alert: ${alert}`,
    `        expr: ${expr}`,
    `        for: ${forDuration}`,
    '        labels:',
    `          severity: ${severity}`,
    '        annotations:',
    `          summary: ${JSON.stringify(summary)}`,
    `          runbook: ${runbook}`,
  ];
  return file(lines(
    GENERATED_HASH,
    `# Prometheus alert rules for ${m.title} (ADR 0032). Load them with rule_files (or wrap them in a PrometheusRule).`,
    '# Scrape the API on METRICS_PORT (default 9464, /metrics) and the backup host with the node_exporter textfile',
    '# collector reading $BACKUP_DIR/backup.prom (written by every successful backup).',
    'groups:',
    `  - name: ${p}-api`,
    '    rules:',
    ...rule(`${pascal(p)}ApiDown`, `absent(stackfoundry_app_info{project="${p}"})`, '2m', 'critical', 'No API instance is being scraped successfully.', 'disaster-recovery/runbooks/full-restore.md'),
    ...rule(`${pascal(p)}ApiErrors`, `sum(rate(http_server_request_duration_seconds_count{project="${p}",status_class="5xx"}[5m])) / clamp_min(sum(rate(http_server_request_duration_seconds_count{project="${p}"}[5m])), 1e-9) > 0.05`, '10m', 'warning', 'More than 5% of API requests fail with 5xx.', 'disaster-recovery/runbooks/incident-communication.md'),
    ...rule(`${pascal(p)}ApiSlow`, `histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{project="${p}"}[5m]))) > 1`, '10m', 'warning', 'API p95 latency is above 1 s.', 'docs/architecture.generated.md'),
    ...rule(`${pascal(p)}AuthFailures`, `sum(rate(stackfoundry_security_events_total{project="${p}",outcome="failure"}[5m])) > 1`, '5m', 'warning', 'More than one failed authentication or authorization per second (credential stuffing or misconfiguration).', 'security/runbooks/incident-response.md'),
    `  - name: ${p}-recovery`,
    '    rules:',
    ...rule(`${pascal(p)}BackupStale`, `time() - max(stackfoundry_backup_last_success_timestamp_seconds{project="${p}"}) > ${backupAge}`, '15m', 'critical', `The last successful backup is older than ${backupAge} s (RPO ${rpo} s).`, 'disaster-recovery/runbooks/backup-verification.md'),
    ...rule(`${pascal(p)}BackupMissing`, `absent(stackfoundry_backup_last_success_timestamp_seconds{project="${p}"})`, '1h', 'critical', 'No backup metrics: backups are not running or not collected.', 'disaster-recovery/runbooks/backup-verification.md'),
    ...(m.messaging ? [
      ...rule(`${pascal(p)}OutboxBacklog`, `max(stackfoundry_outbox_oldest_pending_age_seconds{project="${p}"}) > 300`, '5m', 'warning', 'Change events have waited more than 5 minutes in the outbox (broker down or unreachable).', 'disaster-recovery/runbooks/messaging-recovery.md'),
    ] : []),
  ));
}

const pascal = (name: string): string => name.split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => w[0]!.toUpperCase() + w.slice(1)).join('');

/** docs/observability.generated.md */
export function observabilityDoc(m: ProjectModel): string {
  const metrics = m.observability.metrics ? `## Metrics

The API serves Prometheus metrics on **METRICS_PORT** (default 9464), path \`/metrics\`, never on the API port: the
gateway, ingress and web container cannot reach them. In production set **METRICS_TOKEN** (32+ characters; scrape with
\`Authorization: Bearer\`), or \`METRICS_AUTH_EXEMPT_PRIVATE_NETWORK=true\` when only the monitoring network can reach
the port (the Helm chart allows it from the monitoring namespace only). \`METRICS_ENABLED=false\` turns it off.

| Metric | Meaning |
| --- | --- |
| \`http_server_request_duration_seconds\` | Request duration by method, route template and status class |
| \`stackfoundry_security_events_total\` | Security events (failed sign-ins, denied access, tenant refusals) by action and outcome |${m.messaging ? `
| \`stackfoundry_outbox_pending_events\`, \`stackfoundry_outbox_oldest_pending_age_seconds\` | Change events waiting to be published |
| \`stackfoundry_outbox_published_total\`, \`stackfoundry_outbox_publish_failures_total\` | Relay throughput and failures |` : ''}
| \`stackfoundry_backup_*\` | Written by each backup to \`$BACKUP_DIR/backup.prom\` (node_exporter textfile collector) |
| \`process_*\`, \`nodejs_*\` | Process and runtime |

Every series carries \`project="${m.name}"\`. Labels never hold ids, tenants, users or URLs.

Alert rules: \`infrastructure/monitoring/alerts.generated.yaml\` (API down, 5xx ratio, p95 latency, authentication
failures, backups older than the RPO${m.messaging ? ', outbox backlog' : ''}); each links its runbook.
` : '';
  return file(`<!-- Generated by StackFoundry. Do not edit: this file is rewritten on every generation. -->
# Observability (${m.title})

${[metrics, m.observability.tracing ? tracingDoc(m) : ''].filter(Boolean).join('\n')}`);
}

/** tests/generated/security/metrics.test.ts — metrics stay off the API port, need the token, and carry no ids. */
export function metricsTest(m: ProjectModel): string {
  const e = m.entities.find(x => x.actions.includes('read') && !x.publicActions.includes('read')) ?? m.entities[0]!;
  return file(lines(
    GENERATED_TS,
    '// Metrics (ADR 0032): served only by the metrics server, behind METRICS_TOKEN, labelled by route template.',
    "import assert from 'node:assert/strict';",
    "import { randomBytes, randomUUID } from 'node:crypto';",
    "import type { AddressInfo } from 'node:net';",
    "import type { Server } from 'node:http';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    "import { startMetricsServer } from '../../../apps/api/src/observability/metrics.generated.js';",
    '',
    "describe('metrics', () => {",
    '  let t: TestApp;',
    '  let server: Server;',
    '  let url: string;',
    "  const token = randomBytes(24).toString('base64url');",
    '  before(async () => {',
    '    t = await startTestApp();',
    "    server = await startMetricsServer({ port: 0, host: '127.0.0.1', token });",
    '    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/metrics`;',
    '  });',
    '  after(async () => {',
    '    server?.close();',
    '    await t?.close();',
    '  });',
    '',
    "  it('are not served on the API port', async () => {",
    "    for (const path of ['/metrics', '/api/metrics']) assert.notEqual((await t.request('GET', path)).status, 200, path);",
    '  });',
    '',
    "  it('need the bearer token', async () => {",
    '    assert.equal((await fetch(url)).status, 401);',
    "    assert.equal((await fetch(url, { headers: { authorization: 'Bearer ' + token + 'x' } })).status, 401);",
    "    assert.equal((await fetch(url.replace('/metrics', '/other'), { headers: { authorization: 'Bearer ' + token } })).status, 404);",
    '  });',
    '',
    "  it('label requests by route template, never by id, and count security events', async () => {",
    '    const id = randomUUID();',
    `    await t.request('GET', '/api/${e.resource}/' + id, { token: await t.admin() });`,
    `    await t.request('GET', '/api/${e.resource}', { token: await t.foreignToken() });`,
    "    const res = await fetch(url, { headers: { authorization: 'Bearer ' + token } });",
    '    assert.equal(res.status, 200);',
    '    const body = await res.text();',
    `    assert.match(body, /http_server_request_duration_seconds_count\\{[^}]*route="\\/api\\/${e.resource}\\/:id"/);`,
    '    assert.ok(!body.includes(id), \'no ids in labels\');',
    '    assert.match(body, /stackfoundry_security_events_total\\{[^}]*outcome="failure"/);',
    `    assert.match(body, /project="${m.name}"/);`,
    '  });',
    '});',
  ));
}
