/**
 * The broadcast service (ADR 0073): stores a broadcast with one delivery for each tenant, and delivers them over all replicas.
 * One rule keeps the order: a delivery is never started when a newer one for the same record of the same tenant exists.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { tenantLookup } from '../tenancy/tenant-lookup.js';
import { broadcastTargets } from './model.js';

/** apps/api/src/broadcast/broadcast-targets.generated.ts */
export function broadcastTargetsFile(m: ProjectModel): string {
  const targets = broadcastTargets(m);
  const at = (kebab: string, path: string) => `'../modules/${m.domain}/entities/${kebab}/${path}'`;
  return file(lines(
    GENERATED_TS,
    '// The @Federated entities a platform administrator can save in many tenants at once (ADR 0073).',
    "import type { Type } from '@nestjs/common';",
    ...targets.flatMap(({ entity: e }) => [
      `import { Create${e.name}Dto } from ${at(e.kebab, `dto/create-${e.kebab}.dto.generated.js`)};`,
      `import { ${e.name} } from ${at(e.kebab, `models/${e.kebab}.entity.generated.js`)};`,
      `import { ${e.name}Service } from ${at(e.kebab, `services/${e.kebab}.service.js`)};`,
    ]),
    '',
    '/** What a broadcast uses of an entity service. */',
    'export interface BroadcastSaver {',
    '  create(body: object): Promise<unknown>;',
    '  replace(id: string, body: object): Promise<unknown>;',
    '}',
    '',
    'export interface BroadcastTarget {',
    '  readonly entity: Type<{ id: string }>;',
    '  readonly service: Type<BroadcastSaver>;',
    '  readonly body: Type<object>;',
    '  /** Name of the entity in the policies. */',
    '  readonly policy: string;',
    '  /** Unique fields: one of them says which record of a tenant is meant. */',
    '  readonly matches: readonly string[];',
    '  /** References to records of one tenant, which mean nothing in another. */',
    '  readonly refused: readonly string[];',
    '}',
    '',
    'export const BROADCAST_TARGETS = {',
    ...targets.map(({ entity: e, matches, refused }) =>
      `  ${q(e.resource)}: { entity: ${e.name}, service: ${e.name}Service, body: Create${e.name}Dto, policy: ${q(e.kebab)}, matches: [${matches.map(f => q(f.name)).join(', ')}], refused: [${refused.map(q).join(', ')}] },`),
    '} as const satisfies Record<string, BroadcastTarget>;',
    '',
    'export type BroadcastResource = keyof typeof BROADCAST_TARGETS;',
  ));
}

