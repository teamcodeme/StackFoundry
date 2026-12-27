/**
 * Structured logs (P5, ADR 0064), in every project. One JSON object per line on standard output, with field names that
 * are part of the contract of every backend language (ADR 0063). Text for people is the default outside production.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

/** apps/api/src/observability/logging.generated.ts */
export function loggingFile(m: ProjectModel): string {
  const tracing = m.observability.tracing;
  return file(`${GENERATED_TS}
// Structured logs (ADR 0064): one JSON object per line. A request is logged by its route template, never by its URL, so
// ids, query values and tokens in an address stay out; bodies, headers, users and client addresses are not logged.
import { ConsoleLogger, type LoggerService } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import { currentContext } from '../common/request-context/request-context.generated.js';
import type { AppConfig } from '../config/configuration.generated.js';${tracing ? "\nimport { currentTraceId } from './tracing.generated.js';" : ''}

type LogConfig = AppConfig['log'];
type Level = LogConfig['level'];
type Fields = Readonly<Record<string, unknown>>;

const RANK: Readonly<Record<Level, number>> = { error: 0, warn: 1, info: 2, debug: 3 };
const LONGEST = 8192;${m.serverless === 'google-cloud-run' ? "\nconst SEVERITY: Readonly<Record<Level, string>> = { error: 'ERROR', warn: 'WARNING', info: 'INFO', debug: 'DEBUG' };" : ''}

/** Where lines go. Tests replace write. */
export const output = { write: (line: string): void => { process.stdout.write(line); } };

/** A second line of defence: credentials that reach a message, such as in the text of a library's error, are removed. */
export function withoutSecrets(text: string): string {
  return text
    .replace(/\\b(Bearer|Basic)\\s+[A-Za-z0-9._~+/-]{8,}=*/gi, '$1 [removed]')
    .replace(/:\\/\\/[^\\s/:@]*:[^\\s/@]+@/g, '://[removed]@');
}

const plain = (_key: string, value: unknown): unknown => {
  if (typeof value === 'string') return withoutSecrets(value.length > LONGEST ? value.slice(0, LONGEST) + '...' : value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) return { name: value.name, message: value.message };
  return value;
};

/** Nest's logger in JSON. A message that is an object becomes fields of the line; the fixed fields always win. */
export class JsonLogger implements LoggerService {
  constructor(private readonly config: LogConfig) {}

  log(message: unknown, ...rest: unknown[]): void { this.entry('info', message, rest); }
  warn(message: unknown, ...rest: unknown[]): void { this.entry('warn', message, rest); }
  debug(message: unknown, ...rest: unknown[]): void { this.entry('debug', message, rest); }
  verbose(message: unknown, ...rest: unknown[]): void { this.entry('debug', message, rest); }
  fatal(message: unknown, ...rest: unknown[]): void { this.entry('error', message, rest); }

  /** Nest calls error(message, stack?, name). */
  error(message: unknown, ...rest: unknown[]): void {
    const stack = rest.length > 1 && typeof rest[0] === 'string' ? rest[0] : message instanceof Error ? message.stack : undefined;
    this.entry('error', message, rest, stack === undefined ? {} : { stack });
  }

  private entry(level: Level, message: unknown, rest: readonly unknown[], extra: Fields = {}): void {
    const name = rest.at(-1);
    const fields = typeof message === 'object' && message !== null && !(message instanceof Error) ? message as Fields : undefined;
    this.write(level, typeof name === 'string' ? name : 'app', fields ? String(fields['message'] ?? 'event') : message instanceof Error ? message.message : String(message), { ...fields, ...extra });
  }

  write(level: Level, logger: string, message: string, fields: Fields): void {
    if (RANK[level] > RANK[this.config.level]) return;
    const line = {${m.serverless === 'google-cloud-run' ? `
      severity: SEVERITY[level], // The name Cloud Logging reads.` : ''}
      requestId: currentContext()?.requestId,${tracing ? '\n      traceId: currentTraceId(),' : ''}
      ...fields,
      time: new Date().toISOString(), level, service: this.config.service, environment: this.config.environment, logger, message,
    };
    let text: string;
    try { text = JSON.stringify(line, plain); } catch { text = JSON.stringify({ time: line.time, level, service: line.service, environment: line.environment, logger, message }, plain); }
    output.write(text + '\\n');
  }
}

