/**
 * Messaging (P5, ADR 0031): `integrations.messaging: nats`. A trigger on every entity table records each change in the
 * `outbox_event` table inside the writing transaction (database/schema.ts), so an event exists exactly when its change
 * committed. The outbox relay publishes pending events in order to NATS JetStream (deduplicated by event id) and marks
 * them published; `GET /api/events` streams the caller's events (server-sent events) after the access policies.
 * Events are thin: ids, never field values, so a consumer reads the record through the API, where policies apply.
 */
import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines, q } from '../shared/code.js';
import { consumersRunbookSection } from './consumers.js';

/** The default subject prefix: `sf.<project>` (NATS subject tokens: lower case letters, digits, - and _). */
export const subjectPrefix = (m: ProjectModel): string => `sf.${m.name.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`;
/** JetStream stream name for a prefix. */
export const streamName = (prefix: string): string => `${prefix.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_EVENTS`;
const ACTIONS = ['created', 'updated', 'deleted'] as const;
/** Entities whose rows belong to a tenant (shared tenancy); the rest publish under `global`. */
const tenantScoped = (m: ProjectModel, e: EntityModel): boolean => m.tenancy.mode !== 'single' && e.scope === 'tenant';

/** apps/api/src/messaging/events.generated.ts — event shape, subjects and the resource catalogue. */
export function messagingEvents(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const mqtt = m.messaging?.provider === 'mqtt';
  return file(lines(
    GENERATED_TS,
    `// Change events (ADR 0031): CloudEvents 1.0 (structured JSON) on ${mqtt ? 'MQTT topics' : 'NATS subjects'}`,
    (multi
      ? '// <prefix>.t.<tenant id>.<resource>.<action> for tenant data and <prefix>.global.<resource>.<action> for shared data.'
      : '// <prefix>.<resource>.<action>.') + (mqtt ? ' On MQTT the dots are / (topic levels).' : ''),
    '',
    "export type ChangeAction = 'created' | 'updated' | 'deleted';",
    '',
    '/** The data of a change event: which record changed, never its fields. */',
    'export interface ChangeData {',
    '  readonly resource: string;',
    '  readonly action: ChangeAction;',
    '  readonly id: string;',
    multi ? '  readonly tenantId: string | null;' : undefined,
    '}',
    '',
    'export interface ChangeEvent {',
    "  readonly specversion: '1.0';",
    '  /** The event id: stable across redeliveries and replays, so consumers deduplicate on it. */',
    '  readonly id: string;',
    '  readonly source: string;',
    '  readonly type: string;',
    '  readonly subject: string;',
    '  readonly time: string;',
    "  readonly datacontenttype: 'application/json';",
    m.observability.tracing ? "  /** CloudEvents distributed tracing extension (ADR 0033): the trace of the request that made the change. */\n  readonly traceparent?: string;" : undefined,
    '  readonly data: ChangeData;',
    '}',
    '',
    '/** Entity name (as the outbox trigger records it) -> resource token in subjects and event types. */',
    'export const EVENT_RESOURCES: Readonly<Record<string, { readonly token: string; readonly permission: string; readonly scope: \'tenant\' | \'global\' }>> = {',
    ...m.entities.map(e => `  ${q(e.name)}: { token: ${q(e.kebab)}, permission: ${q(`${e.kebab}:read`)}, scope: ${q(tenantScoped(m, e) ? 'tenant' : 'global')} },`),
    '};',
    '',
    `export const EVENT_ACTIONS: readonly ChangeAction[] = [${ACTIONS.map(q).join(', ')}];`,
    '',
    mqtt
      ? lines(
        '/** MQTT topics: the prefix\'s dots become levels (sf.shop -> sf/shop), and levels are separated by /. */',
        "const SEP = '/';",
        "const ALL = '#';",
        "const base = (prefix: string): string => prefix.split('.').join('/');",
      )
      : lines(
        '/** NATS subjects: tokens separated by dots. */',
        "const SEP = '.';",
        "const ALL = '>';",
        'const base = (prefix: string): string => prefix;',
      ),
    '',
    '/** The subject (topic) an event is published on. */',
    multi
      ? lines(
        'export function eventSubject(prefix: string, token: string, action: ChangeAction, tenantId: string | null): string {',
        "  return [base(prefix), ...(tenantId ? ['t', tenantId] : ['global']), token, action].join(SEP);",
        '}',
        '',
        '/** Subscriptions for one tenant\'s events and shared data. */',
        'export function tenantSubscriptions(prefix: string, tenantId: string | undefined): string[] {',
        "  return [[base(prefix), 'global', ALL].join(SEP), ...(tenantId ? [[base(prefix), 't', tenantId, ALL].join(SEP)] : [])];",
        '}',
      )
      : lines(
        'export function eventSubject(prefix: string, token: string, action: ChangeAction): string {',
        '  return [base(prefix), token, action].join(SEP);',
        '}',
        '',
        '/** The subscription for every event of the project. */',
        'export function allSubscriptions(prefix: string): string[] {',
        '  return [[base(prefix), ALL].join(SEP)];',
        '}',
      ),
    '',
    m.messaging ? lines(
      '/** An event as a consumer receives it (ADR 0039): a CloudEvent, usually from another service. */',
      'export interface IncomingEvent {',
      '  readonly id: string;',
      '  readonly type: string;',
      '  readonly source: string;',
      '  readonly specversion?: string;',
      '  readonly subject?: string;',
      '  readonly time?: string;',
      '  readonly datacontenttype?: string;',
      '  readonly data?: unknown;',
      '}',
      '',
      '/** A consumer of events (apps/api/src/messaging/event-handlers.ts). */',
      'export interface EventHandler {',
      '  /** Stable and unique: names the durable consumer and the inbox rows. 1-64 letters, digits, - or _. */',
      '  readonly name: string;',
      mqtt
        ? "  /** MQTT topic filters to consume, e.g. 'sf/catalog/product/#'. */"
        : "  /** Subjects to consume, e.g. 'sf.catalog.product.>'; all must be in the same stream. */",
      '  readonly subjects: readonly string[];',
      '  /** Runs in a transaction with the inbox row: return to commit and acknowledge, throw to roll back and retry. */',
      "  handle(event: IncomingEvent, manager: import('typeorm').EntityManager): Promise<void>;",
      '}',
      '',
    ) : undefined,
    '/** A row of outbox_event, as the relay and the live-event resume read it. */',
    'export interface OutboxRow {',
    '  readonly id: string;',
    '  readonly event_id: string;',
    '  readonly occurred_at: Date;',
    multi ? '  readonly tenant_id: string | null;' : undefined,
    '  readonly resource: string;',
    '  readonly action: ChangeAction;',
    '  readonly resource_id: string;',
    m.observability.tracing ? '  readonly traceparent: string | null;' : undefined,
    '}',
    '',
    `export const OUTBOX_COLUMNS = ${q(`id, event_id, occurred_at, ${multi ? 'tenant_id, ' : ''}resource, action, resource_id${m.observability.tracing ? ', traceparent' : ''}`)};`,
    '',
    '/** The CloudEvent for an outbox row; undefined for a resource that is no longer generated. */',
    'export function toChangeEvent(row: OutboxRow, prefix: string): ChangeEvent | undefined {',
    '  const resource = EVENT_RESOURCES[row.resource];',
    '  if (!resource) return undefined;',
    '  return {',
    "    specversion: '1.0',",
    '    id: row.event_id,',
    `    source: ${q('/' + m.name)},`,
    '    type: `${prefix}.${resource.token}.${row.action}`,',
    '    subject: row.resource_id,',
    '    time: new Date(row.occurred_at).toISOString(),',
    "    datacontenttype: 'application/json',",
    m.observability.tracing ? '    ...(row.traceparent ? { traceparent: row.traceparent } : {}),' : undefined,
    `    data: { resource: resource.token, action: row.action, id: row.resource_id${multi ? ', tenantId: row.tenant_id' : ''} },`,
    '  };',
    '}',
  ));
}

