/**
 * Live system status for administrators (P5, ADR 0066): what this instance and the services it depends on are doing, as
 * one answer or as a stream. Not generated for serverless targets, where an instance is frozen between requests.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

const multi = (m: ProjectModel): boolean => m.tenancy.mode !== 'single';

/** Whether the project has the status API. */
export const hasSystemStatus = (m: ProjectModel): boolean => m.serverless === undefined;

/** Infrastructure is shared by all tenants, so with tenants only the platform role sees it. */
export function systemStatusRoute(m: ProjectModel): { readonly controller: string; readonly path: string; readonly permission: string; readonly role: string } {
  const area = multi(m) ? 'platform' : 'admin';
  return { controller: `${area}/status`, path: `/api/${area}/status`, permission: `${area}:status`, role: multi(m) ? m.tenancy.platformRole : 'ROLE_ADMIN' };
}

interface Probe { readonly name: string; readonly kind: string; readonly type: string; readonly from: string; readonly ask: string }

function probes(m: ProjectModel): readonly Probe[] {
  return [
    ...(m.cache ? [{ name: 'cache', kind: m.cache.provider, type: 'CacheService', from: '../cache/cache.service.generated.js', ask: 'x => x.enabled ? x.ping() : undefined' }] : []),
    ...(m.messaging ? [{ name: 'messaging', kind: m.messaging.provider, type: 'MessagingBroker', from: '../messaging/broker.generated.js', ask: 'x => x.configured ? Promise.resolve(x.ready) : undefined' }] : []),
    ...(m.search ? [{ name: 'search', kind: 'elasticsearch', type: 'SearchClient', from: '../search/search-client.generated.js', ask: 'x => x.configured ? x.ping() : undefined' }] : []),
    ...(m.storage ? [{ name: 'storage', kind: 's3', type: 'ObjectStorage', from: '../storage/object-storage.generated.js', ask: 'x => x.ping()' }] : []),
    ...(m.documents ? [{ name: 'documents', kind: 'mongodb', type: 'MongoStore', from: '../documents/mongo-store.generated.js', ask: 'x => x.ping()' }] : []),
  ];
}