const NEST_LEVELS = { error: ['fatal', 'error'], warn: ['fatal', 'error', 'warn'], info: ['fatal', 'error', 'warn', 'log'], debug: ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] } as const;

export function appLogger(config: LogConfig): LoggerService {
  return config.format === 'json' ? new JsonLogger(config) : new ConsoleLogger({ logLevels: [...NEST_LEVELS[config.level]] });
}

/** One line for each answered request. Health checks are left out while they succeed: they would be most of the log. */
export function logRequests(fastify: FastifyInstance, config: LogConfig, logger: LoggerService): void {
  if (!config.requests) return;${tracing ? `
  const traces = new WeakMap<object, string | undefined>();
  fastify.addHook('onRequest', (request, _reply, done) => { traces.set(request, currentTraceId()); done(); });` : ''}
  fastify.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions.url ?? 'unmatched';
    const status = reply.statusCode;
    if (status >= 500 || !route.startsWith('/api/health/')) {
      const ms = Math.round(reply.elapsedTime * 10) / 10;
      const line = { method: request.method, route, status, ms, requestId: String(reply.getHeader('x-request-id') ?? '')${tracing ? ', traceId: traces.get(request)' : ''} };
      const level: Level = status >= 500 ? 'error' : 'info';
      if (logger instanceof JsonLogger) logger.write(level, 'request', 'request', line);
      else if (level === 'error') logger.error(\`\${line.method} \${route} \${status} \${ms} ms \${line.requestId}\`, undefined, 'request');
      else logger.log(\`\${line.method} \${route} \${status} \${ms} ms\`, 'request');
    }
    done();
  });
}
`);
}

/** The logs section of docs/observability.generated.md. */
export function loggingDoc(m: ProjectModel): string {
  return `## Logs

The API writes to standard output: one JSON object per line in production, plain text elsewhere (**LOG_FORMAT**
\`json\` or \`text\`). **LOG_LEVEL** is \`error\`, \`warn\`, \`info\` (default) or \`debug\`. **APP_ENVIRONMENT** names the
deployment, such as \`staging\`, on logs${m.observability.metrics ? ', metrics' : ''}${m.observability.tracing ? ', traces' : ''} (default: NODE_ENV).

| Field | Meaning |
| --- | --- |
| \`time\`, \`level\`, \`message\` | When, how serious, what |
| \`service\`, \`environment\`, \`logger\` | Which service, deployment and part of it |
| \`requestId\`${m.observability.tracing ? ', `traceId`' : ''} | Connects the lines of one request; callers get the id back in \`X-Request-Id\` |
| \`method\`, \`route\`, \`status\`, \`ms\` | On the one line each answered request writes (\`logger\` is \`request\`) |

A request is logged by its route template, so ids and query values stay out. Addresses, users, headers, tokens and
bodies are never logged. Health checks that succeed are left out. \`LOG_REQUESTS=false\` turns the request lines off.
Who did what is in the audit log, not here.
`;
}

/** tests/generated/security/logging.test.ts */
export function loggingTest(m: ProjectModel): string {
  const e = m.entities.find(x => x.actions.includes('read') && !x.publicActions.includes('read')) ?? m.entities[0]!;
  return file(lines(
    GENERATED_TS,
    '// Structured logs (ADR 0064): one JSON line per request, without ids, query values, tokens or addresses.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    "import { JsonLogger, output, withoutSecrets } from '../../../apps/api/src/observability/logging.generated.js';",
    "import { loadConfig } from '../../../apps/api/src/config/configuration.generated.js';",
    '',
    "describe('structured logs', () => {",
    '  let t: TestApp;',
    '  const written: string[] = [];',
    '  const write = output.write;',
    '  const entries = () => written.map(l => JSON.parse(l) as Record<string, unknown>);',
    '  before(async () => {',
    "    Object.assign(process.env, { LOG_FORMAT: 'json', LOG_LEVEL: 'info', APP_ENVIRONMENT: 'staging' });",
    '    output.write = line => { written.push(line); };',
    '    t = await startTestApp();',
    '  });',
    '  after(async () => {',
    '    await t?.close();',
    '    output.write = write;',
    '  });',
    '',
    "  it('write one line for a request, by route template', async () => {",
    '    const id = randomUUID();',
    "    const requestId = 'log-test-' + randomUUID();",
    '    const token = await t.admin();',
    '    written.length = 0;',
    `    const res = await t.request('GET', '/api/${e.resource}/' + id + '?secret=in-the-address', { token, headers: { 'x-request-id': requestId } });`,
    '    await new Promise(r => { setTimeout(r, 50); });',
    "    const mine = entries().filter(l => l['logger'] === 'request' && l['requestId'] === requestId);",
    "    assert.equal(mine.length, 1, 'exactly one line');",
    '    const line = mine[0]!;',
    `    assert.deepEqual([line['level'], line['environment'], line['service'], line['method'], line['route'], line['status']], ['info', 'staging', '${m.name}-api', 'GET', '/api/${e.resource}/:id', res.status]);`,
    "    assert.equal(typeof line['ms'], 'number');",
    "    assert.ok(!Number.isNaN(Date.parse(String(line['time']))));",
    "    const all = written.join('');",
    "    for (const hidden of [id, 'in-the-address', token]) assert.ok(!all.includes(hidden), 'the log holds ' + hidden);",
    '  });',
    '',
    "  it('leave out health checks that succeed', async () => {",
    '    written.length = 0;',
    "    assert.equal((await t.request('GET', '/api/health/live')).status, 200);",
    '    await new Promise(r => { setTimeout(r, 50); });',
    "    assert.deepEqual(entries().filter(l => l['logger'] === 'request'), []);",
    '  });',
    '',
    "  it('keep to one line, to the fixed fields and to the level', () => {",
    '    written.length = 0;',
    "    const logger = new JsonLogger({ ...loadConfig().log, level: 'warn' });",
    "    logger.log('not written', 'Test');",
    "    logger.warn('first\\n{\"level\":\"info\"}', 'Test');",
    "    logger.error({ level: 'info', service: 'other', count: 2 }, 'Test');",
    "    logger.error('failed', 'Error: failed\\n    at somewhere', 'Test');",
    '    const loop: Record<string, unknown> = {};',
    "    loop['self'] = loop;",
    "    logger.warn(loop, 'Test');",
    '    assert.equal(written.length, 4);',
    "    assert.ok(written.every(l => l.indexOf('\\n') === l.length - 1), 'a line break in a message cannot start a new entry');",
    `    assert.deepEqual([entries()[1]!['level'], entries()[1]!['service'], entries()[1]!['count']], ['error', '${m.name}-api', 2]);`,
    "    assert.match(String(entries()[2]!['stack']), /at somewhere/);",
    '  });',
    '',
    "  it('remove credentials from messages', () => {",
    "    assert.equal(withoutSecrets('sent Bearer abcdefgh.ijkl-mnop to postgres://app:hunter2@db/x'), 'sent Bearer [removed] to postgres://[removed]@db/x');",
    '  });',
    '',
    "  it('refuse an unclear setting at start-up', () => {",
    "    for (const [key, value] of [['LOG_FORMAT', 'xml'], ['LOG_LEVEL', 'loud'], ['APP_ENVIRONMENT', 'My Env']] as const) assert.throws(() => loadConfig({ ...process.env, [key]: value }), new RegExp(key));",
    '  });',
    '});',
  ));
}