/** apps/api/src/messaging/broker.generated.ts — the broker connection (NATS JetStream or MQTT 5). */
export function messagingBroker(m: ProjectModel): string {
  return m.messaging?.provider === 'mqtt' ? mqttBroker(m) : natsBroker(m);
}

function natsBroker(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    '// NATS JetStream connection (ADR 0031). The broker is not a system of record: the outbox table is. When the broker is',
    '// unset or unreachable, writes still commit and their events wait in the outbox until the relay can publish them.',
    "import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';",
    "import { connect, type NatsConnection, type Subscription } from '@nats-io/transport-node';",
    "import { jetstream, jetstreamManager, type JetStreamClient } from '@nats-io/jetstream';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    '',
    'const NANOS_PER_SECOND = 1_000_000_000;',
    '',
    '@Injectable()',
    'export class MessagingBroker implements OnModuleInit, OnApplicationShutdown {',
    '  private readonly config = loadConfig().messaging;',
    "  private readonly logger = new Logger('Messaging');",
    '  private connection: NatsConnection | undefined;',
    '  private js: JetStreamClient | undefined;',
    '  private connecting: Promise<void> | undefined;',
    '  private closed = false;',
    '',
    '  get configured(): boolean {',
    '    return this.config.servers !== undefined;',
    '  }',
    '',
    '  /** True while connected and the stream exists. */',
    '  get ready(): boolean {',
    '    return this.js !== undefined && this.connection !== undefined && !this.connection.isClosed();',
    '  }',
    '',
    '  get prefix(): string {',
    '    return this.config.prefix;',
    '  }',
    '',
    '  /** The connection while connected (event consumers, ADR 0039). */',
    '  get nats(): NatsConnection | undefined {',
    '    return this.ready ? this.connection : undefined;',
    '  }',
    '',
    '  onModuleInit(): void {',
    '    // Connect in the background: the API starts (and serves writes) without the broker.',
    '    void this.ensure();',
    '  }',
    '',
    '  /** Connects (once at a time) if not connected; resolves either way. */',
    '  ensure(): Promise<void> {',
    '    if (!this.configured || this.closed || this.ready) return Promise.resolve();',
    '    this.connecting ??= this.open().finally(() => { this.connecting = undefined; });',
    '    return this.connecting;',
    '  }',
    '',
    '  /** Publishes to JetStream, deduplicated on `id` within the stream\'s duplicate window. Throws when not delivered. */',
    '  async publish(subject: string, id: string, payload: string): Promise<void> {',
    '    if (!this.ready) await this.ensure();',
    "    if (!this.js) throw new Error('broker unavailable');",
    '    await this.js.publish(subject, payload, { msgID: id, timeout: this.config.publishTimeoutMs });',
    '  }',
    '',
    '  /** Live subscription (no replay). Undefined when the broker is not connected. */',
    '  subscribe(subject: string, onMessage: (subject: string, payload: string) => void): Subscription | undefined {',
    '    if (!this.ready) return undefined;',
    '    return this.connection!.subscribe(subject, { callback: (err, msg) => { if (!err) onMessage(msg.subject, msg.string()); } });',
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    this.closed = true;',
    '    await this.connection?.drain().catch(() => undefined);',
    '  }',
    '',
    '  private async open(): Promise<void> {',
    '    const c = this.config;',
    '    try {',
    '      const connection = await connect({',
    '        servers: c.servers!,',
    '        ...(c.user !== undefined ? { user: c.user, pass: c.pass } : {}),',
    '        ...(c.tls ? { tls: c.caFile ? { caFile: c.caFile } : {} } : {}),',
    `        name: ${q(m.name + '-api')},`,
    '        timeout: 2000,',
    '        reconnect: true,',
    '        maxReconnectAttempts: -1,',
    '        reconnectTimeWait: 2000,',
    '      });',
    '      const jsm = await jetstreamManager(connection);',
    '      const subjects = [`${c.prefix}.>`];',
    '      try {',
    '        await jsm.streams.info(c.stream);',
    '      } catch {',
    '        // File storage, age and duplicate window from the config. An existing stream is left as it is (operators own it).',
    "        await jsm.streams.add({ name: c.stream, subjects, max_age: c.streamMaxAgeHours * 3600 * NANOS_PER_SECOND, duplicate_window: 120 * NANOS_PER_SECOND });",
    '      }',
    '      this.connection = connection;',
    '      this.js = jetstream(connection);',
    "      void connection.closed().then(() => { this.js = undefined; this.connection = undefined; });",
    '    } catch (err) {',
    "      this.logger.warn({ msg: 'messaging broker unavailable; events wait in the outbox', error: err instanceof Error ? err.message : String(err) });",
    '    }',
    '  }',
    '}',
  ));
}