/** apps/api/src/observability/system-status.generated.ts */
export function systemStatusFile(m: ProjectModel): string {
  const asked = probes(m);
  return file(`${GENERATED_TS}
// Live system status (ADR 0066): this instance's load and whether the services it needs answer. It holds no addresses,
// versions, credentials or error texts. One look at the services is shared by everybody who asks within two seconds.
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';${asked.length ? "\nimport { ModuleRef } from '@nestjs/core';" : ''}
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { loadConfig } from '../config/configuration.generated.js';
${asked.map(p => `import { ${p.type} } from '${p.from}';\n`).join('')}
export interface DependencyStatus {
  name: string;
  kind: string;
  /** off: not configured in this deployment. */
  status: 'up' | 'down' | 'off';
  /** How long the answer took, when there was one. */
  ms: number | null;
}

export interface SystemStatus {
  time: string;
  service: string;
  environment: string;
  /** Random name of this instance: behind a load balancer each answer describes one of them. */
  instance: string;
  startedAt: string;
  uptimeSeconds: number;
  /** degraded: at least one service that is configured does not answer. */
  status: 'up' | 'degraded';
  load: {
    /** 100 is one processor core. */
    cpuPercent: number;
    memoryMb: number;
    /** What the container may use; null without a limit. */
    memoryLimitMb: number | null;
    /** The longest time the process answered nobody, over the last measurement. */
    longestPauseMs: number;
  };
  /** Over the last minute, on this instance. */
  requests: { count: number; clientErrors: number; serverErrors: number; meanMs: number };
  dependencies: DependencyStatus[];
}

interface Second { at: number; count: number; clientErrors: number; serverErrors: number; ms: number }

const MB = 1_048_576;
const MEASURE_MS = 2_000;
const PATIENCE_MS = 2_000;
const FRESH_MS = 2_000;
const MINUTE = 60;

@Injectable()
export class SystemStatusService implements OnModuleInit, OnApplicationShutdown {
  private readonly log = loadConfig().log;
  private readonly instance = randomUUID().slice(0, 8);
  private readonly startedAt = new Date();
  private readonly seconds: Second[] = Array.from({ length: MINUTE }, () => ({ at: 0, count: 0, clientErrors: 0, serverErrors: 0, ms: 0 }));
  private readonly pauses = monitorEventLoopDelay({ resolution: 20 });
  private measured = { cpuPercent: 0, longestPauseMs: 0 };
  private lastCpu = process.cpuUsage();
  private lastMeasure = performance.now();
  private timer: NodeJS.Timeout | undefined;
  private latest: { at: number; answer: Promise<DependencyStatus[]> } | undefined;

  constructor(@InjectDataSource() private readonly dataSource: DataSource${asked.length ? ', private readonly modules: ModuleRef' : ''}) {}

  onModuleInit(): void {
    this.pauses.enable();
    this.timer = setInterval(() => { this.measure(); }, MEASURE_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
    this.pauses.disable();
  }

  /** Counts one answered request. */
  record(status: number, ms: number): void {
    const now = Math.floor(Date.now() / 1000);
    const second = this.seconds[now % MINUTE]!;
    if (second.at !== now) Object.assign(second, { at: now, count: 0, clientErrors: 0, serverErrors: 0, ms: 0 });
    second.count += 1;
    second.ms += ms;
    if (status >= 500) second.serverErrors += 1;
    else if (status >= 400) second.clientErrors += 1;
  }

  async read(): Promise<SystemStatus> {
    const dependencies = await this.dependencies();
    const limit = process.constrainedMemory();
    return {
      time: new Date().toISOString(),
      service: this.log.service,
      environment: this.log.environment,
      instance: this.instance,
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt.getTime()) / 1000),
      status: dependencies.some(d => d.status === 'down') ? 'degraded' : 'up',
      load: {
        ...this.measured,
        memoryMb: Math.round(process.memoryUsage.rss() / MB),
        // Without a limit the system reports 0 or a number beyond any real memory.
        memoryLimitMb: limit > 0 && limit < 2 ** 50 ? Math.round(limit / MB) : null,
      },
      requests: this.lastMinute(),
      dependencies,
    };
  }

  private measure(): void {
    const now = performance.now();
    const cpu = process.cpuUsage(this.lastCpu);
    this.measured = {
      cpuPercent: Math.round((cpu.user + cpu.system) / 10 / (now - this.lastMeasure)),
      longestPauseMs: Math.max(0, Math.round(this.pauses.max / 1e6) - 20),
    };
    this.lastCpu = process.cpuUsage();
    this.lastMeasure = now;
    this.pauses.reset();
  }

  private lastMinute(): SystemStatus['requests'] {
    const from = Math.floor(Date.now() / 1000) - MINUTE;
    const sum = { count: 0, clientErrors: 0, serverErrors: 0, ms: 0 };
    for (const s of this.seconds) {
      if (s.at <= from) continue;
      sum.count += s.count;
      sum.clientErrors += s.clientErrors;
      sum.serverErrors += s.serverErrors;
      sum.ms += s.ms;
    }
    return { count: sum.count, clientErrors: sum.clientErrors, serverErrors: sum.serverErrors, meanMs: sum.count ? Math.round(sum.ms / sum.count) : 0 };
  }

  private dependencies(): Promise<DependencyStatus[]> {
    if (!this.latest || Date.now() - this.latest.at > FRESH_MS) {
      this.latest = { at: Date.now(), answer: Promise.all([
        this.probe('database', 'postgresql', this.dataSource.query('SELECT 1').then(() => true)),
${asked.map(p => `        this.probe('${p.name}', '${p.kind}', this.ask(${p.type}, ${p.ask})),\n`).join('')}      ]) };
    }
    return this.latest.answer;
  }
${asked.length ? `
  private ask<T>(type: new (...args: never[]) => T, question: (service: T) => Promise<boolean> | undefined): Promise<boolean> | undefined {
    return question(this.modules.get<T>(type, { strict: false }));
  }
` : ''}
  private async probe(name: string, kind: string, answer: Promise<boolean> | undefined): Promise<DependencyStatus> {
    if (!answer) return { name, kind, status: 'off', ms: null };
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<boolean>(resolve => { timer = setTimeout(() => { resolve(false); }, PATIENCE_MS); });
    const up = await Promise.race([answer.catch(() => false), patience]);
    clearTimeout(timer);
    return { name, kind, status: up ? 'up' : 'down', ms: up ? Math.round((performance.now() - started) * 10) / 10 : null };
  }
}
`);
}

