/**
 * Observability (P5, ADR 0032): `observability.metrics` (default true). Prometheus metrics on their own port
 * (METRICS_PORT, never the API port, never behind the gateway or ingress), request metrics by route template, security
 * event and outbox counters, and alert rules for the API and its recovery signals (backups, outbox, restore drill).
 */
import type { ProjectModel } from '../model.js';
import { loggingDoc } from './logging.js';
import { GENERATED_HASH, GENERATED_TS, file, lines, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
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
    "import { createSocket } from 'node:dgram';",
    "import { isIPv6 } from 'node:net';",
    "import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';",
    "import type { AppConfig } from '../config/configuration.generated.js';",
    '',
    'export const registry = new Registry();',
    `registry.setDefaultLabels({ project: ${q(m.name)} });`,
    'collectDefaultMetrics({ register: registry });',
    '',
    '/** Names the deployment (APP_ENVIRONMENT) on every series, as on logs and traces (ADR 0064). */',
    'export function labelEnvironment(environment: string): void {',
    `  registry.setDefaultLabels({ project: ${q(m.name)}, environment });`,
    '}',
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
    m.jobs ? lines(
      '',
      'const jobRuns = new Histogram({',
      "  name: 'stackfoundry_job_run_duration_seconds',",
      "  help: 'Attempts of scheduled jobs, by job and outcome (succeeded, failed, skipped, retry, stopped).',",
      "  labelNames: ['job', 'outcome'],",
      '  buckets: [0.1, 1, 10, 60, 300, 1800, 7200],',
      '  registers: [registry],',
      '});',
      "const jobSuccess = new Gauge({ name: 'stackfoundry_job_last_success_timestamp_seconds', help: 'When a scheduled job last succeeded on this instance.', labelNames: ['job'], registers: [registry] });",
      '',
      '/** Called once for each attempt (ADR 0071). Job names come from the code, so they are safe as labels. */',
      'export function observeJob(job: string, outcome: string, seconds: number): void {',
      '  jobRuns.observe({ job, outcome }, seconds);',
      "  if (outcome === 'succeeded') jobSuccess.setToCurrentTime({ job });",
      '}',
    ) : undefined,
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
    '',
    'export interface StatsdTarget { readonly host: string; readonly port: number; readonly prefix: string; readonly intervalMs: number }',
    '',
    "// DogStatsD separators (| , # and newlines) can never appear in a tag: anything outside this set becomes _.",
    "const tagName = (value: string) => value.replace(/[^A-Za-z0-9_./-]/g, '_').slice(0, 100);",
    "const tagValue = (value: string) => value.replace(/[^A-Za-z0-9_./:-]/g, '_').slice(0, 100);",
    '',
    '/**',
    ' * DogStatsD push (Datadog agent, or any StatsD server that reads tags): every interval, the same registry is sent',
    ' * over UDP. Counters and histogram _count/_sum go as deltas (|c), gauges as values (|g); labels become tags, so',
    ' * they stay as bounded as the Prometheus ones. Off unless STATSD_HOST is set. Returns a stop function.',
    ' */',
    'export function startStatsdExporter(target: StatsdTarget): () => void {',
    "  const socket = createSocket(isIPv6(target.host) ? 'udp6' : 'udp4');",
    "  socket.on('error', () => undefined); // UDP is best effort: a missing agent must never affect the API",
    '  socket.unref();',
    '  const last = new Map<string, number>();',
    '  const send = (packet: string) => socket.send(packet, target.port, target.host, () => undefined);',
    '  const tick = async () => {',
    '    const out: string[] = [];',
    '    for (const metric of await registry.getMetricsAsJSON()) {',
    '      const type = String(metric.type);',
    "      if (type !== 'counter' && type !== 'gauge' && type !== 'histogram') continue;",
    '      for (const v of metric.values as { value: number; labels: Record<string, string | number>; metricName?: string }[]) {',
    '        const name = v.metricName ?? metric.name;',
    "        if (type === 'histogram' && !name.endsWith('_count') && !name.endsWith('_sum')) continue;",
    "        const tags = Object.entries(v.labels).map(([k, x]) => `${tagName(k)}:${tagValue(String(x))}`).sort().join(',');",
    "        const key = `${name}|${tags}`;",
    "        let line = `${target.prefix}${name}:`;",
    "        if (type === 'gauge') line += `${v.value}|g`;",
    '        else {',
    '          const delta = v.value - (last.get(key) ?? 0);',
    '          last.set(key, v.value);',
    '          if (delta <= 0) continue;',
    "          line += `${delta}|c`;",
    '        }',
    "        out.push(tags ? `${line}|#${tags}` : line);",
    '      }',
    '    }',
    '    // Packets stay under a typical MTU; one metric per line.',
    "    let packet = '';",
    '    for (const line of out) {',
    '      if (packet && packet.length + line.length + 1 > 1400) { send(packet); packet = \'\'; }',
    "      packet = packet ? `${packet}\n${line}` : line;",
    '    }',
    '    if (packet) send(packet);',
    '  };',
    '  const timer = setInterval(() => { tick().catch(() => undefined); }, target.intervalMs);',
    '  timer.unref();',
    '  return () => { clearInterval(timer); socket.close(); };',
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
    ...(m.jobs ? [
      ...rule(`${pascal(p)}JobFailed`, `sum by (job) (increase(stackfoundry_job_run_duration_seconds_count{project="${p}",outcome="failed"}[15m])) > 0`, '0m', 'warning', 'A scheduled job failed its last attempt.', 'disaster-recovery/runbooks/scheduled-jobs.md'),
    ] : []),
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

**Datadog / StatsD**: set **STATSD_HOST** (and optionally STATSD_PORT, default 8125, STATSD_PREFIX such as \`myapp.\`,
STATSD_INTERVAL_MS, default 10000) to push the same metrics in DogStatsD format over UDP: counters and histogram
counts and sums as deltas, gauges as values, labels as tags. Keep the agent on the node or pod network (UDP is not
encrypted); the push works even with \`METRICS_ENABLED=false\`.

| Metric | Meaning |
| --- | --- |
| \`http_server_request_duration_seconds\` | Request duration by method, route template and status class |
| \`stackfoundry_security_events_total\` | Security events (failed sign-ins, denied access, tenant refusals) by action and outcome |${m.jobs ? `
| \`stackfoundry_job_run_duration_seconds\`, \`stackfoundry_job_last_success_timestamp_seconds\` | Attempts of scheduled jobs by job and outcome, and the last success |` : ''}${m.messaging ? `
| \`stackfoundry_outbox_pending_events\`, \`stackfoundry_outbox_oldest_pending_age_seconds\` | Change events waiting to be published |
| \`stackfoundry_outbox_published_total\`, \`stackfoundry_outbox_publish_failures_total\` | Relay throughput and failures |` : ''}
| \`stackfoundry_backup_*\` | Written by each backup to \`$BACKUP_DIR/backup.prom\` (node_exporter textfile collector) |
| ${stackOf(m).runtimeMetrics} | Process and runtime |

Every series carries \`project="${m.name}"\` and \`environment\` (from APP_ENVIRONMENT). Labels never hold ids, tenants, users or URLs.

Alert rules: \`infrastructure/monitoring/alerts.generated.yaml\` (API down, 5xx ratio, p95 latency, authentication
failures, backups older than the RPO${m.jobs ? ', failed jobs' : ''}${m.messaging ? ', outbox backlog' : ''}); each links its runbook.
` : '';
  return file(`<!-- Generated by StackFoundry. Do not edit: this file is rewritten on every generation. -->
# Observability (${m.title})

${[loggingDoc(m), metrics, m.observability.tracing ? tracingDoc(m) : ''].filter(Boolean).join('\n')}`);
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
    "import { createSocket } from 'node:dgram';",
    "import { startMetricsServer, startStatsdExporter } from '../../../apps/api/src/observability/metrics.generated.js';",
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
    '    assert.match(body, /environment="test"/);',
    '  });',
    '',
    "  it('push to a DogStatsD agent as deltas with bounded tags', async () => {",
    "    const agent = createSocket('udp4');",
    '    const packets: string[] = [];',
    "    agent.on('message', msg => packets.push(msg.toString()));",
    "    await new Promise<void>(resolve => agent.bind(0, '127.0.0.1', resolve));",
    "    const stop = startStatsdExporter({ host: '127.0.0.1', port: agent.address().port, prefix: 'app.', intervalMs: 100 });",
    '    try {',
    '      const id = randomUUID();',
    `      await t.request('GET', '/api/${e.resource}/' + id, { token: await t.admin() });`,
    '      const deadline = Date.now() + 5000;',
    "      while (!packets.join('\\n').includes('app.http_server_request_duration_seconds_count:') && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));",
    "      const all = packets.join('\\n');",
    `      assert.match(all, /^app\\.http_server_request_duration_seconds_count:\\d+(\\.\\d+)?\\|c\\|#[^\\n]*route:\\/api\\/${e.resource}\\/:id/m);`,
    "      assert.match(all, /^app\\.stackfoundry_app_info:1\\|g\\|#/m);",
    "      assert.ok(!all.includes(id), 'no ids in tags');",
    '    } finally {',
    '      stop();',
    '      agent.close();',
    '    }',
    '  });',
    '});',
  ));
}