function mqttBroker(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    '// MQTT 5 connection (ADR 0031). The broker is not a system of record: the outbox table is. Events are published with',
    '// QoS 1 (at least once) and the event id as a user property; MQTT has no broker-side deduplication, so consumers',
    '// deduplicate on the CloudEvents id. When the broker is unset or unreachable, events wait in the outbox.',
    "import { readFileSync } from 'node:fs';",
    "import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';",
    "import { connectAsync, type MqttClient } from 'mqtt';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    '',
    'type Handler = (topic: string, payload: string) => void;',
    '',
    '/** MQTT topic filter match (+ one level, # the rest). */',
    'function matches(filter: string, topic: string): boolean {',
    "  const f = filter.split('/');",
    "  const t = topic.split('/');",
    '  for (let i = 0; i < f.length; i++) {',
    "    if (f[i] === '#') return true;",
    "    if (i >= t.length || (f[i] !== '+' && f[i] !== t[i])) return false;",
    '  }',
    '  return f.length === t.length;',
    '}',
    '',
    '@Injectable()',
    'export class MessagingBroker implements OnModuleInit, OnApplicationShutdown {',
    '  private readonly config = loadConfig().messaging;',
    "  private readonly logger = new Logger('Messaging');",
    '  private client: MqttClient | undefined;',
    '  private connecting: Promise<void> | undefined;',
    '  private closed = false;',
    '  private readonly handlers = new Map<string, Set<Handler>>();',
    '',
    '  get configured(): boolean {',
    '    return this.config.url !== undefined;',
    '  }',
    '',
    '  get ready(): boolean {',
    '    return this.client?.connected === true;',
    '  }',
    '',
    '  get prefix(): string {',
    '    return this.config.prefix;',
    '  }',
    '',
    '  onModuleInit(): void {',
    '    void this.ensure();',
    '  }',
    '',
    '  ensure(): Promise<void> {',
    '    if (!this.configured || this.closed || this.client) return Promise.resolve();',
    '    this.connecting ??= this.open().finally(() => { this.connecting = undefined; });',
    '    return this.connecting;',
    '  }',
    '',
    '  /** QoS 1 publish; throws when not connected or not acknowledged within MESSAGING_PUBLISH_TIMEOUT_MS. */',
    '  async publish(topic: string, id: string, payload: string): Promise<void> {',
    '    await this.ensure();',
    '    const client = this.client;',
    "    if (!client?.connected) throw new Error('broker unavailable');",
    '    let timer: NodeJS.Timeout | undefined;',
    '    try {',
    '      await Promise.race([',
    "        client.publishAsync(topic, payload, { qos: 1, properties: { contentType: 'application/cloudevents+json', userProperties: { 'event-id': id } } }),",
    "        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('publish not acknowledged in time')), this.config.publishTimeoutMs); }),",
    '      ]);',
    '    } finally {',
    '      if (timer) clearTimeout(timer);',
    '    }',
    '  }',
    '',
    '  /** Live subscription (QoS 0, no replay). Undefined when the broker is not connected. */',
    '  subscribe(filter: string, onMessage: Handler): { unsubscribe(): void } | undefined {',
    '    const client = this.client;',
    '    if (!client?.connected) return undefined;',
    '    let set = this.handlers.get(filter);',
    '    if (!set) {',
    '      set = new Set();',
    '      this.handlers.set(filter, set);',
    "      client.subscribe(filter, { qos: 0 }, err => { if (err) this.logger.warn({ msg: 'subscribe failed', error: err.message }); });",
    '    }',
    '    set.add(onMessage);',
    '    return {',
    '      unsubscribe: () => {',
    '        const current = this.handlers.get(filter);',
    '        current?.delete(onMessage);',
    '        if (current && current.size === 0) {',
    '          this.handlers.delete(filter);',
    '          if (this.client?.connected) this.client.unsubscribe(filter);',
    '        }',
    '      },',
    '    };',
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    this.closed = true;',
    '    await this.client?.endAsync().catch(() => undefined);',
    '  }',
    '',
    '  private async open(): Promise<void> {',
    '    const c = this.config;',
    '    try {',
    '      const client = await connectAsync(c.url!, {',
    '        protocolVersion: 5,',
    `        clientId: ${q(m.name + '-api-')} + Math.random().toString(16).slice(2, 10),`,
    '        ...(c.user !== undefined ? { username: c.user, password: c.pass } : {}),',
    '        ...(c.caFile ? { ca: readFileSync(c.caFile) } : {}),',
    '        rejectUnauthorized: true,',
    '        connectTimeout: 2000,',
    '        reconnectPeriod: 2000,',
    '        // Never queue while offline: the outbox is the queue.',
    '        queueQoSZero: false,',
    '      }, false);',
    '      client.on(\'message\', (topic, payload) => {',
    "        const text = payload.toString('utf8');",
    '        for (const [filter, set] of this.handlers) if (matches(filter, topic)) for (const h of set) h(topic, text);',
    '      });',
    "      client.on('error', err => this.logger.warn({ msg: 'messaging broker error', error: err.message }));",
    "      client.on('connect', () => { for (const filter of this.handlers.keys()) client.subscribe(filter, { qos: 0 }); });",
    '      this.client = client;',
    '    } catch (err) {',
    "      this.logger.warn({ msg: 'messaging broker unavailable; events wait in the outbox', error: err instanceof Error ? err.message : String(err) });",
    '    }',
    '  }',
    '}',
  ));
}

/** apps/api/src/messaging/outbox-relay.generated.ts — publishes pending outbox rows in order. */
export function outboxRelay(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Outbox relay (ADR 0031). One relay at a time publishes (a transaction-scoped advisory lock), in id order, so',
    '// consumers see the changes of one record in commit order. A failed publish stops the batch: the row keeps its place',
    '// and is retried with backoff (attempts and last_error record why). Delivery is at least once; consumers deduplicate',
    '// on the event id. Published rows are purged after MESSAGING_OUTBOX_RETENTION_HOURS (the replay window).',
    "import { Injectable, Logger, type OnApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';",
    "import { InjectDataSource } from '@nestjs/typeorm';",
    "import type { DataSource } from 'typeorm';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { MessagingBroker } from './broker.generated.js';",
    "import { OUTBOX_COLUMNS, eventSubject, toChangeEvent, type OutboxRow } from './events.generated.js';",
    m.observability.metrics ? "import { outboxMetrics } from '../observability/metrics.generated.js';" : undefined,
    m.observability.tracing ? "import { withPublishSpan } from '../observability/tracing.generated.js';" : undefined,
    '',
    '/** pg_advisory_xact_lock key of the relay: hashtext of the project name, fixed. */',
    `const RELAY_LOCK = ${q(`${m.name}:outbox-relay`)};`,
    'const PURGE_EVERY_MS = 10 * 60_000;',
    '',
    'export interface RelayResult {',
    '  readonly published: number;',
    '  readonly failed: boolean;',
    '}',
    '',
    '@Injectable()',
    'export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {',
    '  private readonly config = loadConfig().messaging;',
    "  private readonly logger = new Logger('OutboxRelay');",
    '  private timer: NodeJS.Timeout | undefined;',
    '  private running: Promise<RelayResult> | undefined;',
    '  private failures = 0;',
    '  private lastPurge = 0;',
    m.observability.metrics ? '  private lastBacklog = -1;' : undefined,
    '  private stopped = false;',
    '',
    '  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly broker: MessagingBroker) {}',
    '',
    '  onApplicationBootstrap(): void {',
    '    if (this.config.relayEnabled && this.broker.configured) this.schedule(this.config.relayIntervalMs);',
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    this.stopped = true;',
    '    if (this.timer) clearTimeout(this.timer);',
    '    await this.running?.catch(() => undefined);',
    '  }',
    '',
    '  /** One batch: publish pending events in order until one fails. Safe to call concurrently (one runs at a time). */',
    '  runOnce(): Promise<RelayResult> {',
    '    this.running ??= this.batch().finally(() => { this.running = undefined; });',
    '    return this.running;',
    '  }',
    '',
    '  private schedule(delay: number): void {',
    '    if (this.stopped) return;',
    '    this.timer = setTimeout(() => {',
    '      void this.runOnce().then(',
    '        r => {',
    '          this.failures = r.failed ? this.failures + 1 : 0;',
    '          // Full batches go again at once; failures back off up to 30 s.',
    '          this.schedule(r.failed ? Math.min(30_000, this.config.relayIntervalMs * 2 ** this.failures) : r.published >= this.config.relayBatchSize ? 0 : this.config.relayIntervalMs);',
    '        },',
    '        err => {',
    "          this.logger.warn({ msg: 'outbox relay failed', error: err instanceof Error ? err.message : String(err) });",
    '          this.schedule(30_000);',
    '        },',
    '      );',
    '    }, delay);',
    '    this.timer.unref();',
    '  }',
    '',
    '  private async batch(): Promise<RelayResult> {',
    '    const result = await this.dataSource.transaction(async manager => {',
    "      const [{ locked }] = await manager.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [RELAY_LOCK]) as [{ locked: boolean }];",
    '      if (!locked) return { published: 0, failed: false };',
    '      const rows = await manager.query(',
    "        `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE published_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,",
    '        [this.config.relayBatchSize],',
    '      ) as OutboxRow[];',
    '      const done: string[] = [];',
    '      let failed = false;',
    '      for (const row of rows) {',
    '        const event = toChangeEvent(row, this.broker.prefix);',
    '        if (!event) {',
    "          // A resource that is no longer generated (renamed or removed): not publishable, kept for the record.",
    "          await manager.query('UPDATE outbox_event SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [row.id, 'unknown resource']);",
    '          continue;',
    '        }',
    '        const resource = { token: event.data.resource };',
    '        try {',
    m.observability.tracing
      ? `          await withPublishSpan(\`\${resource.token}.\${row.action}\`, row.traceparent, () => this.broker.publish(eventSubject(this.broker.prefix, resource.token, row.action${multi ? ', row.tenant_id' : ''}), row.event_id, JSON.stringify(event)));`
      : `          await this.broker.publish(eventSubject(this.broker.prefix, resource.token, row.action${multi ? ', row.tenant_id' : ''}), row.event_id, JSON.stringify(event));`,
    '          done.push(row.id);',
    '        } catch (err) {',
    '          const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);',
    "          await manager.query('UPDATE outbox_event SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [row.id, message]);",
    m.observability.metrics ? '          outboxMetrics.failures.inc();' : undefined,
    '          failed = true;',
    '          break;',
    '        }',
    '      }',
    "      if (done.length) await manager.query('UPDATE outbox_event SET published_at = now(), last_error = NULL WHERE id = ANY($1::bigint[])', [done]);",
    m.observability.metrics ? '      outboxMetrics.published.inc(done.length);' : undefined,
    '      return { published: done.length, failed };',
    '    });',
    '    if (Date.now() - this.lastPurge > PURGE_EVERY_MS) {',
    '      this.lastPurge = Date.now();',
    "      await this.dataSource.query('DELETE FROM outbox_event WHERE published_at < now() - make_interval(hours => $1)', [this.config.outboxRetentionHours]);",
    '    }',
    m.observability.metrics ? lines(
      '    if (result.published > 0 || result.failed || this.failures > 0 || this.lastBacklog !== 0) {',
      "      const [backlog] = await this.dataSource.query('SELECT count(*)::int AS n, COALESCE(EXTRACT(EPOCH FROM now() - min(occurred_at)), 0)::float8 AS age FROM outbox_event WHERE published_at IS NULL') as [{ n: number; age: number }];",
      '      outboxMetrics.pending.set(backlog.n);',
      '      outboxMetrics.oldestPendingAge.set(backlog.age);',
      '      this.lastBacklog = backlog.n;',
      '    }',
    ) : undefined,
    '    return result;',
    '  }',
    '}',
  ));
}