/** apps/api/src/observability/system-status.controller.generated.ts */
export function systemStatusController(m: ProjectModel): string {
  const r = systemStatusRoute(m);
  return file(`${GENERATED_TS}
// The status API (ADR 0066): ${r.role} only. The stream sends a status every two seconds and ends after 15 minutes or when
// the token expires, whichever is first, so a role that was taken away stops working there too.
import { type BeforeApplicationShutdown, Controller, Get, HttpException, HttpStatus, type MessageEvent, Sse } from '@nestjs/common';
import * as api from '@nestjs/swagger';
import { Observable, Subject, takeUntil } from 'rxjs';
import { currentContext } from '../common/request-context/request-context.generated.js';
import { RequirePermission${multi(m) ? ', TenantScope' : ''} } from '../security/decorators.generated.js';
import { SystemStatusService, type SystemStatus } from './system-status.generated.js';

const EVERY_MS = 2_000;
const LONGEST_MS = 900_000;
const MAX_STREAMS = 20;

@api.ApiTags('${multi(m) ? 'Platform' : 'Admin'}')
@api.ApiBearerAuth()
${multi(m) ? "@TenantScope('none')\n" : ''}@Controller('${r.controller}')
export class SystemStatusController implements BeforeApplicationShutdown {
  private readonly closing = new Subject<void>();
  private open = 0;

  constructor(private readonly system: SystemStatusService) {}

  @Get()
  @RequirePermission('${r.permission}')
  @api.ApiOkResponse({ description: 'Load, requests of the last minute and the services this instance depends on' })
  @api.ApiForbiddenResponse({ description: 'Needs ${r.role}' })
  read(): Promise<SystemStatus> {
    return this.system.read();
  }

  @Sse('stream')
  @RequirePermission('${r.permission}')
  @api.ApiOperation({ summary: 'The same status every two seconds (text/event-stream, event type status)' })
  stream(): Observable<MessageEvent> {
    if (this.open >= MAX_STREAMS) throw new HttpException('Too many open status streams. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    const expires = currentContext()?.principal?.claims['exp'];
    const lifetime = Math.min(LONGEST_MS, typeof expires === 'number' ? Math.max(1000, expires * 1000 - Date.now()) : LONGEST_MS);
    return new Observable<MessageEvent>(observer => {
      this.open += 1;
      const send = (): void => { this.system.read().then(data => { observer.next({ type: 'status', data }); }, (err: unknown) => { observer.error(err); }); };
      send();
      const timer = setInterval(send, EVERY_MS);
      const end = setTimeout(() => { observer.complete(); }, lifetime);
      return () => {
        this.open -= 1;
        clearInterval(timer);
        clearTimeout(end);
      };
    }).pipe(takeUntil(this.closing));
  }

  /** Open streams would keep the server from closing. */
  beforeApplicationShutdown(): void {
    this.closing.next();
  }
}
`);
}

/** apps/api/src/observability/system-status.module.generated.ts */
export function systemStatusModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { SystemStatusController } from './system-status.controller.generated.js';",
    "import { SystemStatusService } from './system-status.generated.js';",
    '',
    '@Module({ controllers: [SystemStatusController], providers: [SystemStatusService], exports: [SystemStatusService] })',
    'export class SystemStatusModule {}',
  ));
}

/** The status part of the OpenAPI contract. */
export function systemStatusSchemas(): Record<string, unknown> {
  const text = { type: 'string' };
  const whole = { type: 'integer' };
  const object = (properties: Record<string, unknown>) => ({ type: 'object', required: Object.keys(properties), properties });
  return {
    DependencyStatus: object({ name: text, kind: text, status: { type: 'string', enum: ['up', 'down', 'off'] }, ms: { type: 'number', nullable: true } }),
    SystemStatus: object({
      time: { type: 'string', format: 'date-time' }, service: text, environment: text, instance: text,
      startedAt: { type: 'string', format: 'date-time' }, uptimeSeconds: whole, status: { type: 'string', enum: ['up', 'degraded'] },
      load: object({ cpuPercent: whole, memoryMb: whole, memoryLimitMb: { type: 'integer', nullable: true }, longestPauseMs: whole }),
      requests: object({ count: whole, clientErrors: whole, serverErrors: whole, meanMs: whole }),
      dependencies: { type: 'array', items: { $ref: '#/components/schemas/DependencyStatus' } },
    }),
  };
}