/** apps/api/src/broadcast/broadcast.service.generated.ts */
export function broadcastService(m: ProjectModel): string {
  const versioned = m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid';
  return file(`${GENERATED_TS}
// Broadcasts (ADR 0073): saves one record in many tenants. The request stores the broadcast with one delivery for each tenant;
// every replica delivers what waits, each tenant in its own transaction and with its own result. A delivery holds a lease, so
// it is tried again when its process dies. It may therefore run twice, which gives the same record.
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, type BeforeApplicationShutdown, HttpException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, ValidationPipe } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.generated.js';
import { currentContext, runWithContext, type TenantSelection } from '../common/request-context/request-context.generated.js';
import { VALIDATION } from '../common/validation/validation-options.generated.js';
import { loadConfig } from '../config/configuration.generated.js';${versioned ? "\nimport { TENANT_SCHEMA_VERSION } from '../database/tenant-databases.generated.js';" : ''}
import { UnitOfWork } from '../database/unit-of-work.generated.js';
import { readOnlyFields } from '../security/policies/policies.generated.js';
import { BROADCAST_TARGETS, type BroadcastResource, type BroadcastSaver, type BroadcastTarget } from './broadcast-targets.generated.js';

export type DeliveryStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'superseded';

export interface BroadcastView {
  id: string;
  resource: string;
  match: string;
  value: string;
  createdAt: string;
  createdBy: string | null;
  /** How many tenants are at which point. */
  tenants: Record<DeliveryStatus, number>;
}

export interface DeliveryView {
  tenantId: string;
  status: DeliveryStatus;
  attempts: number;
  finishedAt: string | null;
  error: string | null;
}

interface Delivery {
  id: string;
  broadcast_id: string;
  tenant_id: string;
  attempts: number;
}

const PLATFORM_ROLE = ${q(m.tenancy.platformRole)};
const STATUSES: readonly DeliveryStatus[] = ['queued', 'running', 'succeeded', 'failed', 'skipped', 'superseded'];
const MAX_ATTEMPTS = 8;
/** One record is saved well within this time (statements have a time limit). */
const LEASE_SECONDS = 300;
const HOUR = 3_600_000;
/** Another delivery for the same record of the same tenant that came later. */
const NEWER = 'SELECT 1 FROM broadcast_delivery n WHERE n.tenant_id = d.tenant_id AND n.target = d.target AND n.id > d.id';

/** The rows of a query that changes data: the driver returns them with a count. */
const changed = <T>(result: unknown): T[] => (result as [T[], number])[0];
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 500);
/** An answer that will not change by itself. A conflict may: somebody can save the same record at the same moment. */
const final = (error: unknown): boolean => error instanceof HttpException && error.getStatus() < 500 && ![409, 429].includes(error.getStatus());

@Injectable()
export class BroadcastService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly config = loadConfig().broadcast;
  private readonly logger = new Logger('Broadcast');
  private readonly body = new ValidationPipe(VALIDATION);
  private timer: NodeJS.Timeout | undefined;
  private polling: Promise<unknown> | undefined;
  private stopping = false;
  private purgedAt = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource, private readonly unitOfWork: UnitOfWork,
    private readonly modules: ModuleRef, private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.worker) return;
    this.timer = setInterval(() => { this.poll(); }, this.config.pollMs);
    this.timer.unref();
  }

  /** Finishes what has begun while the database is still connected. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.polling;
  }

  /** Checks the record as a create would, then stores it for the tenants (default: every active tenant). */
  async request(resource: BroadcastResource, match: string, record: unknown, tenants?: readonly string[]): Promise<BroadcastView> {
    const target: BroadcastTarget = BROADCAST_TARGETS[resource];
    if (!target.matches.includes(match)) throw new BadRequestException(\`match must be one of \${target.matches.join(', ')}.\`);
    const body = await this.body.transform(record, { type: 'body', metatype: target.body }) as Record<string, unknown>;
    const given = (name: string): boolean => body[name] !== undefined && body[name] !== null;
    if (!given(match)) throw new BadRequestException(\`The record needs a value for \${match}: it says which record is meant in each tenant.\`);
    const own = target.refused.filter(given);
    if (own.length) throw new BadRequestException(\`Leave out \${own.join(', ')}: it refers to a record of one tenant.\`);
    const locked = readOnlyFields(target.policy, [PLATFORM_ROLE]).filter(given);
    if (locked.length) throw new BadRequestException(\`You may not set \${locked.join(', ')}.\`);
    const value = String(body[match]).slice(0, 255);
    const key = createHash('sha256').update(JSON.stringify([resource, match, body[match]])).digest('hex');
    const createdBy = currentContext()?.principal?.subject ?? null;

    const id = await this.dataSource.transaction(async manager => {
      const [row] = await manager.query(
        'INSERT INTO broadcast (resource, match_field, match_value, record, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [resource, match, value, JSON.stringify(body), createdBy],
      ) as [{ id: string }];
      const rows: unknown[] = await manager.query(
        \`INSERT INTO broadcast_delivery (broadcast_id, tenant_id, target)
         SELECT $1, id, $2 FROM tenant WHERE status = 'active' AND ($3::uuid[] IS NULL OR id = ANY($3)) ORDER BY id RETURNING id\`,
        [row.id, key, tenants ?? null],
      );
      if (tenants && rows.length !== tenants.length) throw new BadRequestException('Every tenant must exist and be active.');
      return row.id;
    });
    const view = await this.find(id);
    await this.audit.security('broadcast.requested', 'success', { id, resource, match, value, tenants: view.tenants.queued });
    if (this.timer) this.poll();
    return view;
  }

  async list(limit: number): Promise<BroadcastView[]> {
    return this.views('ORDER BY created_at DESC, id LIMIT $1', [limit]);
  }

  async find(id: string): Promise<BroadcastView> {
    const [view] = await this.views('WHERE id = $1', [id]);
    if (!view) throw new NotFoundException('There is no broadcast with this id.');
    return view;
  }

  /** The result for each tenant, in the order of their ids. */
  async deliveries(id: string, limit: number, after?: string, status?: DeliveryStatus): Promise<DeliveryView[]> {
    await this.find(id);
    const rows: { tenant_id: string; status: DeliveryStatus; attempts: number; finished_at: Date | null; last_error: string | null }[] = await this.dataSource.query(
      \`SELECT tenant_id, status, attempts, finished_at, last_error FROM broadcast_delivery
       WHERE broadcast_id = $1 AND ($3::uuid IS NULL OR tenant_id > $3) AND ($4::text IS NULL OR status = $4) ORDER BY tenant_id LIMIT $2\`,
      [id, limit, after ?? null, status ?? null],
    );
    return rows.map(r => ({ tenantId: r.tenant_id, status: r.status, attempts: r.attempts, finishedAt: r.finished_at === null ? null : new Date(r.finished_at).toISOString(), error: r.last_error }));
  }

  /** Tries the failed and skipped tenants again. A tenant that got a newer version of the record keeps that one. */
  async retry(id: string): Promise<BroadcastView> {
    await this.find(id);
    const rows = changed<unknown>(await this.dataSource.query("UPDATE broadcast_delivery SET status = 'queued', attempts = 0, run_after = now(), finished_at = NULL, last_error = NULL WHERE broadcast_id = $1 AND status IN ('failed', 'skipped') RETURNING id", [id]));
    await this.audit.security('broadcast.retried', 'success', { id, tenants: rows.length });
    if (this.timer) this.poll();
    return this.find(id);
  }

  /** Delivers what waits, with BROADCAST_CONCURRENCY tenants at a time. Returns the number of attempts. */
  async pass(): Promise<number> {
    await this.dataSource.query(
      "UPDATE broadcast_delivery SET status = CASE WHEN attempts < $1 THEN 'queued' ELSE 'failed' END, finished_at = CASE WHEN attempts < $1 THEN NULL ELSE now() END, last_error = 'The process stopped while it worked.', lock_token = NULL, locked_until = NULL WHERE status = 'running' AND locked_until < now()",
      [MAX_ATTEMPTS],
    );
    await this.dataSource.query(\`UPDATE broadcast_delivery d SET status = 'superseded', finished_at = now() WHERE d.status = 'queued' AND EXISTS (\${NEWER})\`);
    let attempts = 0;
    await Promise.all(Array.from({ length: this.config.concurrency }, async () => {
      while (!this.stopping) {
        const token = randomUUID();
        const delivery = await this.claim(token);
        if (!delivery) return;
        attempts += 1;
        await this.attempt(delivery, token);
      }
    }));
    return attempts;
  }

  private poll(): void {
    this.polling ??= this.pass().then(() => this.purge())
      .catch((error: unknown) => { this.logger.warn({ msg: 'broadcast pass failed', error: message(error) }); })
      .finally(() => { this.polling = undefined; });
  }

  private async claim(token: string): Promise<Delivery | undefined> {
    const [row] = changed<Delivery>(await this.dataSource.query(
      \`UPDATE broadcast_delivery SET status = 'running', attempts = attempts + 1, lock_token = $1, locked_until = now() + make_interval(secs => $2)
       WHERE id = (SELECT d.id FROM broadcast_delivery d WHERE d.status = 'queued' AND d.run_after <= now() AND NOT EXISTS (\${NEWER})
         AND NOT EXISTS (SELECT 1 FROM broadcast_delivery r WHERE r.tenant_id = d.tenant_id AND r.target = d.target AND r.status = 'running')
         ORDER BY d.run_after, d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED)
       RETURNING id, broadcast_id, tenant_id, attempts\`,
      [token, LEASE_SECONDS],
    ));
    return row;
  }

  /** One attempt, from the claim to the saved outcome. */
  private async attempt(delivery: Delivery, token: string): Promise<void> {
    let status: DeliveryStatus;
    let error: string | null = null;
    try {
      status = await this.deliver(delivery);
    } catch (reason) {
      error = message(reason);
      status = final(reason) || delivery.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
    }
    const entry = { msg: 'broadcast delivery', broadcast: delivery.broadcast_id, tenant: delivery.tenant_id, attempt: delivery.attempts, status, ...(error === null ? {} : { error }) };
    if (status === 'failed') this.logger.error(entry); else if (status === 'queued') this.logger.warn(entry);
    const waitMs = status === 'queued' ? Math.min(HOUR, this.config.retryMs * 2 ** (delivery.attempts - 1)) : 0;
    await this.dataSource.query(
      \`UPDATE broadcast_delivery SET status = $3::varchar, last_error = $4, run_after = now() + make_interval(secs => $5 / 1000.0),
         finished_at = CASE WHEN $3::varchar = 'queued' THEN NULL ELSE now() END, lock_token = NULL, locked_until = NULL WHERE id = $1 AND lock_token = $2\`,
      [delivery.id, token, status, error, waitMs],
    );
  }

  /** Saves the record in the tenant through the entity service, so every rule and quota of the tenant applies. */
  private async deliver(delivery: Delivery): Promise<'succeeded' | 'skipped'> {
    const [broadcast] = await this.dataSource.query('SELECT resource, match_field, record, created_by FROM broadcast WHERE id = $1', [delivery.broadcast_id]) as { resource: string; match_field: string; record: Record<string, unknown>; created_by: string | null }[];
    if (!broadcast || !Object.hasOwn(BROADCAST_TARGETS, broadcast.resource)) throw new BadRequestException('This version of the application does not broadcast this resource.');
    const target: BroadcastTarget = BROADCAST_TARGETS[broadcast.resource as BroadcastResource];
    const tenant = await this.tenant(delivery.tenant_id, []);
    if (!tenant) return 'skipped';
    const { match_field: match, record } = broadcast;
    const context = { requestId: delivery.broadcast_id, ip: 'broadcast', principal: { subject: broadcast.created_by ?? 'broadcast', roles: [PLATFORM_ROLE], claims: {} }, tenant };
    await runWithContext(context, async () => {
      // Checked again: the application may have been updated since the request.
      const body = await this.body.transform(record, { type: 'body', metatype: target.body }) as object;
      const service: BroadcastSaver = this.modules.get(target.service, { strict: false });
      const stored = await this.unitOfWork.run(manager => manager.findOne<{ id: string }>(target.entity, { where: { [match]: record[match] }, select: { id: true } }));
      if (stored) await service.replace(stored.id, body); else await service.create(body);
    });
    return 'succeeded';
  }

  private async views(clause: string, values: unknown[]): Promise<BroadcastView[]> {
    const rows: { id: string; resource: string; match_field: string; match_value: string; created_at: Date; created_by: string | null }[] = await this.dataSource.query(
      \`SELECT id, resource, match_field, match_value, created_at, created_by FROM broadcast \${clause}\`, values,
    );
    const counts: { broadcast_id: string; status: DeliveryStatus; n: number }[] = await this.dataSource.query(
      'SELECT broadcast_id, status, count(*)::int AS n FROM broadcast_delivery WHERE broadcast_id = ANY($1) GROUP BY broadcast_id, status', [rows.map(r => r.id)],
    );
    return rows.map(r => ({
      id: r.id, resource: r.resource, match: r.match_field, value: r.match_value, createdAt: new Date(r.created_at).toISOString(), createdBy: r.created_by,
      tenants: Object.fromEntries(STATUSES.map(s => [s, counts.find(c => c.broadcast_id === r.id && c.status === s)?.n ?? 0])) as Record<DeliveryStatus, number>,
    }));
  }

  /** Forgets finished broadcasts after BROADCAST_RETENTION_DAYS, at most once an hour. */
  private async purge(): Promise<void> {
    if (Date.now() - this.purgedAt < HOUR) return;
    this.purgedAt = Date.now();
    await this.dataSource.query(
      \`WITH old AS (SELECT id FROM broadcast b WHERE created_at < now() - make_interval(days => $1)
         AND NOT EXISTS (SELECT 1 FROM broadcast_delivery d WHERE d.broadcast_id = b.id AND d.status IN ('queued', 'running'))),
       gone AS (DELETE FROM broadcast_delivery WHERE broadcast_id IN (SELECT id FROM old))
       DELETE FROM broadcast WHERE id IN (SELECT id FROM old)\`,
      [this.config.retentionDays],
    );
  }
${tenantLookup(m)}}
`);
}