/** apps/api/src/messaging/events.controller.generated.ts — GET /api/events (server-sent events, resumable). */
export function eventsController(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Live change events for the caller (ADR 0031), as server-sent events. Access is decided when the stream opens, with',
    '// the same policies as reads: an event is sent only for resources the caller may read, owner-scoped resources only to',
    multi ? '// callers who may read every row, and only for the selected tenant (and shared reference data).' : '// callers who may read every row.',
    '// Streams end after MESSAGING_SSE_MAX_SECONDS or when the access token expires, whichever is first; clients reconnect',
    '// with a fresh token and the Last-Event-ID header (EventSource sends it), and the stream first replays what they',
    '// missed from the outbox (ADR 0038). When that is not possible (the event was purged, or more than',
    '// MESSAGING_SSE_RESUME_MAX events were missed) the first event is `resync`: re-read what you show.',
    "import { Controller, Headers, HttpException, HttpStatus, ServiceUnavailableException, Sse, type MessageEvent } from '@nestjs/common';",
    "import * as api from '@nestjs/swagger';",
    "import { InjectDataSource } from '@nestjs/typeorm';",
    "import { Observable } from 'rxjs';",
    "import type { DataSource } from 'typeorm';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { currentContext } from '../common/request-context/request-context.generated.js';",
    "import { RequirePermission } from '../security/decorators.generated.js';",
    "import { POLICIES, currentRoles, isAllowed, rowOwner } from '../security/policies/policies.generated.js';",
    "import { MessagingBroker } from './broker.generated.js';",
    `import { EVENT_RESOURCES, OUTBOX_COLUMNS, ${multi ? 'tenantSubscriptions' : 'allSubscriptions'}, toChangeEvent, type ChangeEvent, type OutboxRow } from './events.generated.js';`,
    '',
    'const HEARTBEAT_MS = 25_000;',
    "const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;",
    '',
    '/** What a resume found: the missed events, or resync when they cannot all be replayed. */',
    "type Resume = { readonly events: ChangeEvent[] } | 'resync';",
    '',
    "@api.ApiTags('events')",
    '@api.ApiBearerAuth()',
    "@Controller('events')",
    'export class EventsController {',
    '  private readonly config = loadConfig().messaging;',
    '  private open = 0;',
    '  private readonly perSubject = new Map<string, number>();',
    '',
    '  constructor(private readonly broker: MessagingBroker, @InjectDataSource() private readonly dataSource: DataSource) {}',
    '',
    '  @Sse()',
    "  @RequirePermission('events:read')",
    "  @api.ApiOperation({ summary: 'Live change events (text/event-stream) for the resources you may read; resumes from Last-Event-ID' })",
    "  @api.ApiHeader({ name: 'Last-Event-ID', required: false, description: 'The id of the last event you received: missed events are replayed first' })",
    "  stream(@Headers('last-event-id') lastEventId?: string): Observable<MessageEvent> {",
    '    const ctx = currentContext();',
    '    const subject = ctx?.principal?.subject ?? \'\';',
    '    const readable = new Set(Object.values(EVENT_RESOURCES).filter(r => {',
    '      const roles = currentRoles(r.permission);',
    '      const allowed = POLICIES[r.permission]?.public === true || isAllowed(roles, r.permission);',
    '      return allowed && rowOwner(r.token, roles, subject) === undefined;',
    '    }).map(r => r.token));',
    "    if (!this.broker.ready) throw new ServiceUnavailableException('Live events are unavailable; try again later.');",
    '    if (this.open >= this.config.sseMaxConnections || (this.perSubject.get(subject) ?? 0) >= this.config.sseMaxPerCaller) {',
    "      throw new HttpException('Too many open event streams.', HttpStatus.TOO_MANY_REQUESTS);",
    '    }',
    '    const prefix = this.broker.prefix;',
    multi
      ? lines(
        '    const tenant = ctx?.tenant?.id;',
        '    const subjects = tenantSubscriptions(prefix, tenant);',
        '    const visible = (event: ChangeEvent): boolean => readable.has(event.data?.resource) && (event.data.tenantId === null || event.data.tenantId === tenant);',
      )
      : lines(
        '    const subjects = allSubscriptions(prefix);',
        '    const visible = (event: ChangeEvent): boolean => readable.has(event.data?.resource);',
      ),
    '    const resumeFrom = lastEventId?.trim();',
    "    const exp = typeof ctx?.principal?.claims['exp'] === 'number' ? (ctx.principal.claims['exp'] as number) * 1000 : Infinity;",
    '    const lifetime = Math.max(1000, Math.min(this.config.sseMaxSeconds * 1000, exp - Date.now()));',
    '    return new Observable<MessageEvent>(observer => {',
    '      this.open += 1;',
    '      this.perSubject.set(subject, (this.perSubject.get(subject) ?? 0) + 1);',
    '      const send = (event: ChangeEvent): void => observer.next({ id: event.id, type: event.type, data: event });',
    '      // Live events are subscribed before the replay is read and held until it is sent, so nothing falls in between;',
    '      // the replayed ids are skipped when the held events go out.',
    '      let held: ChangeEvent[] | undefined = resumeFrom ? [] : undefined;',
    '      let replayed = new Set<string>();',
    '      const subs = subjects.map(s => this.broker.subscribe(s, (_subject, payload) => {',
    '        let event: ChangeEvent;',
    '        try { event = JSON.parse(payload) as ChangeEvent; } catch { return; }',
    '        if (!visible(event)) return;',
    '        if (held) { held.push(event); return; }',
    '        if (replayed.size && replayed.has(event.id)) return;',
    '        send(event);',
    '      }));',
    '      if (subs.some(s => s === undefined)) observer.error(new ServiceUnavailableException(\'Live events are unavailable; try again later.\'));',
    '      if (resumeFrom) {',
    `        void this.missed(resumeFrom${multi ? ', tenant' : ''}).then(r => {`,
    "          if (r === 'resync') observer.next({ type: 'resync', data: '' });",
    '          else for (const event of r.events) if (visible(event)) { replayed.add(event.id); send(event); }',
    '          const pending = held ?? [];',
    '          held = undefined;',
    '          for (const event of pending) if (!replayed.has(event.id)) send(event);',
    '        }, () => {',
    "          observer.next({ type: 'resync', data: '' });",
    '          const pending = held ?? [];',
    '          held = undefined;',
    '          for (const event of pending) send(event);',
    '        });',
    '      }',
    "      const heartbeat = setInterval(() => observer.next({ type: 'heartbeat', data: '' }), HEARTBEAT_MS);",
    '      const end = setTimeout(() => observer.complete(), lifetime);',
    '      return () => {',
    '        clearInterval(heartbeat);',
    '        clearTimeout(end);',
    '        for (const s of subs) s?.unsubscribe();',
    '        replayed = new Set();',
    '        this.open -= 1;',
    '        const left = (this.perSubject.get(subject) ?? 1) - 1;',
    '        if (left > 0) this.perSubject.set(subject, left); else this.perSubject.delete(subject);',
    '      };',
    '    });',
    '  }',
    '',
    '  /**',
    '   * The events after `eventId`, in outbox order (pending ones too: the live stream skips them by id when they arrive).',
    multi ? '   * Only this tenant\'s and shared events count, and an anchor from another tenant is treated as unknown.' : undefined,
    '   */',
    `  private async missed(eventId: string${multi ? ', tenant: string | undefined' : ''}): Promise<Resume> {`,
    "    if (this.config.sseResumeMax === 0 || !UUID.test(eventId)) return 'resync';",
    multi
      ? "    const [anchor] = await this.dataSource.query('SELECT id FROM outbox_event WHERE event_id = $1 AND (tenant_id IS NULL OR tenant_id = $2)', [eventId, tenant ?? null]) as { id: string }[];"
      : "    const [anchor] = await this.dataSource.query('SELECT id FROM outbox_event WHERE event_id = $1', [eventId]) as { id: string }[];",
    "    if (!anchor) return 'resync';",
    '    const rows = await this.dataSource.query(',
    multi
      ? "      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE id > $1 AND (tenant_id IS NULL OR tenant_id = $2) ORDER BY id LIMIT $3`,"
      : "      `SELECT ${OUTBOX_COLUMNS} FROM outbox_event WHERE id > $1 ORDER BY id LIMIT $2`,",
    multi ? '      [anchor.id, tenant ?? null, this.config.sseResumeMax + 1],' : '      [anchor.id, this.config.sseResumeMax + 1],',
    '    ) as OutboxRow[];',
    "    if (rows.length > this.config.sseResumeMax) return 'resync';",
    '    return { events: rows.map(r => toChangeEvent(r, this.broker.prefix)).filter((e): e is ChangeEvent => e !== undefined) };',
    '  }',
    '}',
  ));
}