/** tests/generated/security/system-status.test.ts */
export function systemStatusTest(m: ProjectModel): string {
  const r = systemStatusRoute(m);
  const none = multi(m) ? ', tenant: null' : '';
  const names = ['database', ...probes(m).map(p => p.name)];
  return file(lines(
    GENERATED_TS,
    `// Live system status (ADR 0066): ${r.role} only, one answer or a stream, with nothing an attacker could use.`,
    "import assert from 'node:assert/strict';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    "import { SystemStatusService, type SystemStatus } from '../../../apps/api/src/observability/system-status.generated.js';",
    '',
    "describe('system status', () => {",
    `  const PATH = '${r.path}';`,
    '  let t: TestApp;',
    '  let token: string;',
    `  before(async () => { t = await startTestApp(); token = await t.${multi(m) ? 'platformAdmin' : 'admin'}(); });`,
    '  let closing: Promise<void> | undefined;',
    '  after(async () => { await (closing ?? t?.close()); });',
    '',
    `  it('needs ${r.role}, for the answer and for the stream', async () => {`,
    "    for (const path of [PATH, PATH + '/stream']) {",
    `      assert.equal((await t.request('GET', path${none ? ', { tenant: null }' : ''})).status, 401, path);`,
    `      assert.equal((await t.request('GET', path, { token: await t.${multi(m) ? 'admin()' : "token(['ROLE_USER'])"}${none} })).status, 403, path);`,
    '    }',
    '  });',
    '',
    "  it('reports load, the requests of the last minute and every dependency', async () => {",
    `    for (let i = 0; i < 3; i++) await t.request('GET', PATH${none ? ', { tenant: null }' : ''});`,
    `    const res = await t.request('GET', PATH, { token${none} });`,
    '    assert.equal(res.status, 200);',
    '    const s = res.body as SystemStatus;',
    `    assert.deepEqual([s.service, s.environment], ['${m.name}-api', 'test']);`,
    "    assert.ok(s.load.memoryMb > 0 && s.uptimeSeconds >= 0 && s.requests.count >= 3 && s.requests.clientErrors >= 3, JSON.stringify(s));",
    `    assert.deepEqual(s.dependencies.map(d => d.name), [${names.map(n => `'${n}'`).join(', ')}]);`,
    "    assert.equal(s.dependencies[0]?.status, 'up');",
    "    assert.equal(s.status, s.dependencies.some(d => d.status === 'down') ? 'degraded' : 'up');",
    "    assert.ok(!/:\\/\\/|password|postgres:/i.test(JSON.stringify(s)), 'no addresses or credentials');",
    '  });',
    '',
    "  it('says degraded when a service does not answer, without the reason', async () => {",
    '    const service = t.app.get(SystemStatusService);',
    '    const inside = service as unknown as { dataSource: { query(sql: string): Promise<unknown> }; latest: unknown };',
    '    const real = inside.dataSource;',
    "    inside.dataSource = { query: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.7')) };",
    '    inside.latest = undefined;',
    '    try {',
    '      const s = await service.read();',
    "      assert.deepEqual([s.status, s.dependencies[0]?.status, s.dependencies[0]?.ms], ['degraded', 'down', null]);",
    "      assert.ok(!JSON.stringify(s).includes('10.0.0.7'));",
    '    } finally {',
    '      inside.dataSource = real;',
    '      inside.latest = undefined;',
    '    }',
    '  });',
    '',
    "  it('streams the status, and closing the application ends the stream', async () => {",
    `    const base = await t.app.listen({ port: 0, host: '127.0.0.1' }).then(() => t.app.getUrl());`,
    `    const res = await fetch(base + PATH + '/stream', { headers: { authorization: 'Bearer ' + token } });`,
    '    assert.equal(res.status, 200);',
    "    assert.match(res.headers.get('content-type') ?? '', /^text\\/event-stream/);",
    '    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();',
    "    let text = '';",
    "    while (text.split('event: status').length < 3) {",
    '      const { done, value } = await reader.read();',
    "      assert.ok(!done, 'the stream goes on');",
    '      text += value;',
    '    }',
    "    const first = JSON.parse(/^data: (.*)$/m.exec(text)![1]!) as SystemStatus;",
    `    assert.equal(first.service, '${m.name}-api');`,
    '    closing = t.close();',
    '    while (!(await reader.read()).done) { /* the rest of the stream */ }',
    '    await closing;',
    '  });',
    '});',
  ));
}