/** apps/api/src/messaging/messaging.module.generated.ts */
export function messagingModule(consumers = false): string {
  return file(lines(
    GENERATED_TS,
    "import { Global, Module } from '@nestjs/common';",
    "import { MessagingBroker } from './broker.generated.js';",
    consumers ? "import { EventConsumer } from './event-consumer.generated.js';" : undefined,
    "import { EventsController } from './events.controller.generated.js';",
    "import { OutboxRelay } from './outbox-relay.generated.js';",
    '',
    '@Global()',
    consumers
      ? "@Module({ controllers: [EventsController], providers: [MessagingBroker, OutboxRelay, EventConsumer], exports: [MessagingBroker, OutboxRelay, EventConsumer] })"
      : "@Module({ controllers: [EventsController], providers: [MessagingBroker, OutboxRelay], exports: [MessagingBroker, OutboxRelay] })",
    'export class MessagingModule {}',
  ));
}

/** packages/contracts/asyncapi/asyncapi.generated.yaml — AsyncAPI 3.0 for the change events. */
export function asyncapi(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const prefix = subjectPrefix(m);
  const mqtt = m.messaging?.provider === 'mqtt';
  const sep = mqtt ? '/' : '.';
  const base = mqtt ? prefix.split('.').join('/') : prefix;
  const channel = (e: EntityModel, a: string) => [base, ...(tenantScoped(m, e) ? ['t', '{tenantId}'] : multi ? ['global'] : []), e.kebab, a].join(sep);
  const out: string[] = [
    GENERATED_HASH,
    `# Change events of ${m.title} (ADR 0031). The subject prefix is MESSAGING_SUBJECT_PREFIX (default ${prefix}${mqtt ? `, topic ${base}` : ''}).`,
    "asyncapi: '3.0.0'",
    'info:',
    `  title: ${JSON.stringify(m.title + ' events')}`,
    "  version: '1.0.0'",
    '  description: >-',
    '    Thin change events (ids only) published from the transactional outbox, at least once and in commit order.',
    '    Deduplicate on the CloudEvents id. Read the record through the REST API, where the access policies apply.',
    'defaultContentType: application/cloudevents+json',
    'servers:',
    ...(mqtt
      ? ['  mqtt:', '    host: mqtt:1883', '    protocol: mqtt', "    protocolVersion: '5'"]
      : ['  nats:', '    host: nats:4222', '    protocol: nats']),
    '    description: The project broker (MESSAGING_URL). Production uses TLS and credentials.',
    'channels:',
  ];
  for (const e of m.entities) for (const a of ACTIONS) {
    out.push(
      `  ${e.kebab}.${a}:`,
      `    address: ${channel(e, a)}`,
      ...(tenantScoped(m, e) ? ['    parameters:', '      tenantId:', '        description: The tenant the record belongs to.'] : []),
      '    messages:',
      '      change:',
      "        $ref: '#/components/messages/change'",
    );
  }
  out.push('operations:');
  for (const e of m.entities) for (const a of ACTIONS) {
    out.push(
      `  publish-${e.kebab}-${a}:`,
      '    action: send',
      `    summary: ${JSON.stringify(`${e.name} ${a}`)}`,
      '    channel:',
      `      $ref: '#/channels/${e.kebab}.${a}'`,
    );
  }
  out.push(
    'components:',
    '  messages:',
    '    change:',
    '      name: change',
    '      payload:',
    '        $ref: \'#/components/schemas/ChangeEvent\'',
    '  schemas:',
    '    ChangeEvent:',
    '      type: object',
    '      additionalProperties: false',
    '      required: [specversion, id, source, type, subject, time, datacontenttype, data]',
    '      properties:',
    "        specversion: { type: string, const: '1.0' }",
    '        id: { type: string, format: uuid, description: Stable event id (deduplicate on it). }',
    `        source: { type: string, const: ${JSON.stringify('/' + m.name)} }`,
    '        type: { type: string, description: "<prefix>.<resource>.<action>" }',
    '        subject: { type: string, format: uuid, description: The id of the changed record. }',
    '        time: { type: string, format: date-time }',
    '        datacontenttype: { type: string, const: application/json }',
    ...(m.observability.tracing ? ["        traceparent: { type: string, pattern: '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$', description: W3C trace context of the change (CloudEvents distributed tracing extension). }"] : []),
    '        data:',
    '          type: object',
    '          additionalProperties: false',
    `          required: [resource, action, id${multi ? ', tenantId' : ''}]`,
    '          properties:',
    `            resource: { type: string, enum: [${m.entities.map(e => e.kebab).join(', ')}] }`,
    `            action: { type: string, enum: [${ACTIONS.join(', ')}] }`,
    '            id: { type: string, format: uuid }',
    ...(multi ? ["            tenantId: { type: [string, 'null'], format: uuid }"] : []),
  );
  return file(out.join('\n'));
}

/** disaster-recovery/messaging/replay-events.generated.sh — republish events after a broker loss. */
export function replayEventsScript(m: ProjectModel): string {
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Replays change events after the broker lost them (ADR 0031): marks the outbox events since a point in time as pending,
# and the outbox relay publishes them again in order. Consumers deduplicate on the event id, so a replay is safe.
# Only events still in the outbox can be replayed (MESSAGING_OUTBOX_RETENTION_HOURS, default 168 hours).
# Usage: DATABASE_URL=... replay-events.generated.sh <since, ISO 8601, e.g. 2027-01-05T10:00:00Z>
#   CONFIRM_REPLAY=yes is required (the relay republishes everything since then).
set -euo pipefail
umask 077
PSQL="\${PSQL:-psql}"
log() { printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
command -v "$PSQL" >/dev/null 2>&1 || die "psql is required"
since="\${1:-}"
[[ "$since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?Z$ ]] || die "give the time to replay from as UTC ISO 8601, e.g. 2027-01-05T10:00:00Z"
[ -n "\${DATABASE_URL:-}" ] || die "DATABASE_URL is required"
oldest="$("$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "SELECT COALESCE(min(occurred_at)::text, 'none') FROM outbox_event")"
# psql variables (:'since') are quoted by psql; they apply to statements read from stdin, not to -c.
count="$("$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -v since="$since" <<<"SELECT count(*) FROM outbox_event WHERE occurred_at >= :'since'::timestamptz AND published_at IS NOT NULL")"
log "events to replay since $since: $count (oldest event kept: $oldest)"
[ "\${CONFIRM_REPLAY:-}" = yes ] || die "set CONFIRM_REPLAY=yes to mark them for republishing"
"$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -q -v since="$since" <<'SQL'
BEGIN;
UPDATE outbox_event SET published_at = NULL, attempts = 0, last_error = NULL WHERE occurred_at >= :'since'::timestamptz AND published_at IS NOT NULL;
INSERT INTO audit_log (action, resource, outcome, details) VALUES ('dr.events_replay', 'outbox_event', 'success', json_build_object('since', :'since'));
COMMIT;
SQL
log "marked; the outbox relay republishes them (watch: SELECT count(*) FROM outbox_event WHERE published_at IS NULL)"
`);
}

/** disaster-recovery/runbooks/messaging-recovery.md */
export function messagingRunbook(m: ProjectModel): string {
  const prefix = subjectPrefix(m);
  const mqtt = m.messaging?.provider === 'mqtt';
  const topic = prefix.split('.').join('/');
  const where = mqtt ? `an MQTT 5 broker (QoS 1, topics \`${topic}/#\`)` : `NATS JetStream (stream \`${streamName(prefix)}\`, subjects \`${prefix}.>\`)`;
  const lost = mqtt
    ? '## Broker data lost (broker rebuilt empty, or consumers missed events while offline)\n\n1. Bring the broker up. MQTT keeps no history for new subscribers, so events published while a consumer was away\n   without a persistent session are gone from the broker.'
    : '## Broker data lost (stream deleted or broker rebuilt empty)\n\n1. Bring the broker up. The API recreates the stream on connect if it is missing.';
  const rights = mqtt
    ? `The API's broker user needs publish rights on \`${topic}/#\` and subscribe rights on \`${topic}/#\` (live events). Give\nconsumers read-only ACLs on their topics. Rotate the password in MESSAGING_URL and on the broker together.`
    : `The API's broker user needs publish rights on \`${prefix}.>\`, subscribe rights on \`${prefix}.>\` (live events) and\nJetStream rights to create the stream. Rotate the password in MESSAGING_URL and on the broker together.`;
  return file(`# Messaging recovery (${m.title})

Change events (ADR 0031) are recorded in the \`outbox_event\` table by the same transaction as the change, then
published to ${where}. The database is the system of
record: the broker can be lost and rebuilt without losing an event that is still in the outbox.

## Signals

- \`SELECT count(*), min(occurred_at), max(attempts) FROM outbox_event WHERE published_at IS NULL\` grows: the relay
  cannot publish. \`last_error\` on the oldest pending row says why. Writes keep working meanwhile.
- \`GET /api/events\` answers 503: the API is not connected to the broker.

## Broker down or unreachable

1. Nothing to do for the data: events wait in the outbox, in order. Fix the broker or the network (MESSAGING_URL).
2. When the broker is back, the relay publishes the backlog within seconds (it retries with backoff up to 30 s).
3. Check: the pending count above drops to 0.

${lost}
2. Find when the loss began (the broker's last good backup or the incident start), as UTC.
3. Replay from then: \`DATABASE_URL=... CONFIRM_REPLAY=yes disaster-recovery/messaging/replay-events.generated.sh <since>\`.
   Consumers deduplicate on the event id, so overlapping a little is safe. The replay is recorded in \`audit_log\`.
4. Only events still in the outbox can be replayed: published rows are kept for MESSAGING_OUTBOX_RETENTION_HOURS
   (default 168). For older losses, consumers resynchronise from the REST API.

## Database restored (backup or point in time)

The outbox is restored with the data, so events match the restored state: events after the restore point are gone
with their changes. Consumers that saw those events must resynchronise the affected records from the REST API (the
event ids they saw will not come again). A tenant restore deletes and re-inserts the tenant's rows, which records
\`deleted\` and \`created\` events for them, unless the restore had to run with triggers off (cyclic foreign keys):
then announce the restore to consumers and let them resynchronise that tenant.

${consumersRunbookSection(m.messaging?.provider === 'mqtt')}\n\n## Credentials

${rights}
`);
}

/** tests/generated/messaging/outbox.test.ts — the outbox, the relay and the live stream against real NATS. */
export function messagingTest(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const e = m.entities.find(x => !x.exampleBlocker && x.actions.includes('create') && x.actions.includes('delete') && x.policy.rows === 'all' && (!multi || x.scope === 'tenant'));
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('messaging outbox', () => {", "  it.skip('needs an entity that can be created and deleted (none in this model)', () => {});", '});'));
  const mqtt = m.messaging?.provider === 'mqtt';
  const sep = mqtt ? '/' : '.';
  const root = mqtt ? 'TOPIC' : 'PREFIX';
  const subjectOf = (action: string) => multi ? `\`\${${root}}${sep}t${sep}\${t.tenantId}${sep}${e.kebab}${sep}${action}\`` : `\`\${${root}}${sep}${e.kebab}${sep}${action}\``;
  return file(lines(
    GENERATED_TS,
    `// Messaging (${mqtt ? 'MQTT 5' : 'NATS JetStream'}, ADR 0031) against a real server in TEST_MESSAGING_URL: every committed change has exactly`,
    '// one outbox event, rolled back changes have none, writes succeed while the broker is down, and the relay publishes',
    '// in order, deduplicated, on the right subject; GET /api/events streams it to callers who may read it.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    mqtt
      ? "import { connectAsync, type MqttClient } from 'mqtt';"
      : lines(
        "import { connect, type NatsConnection } from '@nats-io/transport-node';",
        "import { jetstreamManager } from '@nats-io/jetstream';",
      ),
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { insert${e.name}, ${e.camel}Body } from '../support/fixtures.generated.js';`,
    "import { MessagingBroker } from '../../../apps/api/src/messaging/broker.generated.js';",
    "import { OutboxRelay } from '../../../apps/api/src/messaging/outbox-relay.generated.js';",
    '',
    "const URL_ = process.env['TEST_MESSAGING_URL'];",
    "const PREFIX = 'sftest.' + randomUUID().slice(0, 8);",
    mqtt ? "const TOPIC = PREFIX.split('.').join('/');" : undefined,
    `const BASE = '/api/${e.resource}';`,
    '',
    "// CI must run this suite: there a missing TEST_MESSAGING_URL fails instead of skipping.",
    `const SKIP = URL_ || process.env['CI'] === 'true' ? false : 'set TEST_MESSAGING_URL to a disposable ${mqtt ? 'MQTT 5 broker' : 'NATS server with JetStream'}';`,
    '',
    'interface Row { event_id: string; action: string; resource_id: string; published_at: Date | null; attempts: number }',
    '',
    "describe('messaging outbox', { skip: SKIP }, () => {",
    '  let t: TestApp;',
    mqtt ? '  let nc: MqttClient;' : '  let nc: NatsConnection;',
    '  let relay: OutboxRelay;',
    '  let broker: MessagingBroker;',
    '  let admin: string;',
    '  const rows = async (id: string) => await t.dataSource.query(',
    "    'SELECT event_id, action, resource_id, published_at, attempts FROM outbox_event WHERE resource_id = $1 ORDER BY id', [id]) as Row[];",
    '',
    '  before(async () => {',
    "    assert.ok(URL_, 'TEST_MESSAGING_URL is required in CI');",
    "    t = await startTestApp({ MESSAGING_URL: URL_!, MESSAGING_SUBJECT_PREFIX: PREFIX, MESSAGING_RELAY_ENABLED: 'false' });",
    '    await t.reset();',
    '    admin = await t.admin();',
    '    broker = t.app.get(MessagingBroker);',
    '    relay = t.app.get(OutboxRelay);',
    '    await broker.ensure();',
    "    assert.ok(broker.ready, 'the API connects to the broker');",
    '    const u = new URL(URL_!);',
    mqtt
      ? "    nc = await connectAsync(URL_!, { protocolVersion: 5, connectTimeout: 3000, reconnectPeriod: 0, ...(u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : {}) });"
      : "    nc = await connect({ servers: `${u.hostname}:${u.port || '4222'}`, ...(u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : {}) });",
    '    // Publish what earlier suites left in the outbox, so each test sees only its own events.',
    '    while ((await relay.runOnce()).published > 0) { /* drain */ }',
    '  });',
    '',
    '  after(async () => {',
    mqtt ? '    await nc?.endAsync();' : '    await nc?.close();',
    '    await t?.close();',
    '  });',
    '',
    "  it('records exactly one event per committed change, in the same transaction', async () => {",
    `    const created = await insert${e.name}(t.dataSource);`,
    '    const events = await rows(created.id);',
    "    assert.deepEqual(events.map(r => r.action), ['created']);",
    '    assert.equal(events[0]!.published_at, null);',
    '  });',
    '',
    "  it('records nothing for a change that rolls back', async () => {",
    `    const created = await insert${e.name}(t.dataSource);`,
    `    await assert.rejects(t.dataSource.transaction(async manager => {`,
    `      await manager.query('DELETE FROM "${e.table}" WHERE id = $1', [created.id]);`,
    "      throw new Error('roll back');",
    '    }), /roll back/);',
    "    assert.deepEqual((await rows(created.id)).map(r => r.action), ['created']);",
    '  });',
    '',
    "  it('keeps writes working and events pending while the broker is down', async () => {",
    '    const publish = broker.publish.bind(broker);',
    "    broker.publish = async () => { throw new Error('broker down (test)'); };",
    '    try {',
    `      const res = await t.request('POST', BASE, { token: admin, body: await ${e.camel}Body(t.dataSource) });`,
    "      assert.equal(res.status, 201, JSON.stringify(res.body));",
    '      const id = (res.body as { id: string }).id;',
    '      const r = await relay.runOnce();',
    '      assert.equal(r.failed, true);',
    '      const pending = await t.dataSource.query(\'SELECT attempts, last_error FROM outbox_event WHERE published_at IS NULL ORDER BY id LIMIT 1\') as { attempts: number; last_error: string }[];',
    '      assert.equal(pending[0]!.attempts, 1);',
    '      assert.match(pending[0]!.last_error, /broker down/);',
    "      assert.deepEqual((await rows(id)).map(r => r.published_at), [null]);",
    '    } finally {',
    '      broker.publish = publish;',
    '    }',
    '    while ((await relay.runOnce()).published > 0) { /* drain */ }',
    "    assert.equal((await t.dataSource.query('SELECT count(*)::int AS n FROM outbox_event WHERE published_at IS NULL'))[0].n, 0);",
    '  });',
    '',
    "  it('publishes in commit order on the record\\'s subject, once per event id', async () => {",
    '    const seen: { brokerSubject: string; id: string; type: string; data: { id: string; action: string } }[] = [];',
    mqtt
      ? lines(
        "    const onMessage = (topic: string, payload: Buffer): void => { seen.push({ ...JSON.parse(payload.toString('utf8')), brokerSubject: topic }); };",
        "    nc.on('message', onMessage);",
        '    await nc.subscribeAsync(`${TOPIC}/#`, { qos: 1 });',
      )
      : '    const sub = nc.subscribe(`${PREFIX}.>`, { callback: (_err, msg) => { seen.push({ ...JSON.parse(msg.string()), brokerSubject: msg.subject }); } });',
    `    const created = await insert${e.name}(t.dataSource);`,
    `    const res = await t.request('DELETE', \`\${BASE}/\${created.id}\`, { token: admin });`,
    '    assert.ok(res.status === 204 || res.status === 200, JSON.stringify(res.body));',
    '    await relay.runOnce();',
    mqtt ? undefined : '    await nc.flush();',
    `    await new Promise(resolve => setTimeout(resolve, ${mqtt ? 500 : 200}));`,
    '    const mine = seen.filter(s => s.data.id === created.id);',
    "    assert.deepEqual(mine.map(s => s.data.action), ['created', 'deleted']);",
    `    assert.deepEqual(mine.map(s => s.brokerSubject), [${subjectOf('created')}, ${subjectOf('deleted')}]);`,
    `    assert.equal(mine[0]!.type, \`\${PREFIX}.${e.kebab}.created\`);`,
    '    const events = await rows(created.id);',
    '    assert.deepEqual(mine.map(s => s.id), events.map(r => r.event_id));',
    mqtt
      ? lines(
        '    // A replay (the DR replay script) republishes with the same ids, in order, so consumers can deduplicate.',
        "    await t.dataSource.query('UPDATE outbox_event SET published_at = NULL WHERE resource_id = $1', [created.id]);",
        '    assert.equal((await relay.runOnce()).published, 2);',
        '    await new Promise(resolve => setTimeout(resolve, 500));',
        '    const again = seen.filter(s => s.data.id === created.id);',
        '    assert.deepEqual(again.map(s => s.id), [...events.map(r => r.event_id), ...events.map(r => r.event_id)]);',
        "    nc.off('message', onMessage);",
        '    await nc.unsubscribeAsync(`${TOPIC}/#`);',
      )
      : lines(
        '    // A replay (the DR replay script) republishes with the same ids: the stream stores each event once.',
        '    const jsm = await jetstreamManager(nc);',
        "    const stream = (await jsm.streams.find(`${PREFIX}.>`));",
        '    const before = (await jsm.streams.info(stream)).state.messages;',
        "    await t.dataSource.query('UPDATE outbox_event SET published_at = NULL WHERE resource_id = $1', [created.id]);",
        '    assert.equal((await relay.runOnce()).published, 2);',
        '    assert.equal((await jsm.streams.info(stream)).state.messages, before);',
        '    sub.unsubscribe();',
        '    await jsm.streams.delete(stream);',
      ),
    '  });',
    '',
    "  it('streams events to callers who may read them, and refuses callers who may not', async () => {",
    '    await broker.ensure();',
    "    await t.app.listen(0, '127.0.0.1');",
    '    const url = (await t.app.getUrl()).replace(\'[::1]\', \'127.0.0.1\') + \'/api/events\';',
    `    const headers = { authorization: \`Bearer \${admin}\`${multi ? `, ${q(m.tenancy.header.toLowerCase())}: t.tenantId` : ''} };`,
    "    const denied = await fetch(url, { headers: { ...headers, authorization: `Bearer ${await t.token([])}` } });",
    '    assert.equal(denied.status, 403);',
    '    await denied.body?.cancel();',
    '    const controller = new AbortController();',
    '    const res = await fetch(url, { headers, signal: controller.signal });',
    '    assert.equal(res.status, 200);',
    "    assert.match(res.headers.get('content-type') ?? '', /text\\/event-stream/);",
    '    const reader = res.body!.getReader();',
    '    await new Promise(resolve => setTimeout(resolve, 200));',
    `    const created = await insert${e.name}(t.dataSource);`,
    '    await relay.runOnce();',
    "    let text = '';",
    '    const deadline = Date.now() + 5000;',
    '    while (!text.includes(created.id) && Date.now() < deadline) {',
    '      const chunk = await Promise.race([reader.read(), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 500))]);',
    '      if (chunk && !chunk.done) text += new TextDecoder().decode(chunk.value);',
    '    }',
    '    controller.abort();',
    '    assert.ok(text.includes(created.id), \'the event reaches the stream\');',
    `    assert.match(text, /event: [^\\n]*\\.${e.kebab}\\.created/);`,
    '  });',
    '',
    "  it('replays missed events after Last-Event-ID, and asks for a resync when it cannot', async () => {",
    '    const url = (await t.app.getUrl()).replace(\'[::1]\', \'127.0.0.1\') + \'/api/events\';',
    `    const headers = { authorization: \`Bearer \${admin}\`${multi ? `, ${q(m.tenancy.header.toLowerCase())}: t.tenantId` : ''} };`,
    '    const read = async (last: string, until: (text: string) => boolean): Promise<string> => {',
    '      const controller = new AbortController();',
    "      const res = await fetch(url, { headers: { ...headers, 'last-event-id': last }, signal: controller.signal });",
    '      assert.equal(res.status, 200);',
    '      const reader = res.body!.getReader();',
    "      let text = '';",
    '      const deadline = Date.now() + 5000;',
    '      while (!until(text) && Date.now() < deadline) {',
    '        const chunk = await Promise.race([reader.read(), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 500))]);',
    '        if (chunk && !chunk.done) text += new TextDecoder().decode(chunk.value);',
    '      }',
    '      controller.abort();',
    '      return text;',
    '    };',
    `    const first = await insert${e.name}(t.dataSource);`,
    `    const second = await insert${e.name}(t.dataSource);`,
    '    await relay.runOnce();',
    '    const [anchor] = await rows(first.id);',
    '    // No new writes: the missed event comes from the outbox, with its original id.',
    '    const replay = await read(anchor!.event_id, text => text.includes(second.id));',
    "    assert.ok(replay.includes(second.id), 'the missed event is replayed');",
    '    const [missed] = await rows(second.id);',
    '    assert.ok(replay.includes(`id: ${missed!.event_id}`));',
    "    assert.ok(!replay.includes(`\"id\":\"${first.id}\"`), 'events up to Last-Event-ID are not sent again');",
    "    const unknown = await read(randomUUID(), text => text.includes('event: resync'));",
    "    assert.match(unknown, /event: resync/);",
    '  });',
    '});',
  ));
}
