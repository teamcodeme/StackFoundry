/**
 * The job runner (ADR 0071): plans, claims and runs jobs over all replicas with two tables and no other service.
 * `scheduled_job` has one row for each job with its next time; `job_run` has one row for each run.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';

/** How a run finds its tenant: the columns of the registry that decide whether the tenant can be served now. */
function tenantLookup(m: ProjectModel): string {
  const { mode } = m.tenancy;
  if (mode === 'single') return '';
  const versioned = mode === 'database' || mode === 'hybrid';
  const ready = mode === 'hybrid' ? "row.placement === 'shared' || (row.placement === 'dedicated' && row.schema_version === TENANT_SCHEMA_VERSION)" : 'row.schema_version === TENANT_SCHEMA_VERSION';
  return `
  /** The tenant of a run as the tenant guard would select it; undefined when the tenant is gone or suspended. */
  private async tenant(id: string, roles: readonly string[]): Promise<TenantSelection | undefined> {
    const [row] = await this.dataSource.query(
      'SELECT status, quotas${versioned ? ', schema_version' : ''}${mode === 'hybrid' ? ', placement' : ''} FROM tenant WHERE id = $1', [id],
    ) as { status: string; quotas: Record<string, number>${versioned ? '; schema_version: number' : ''}${mode === 'hybrid' ? "; placement: 'shared' | 'dedicated' | 'moving'" : ''} }[];
    if (row?.status !== 'active') return undefined;${versioned ? `
    if (!(${ready})) throw new Error('The tenant is being ${mode === 'hybrid' ? 'moved or ' : ''}upgraded.');` : ''}
    return { id, roles, quotas: { ...row.quotas }${mode === 'hybrid' ? ", placement: row.placement === 'dedicated' ? 'dedicated' : 'shared'" : ''} };
  }
`;
}

/** apps/api/src/jobs/job-runner.generated.ts */
export function jobRunner(m: ProjectModel): string {
  const { mode } = m.tenancy;
  const multi = mode !== 'single';
  const versioned = mode === 'database' || mode === 'hybrid';
  const metrics = m.observability.metrics;
  /** One run at a time for each job, and with tenants for each job and tenant. */
  const same = (a: string, b: string) => `${a}.job = ${b}.job${multi ? ` AND ${a}.tenant_id IS NOT DISTINCT FROM ${b}.tenant_id` : ''}`;
  return file(`${GENERATED_TS}
// Job runner (ADR 0071). Every replica looks for due jobs. The row of a job in scheduled_job is locked while its runs are
// planned or claimed, so a time is planned once and a job never runs twice at the same time. A run holds a lease that is
// renewed while it works; when the process dies the lease ends and another replica tries the run again.
import { randomUUID } from 'node:crypto';
import { type BeforeApplicationShutdown, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { runWithContext, type RequestContext${multi ? ', type TenantSelection' : ''} } from '../common/request-context/request-context.generated.js';
import { loadConfig } from '../config/configuration.generated.js';${versioned ? "\nimport { TENANT_SCHEMA_VERSION } from '../database/tenant-databases.generated.js';" : ''}
import { UnitOfWork } from '../database/unit-of-work.generated.js';${metrics ? "\nimport { observeJob } from '../observability/metrics.generated.js';" : ''}
import type { JobContext, JobDefinition } from './job.types.generated.js';
import { JOBS } from './jobs.js';
import { Schedule } from './schedule.generated.js';

export type JobRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';
/** How one attempt ended. \`retry\`: it failed and is tried again later; \`stopped\`: this process is shutting down. */
export type JobOutcome = 'succeeded' | 'failed' | 'skipped' | 'retry' | 'stopped';

export interface JobRunView {
  id: string;
  job: string;${multi ? '\n  tenantId: string | null;' : ''}
  trigger: 'schedule' | 'manual';
  status: JobRunStatus;
  dueAt: string;
  attempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  requestedBy: string | null;
}

export interface JobView {
  name: string;
  schedule: string;
  timeZone: string;${multi ? '\n  forEachTenant: boolean;' : ''}
  nextRunAt: string | null;
  queued: number;
  running: number;
  lastRun: JobRunView | null;
}

interface Job {
  readonly definition: JobDefinition;
  readonly schedule: Schedule;
  readonly attempts: number;
  readonly timeoutMs: number;
}

interface RunRow {
  id: string;
  job: string;${multi ? '\n  tenant_id: string | null;' : ''}
  trigger: 'schedule' | 'manual';
  status: JobRunStatus;
  due_at: Date;
  attempts: number;
  started_at: Date | null;
  finished_at: Date | null;
  last_error: string | null;
  requested_by: string | null;
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const RUN = 'id, job, ${multi ? 'tenant_id, ' : ''}trigger, status, due_at, attempts, started_at, finished_at, last_error, requested_by';
const HOUR = 3_600_000;
/** How long a job has to stop after its signal is aborted, before the runner goes on without it. */
const STOP_MS = 5_000;
/** An external trigger starts nothing new after this time, so that its request ends. */
const TRIGGER_MS = 10 * 60_000;

/** The rows of a query that changes data: the driver returns them with a count. */
const changed = <T>(result: unknown): T[] => (result as [T[], number])[0];
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 500);
const iso = (at: Date | null): string | null => at === null ? null : new Date(at).toISOString();
const view = (r: RunRow): JobRunView => ({
  id: r.id, job: r.job, ${multi ? 'tenantId: r.tenant_id, ' : ''}trigger: r.trigger, status: r.status, dueAt: new Date(r.due_at).toISOString(), attempts: r.attempts,
  startedAt: iso(r.started_at), finishedAt: iso(r.finished_at), error: r.last_error, requestedBy: r.requested_by,
});

@Injectable()
export class JobRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly config = loadConfig().jobs;
  private readonly logger = new Logger('JobRunner');
  private readonly active = new Map<string, { readonly controller: AbortController; readonly done: Promise<JobOutcome> }>();
  private jobs = new Map<string, Job>();
  private registered = false;
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private polling: Promise<unknown> | undefined;
  private purgedAt = 0;

  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly unitOfWork: UnitOfWork, private readonly modules: ModuleRef) {
    this.useJobs(JOBS);
  }

  onApplicationBootstrap(): void {
    if (!this.config.scheduler || this.jobs.size === 0) return;
    this.timer = setInterval(() => { this.poll(); }, this.config.pollMs);
    this.timer.unref();
    this.poll();
  }

  /** Stops the running jobs while the database is still connected. Another replica tries them again. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.polling;
    for (const { controller } of this.active.values()) controller.abort(new Error('The process is stopping.'));
    await Promise.all([...this.active.values()].map(run => run.done));
  }

  /** Replaces the jobs (tests). Throws when a definition is wrong, so that the application does not start with it. */
  useJobs(definitions: readonly JobDefinition[]): void {
    const jobs = new Map<string, Job>();
    for (const definition of definitions) {
      const { name, attempts = 3, timeoutMs = 600_000 } = definition;
      if (!NAME.test(name)) throw new Error(\`job name \${JSON.stringify(name)} must be 1-64 lower-case letters, digits and -\`);
      if (jobs.has(name)) throw new Error(\`job \${name} is defined twice\`);
      if (!Number.isInteger(attempts) || attempts < 1 || attempts > 20) throw new Error(\`job \${name}: attempts must be 1 to 20\`);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 24 * HOUR) throw new Error(\`job \${name}: timeoutMs must be 1 second to 24 hours\`);
      let schedule: Schedule;
      try { schedule = new Schedule(definition.schedule, definition.timeZone ?? 'UTC'); } catch (error) { throw new Error(\`job \${name}: \${message(error)}\`, { cause: error }); }
      jobs.set(name, { definition, schedule, attempts, timeoutMs });
    }
    this.jobs = jobs;
    this.registered = false;
  }

  /** Plans what is due and starts what this replica has room for. Returns the attempts it started. */
  async pass(): Promise<Promise<JobOutcome>[]> {
    if (!this.registered) await this.register();
    const started: Promise<JobOutcome>[] = [];
    const work: { name: string }[] = await this.dataSource.query(
      \`SELECT name FROM scheduled_job WHERE name = ANY($1) AND next_run_at <= now()
       UNION SELECT job FROM job_run WHERE job = ANY($1) AND ((status = 'queued' AND run_after <= now()) OR (status = 'running' AND locked_until < now()))\`,
      [[...this.jobs.keys()]],
    );
    for (const { name } of work) {
      const job = this.jobs.get(name)!;
      await this.recover(job);
      await this.plan(job);
      while (!this.stopping && this.active.size < this.config.concurrency) {
        const run = await this.claim(job);
        if (!run) break;
        started.push(this.start(job, run));
      }
    }
    return started;
  }

  /** For an external scheduler: runs everything that is due and waits for it. */
  async runDue(): Promise<{ succeeded: number; failed: number; skipped: number }> {
    const count = { succeeded: 0, failed: 0, skipped: 0 };
    const until = Date.now() + TRIGGER_MS;
    while (Date.now() < until) {
      const started = await this.pass();
      if (started.length === 0) break;
      for (const outcome of await Promise.all(started)) count[outcome === 'succeeded' || outcome === 'skipped' ? outcome : 'failed'] += 1;
    }
    await this.purge();
    return count;
  }

  /** The definition of a job, or undefined when the application does not have it. */
  find(name: string): JobDefinition | undefined {
    return this.jobs.get(name)?.definition;
  }

  /** Queues a run now${multi ? ' (for one tenant, or for every active tenant)' : ''}. A run that already waits is returned instead of a second one. */
  async request(name: string, requestedBy: string${multi ? ', tenantId?: string' : ''}): Promise<string[]> {
    const job = this.jobs.get(name);
    if (!job) throw new Error(\`unknown job \${name}\`);
    if (!this.registered) await this.register();
    const ids = await this.dataSource.transaction(async manager => {
      await manager.query('SELECT 1 FROM scheduled_job WHERE name = $1 FOR UPDATE', [name]);
      await manager.query(this.insertRuns(job, 'manual'${multi ? ", '($4::uuid IS NULL OR t.id = $4)'" : ''}), [name, new Date(), requestedBy.slice(0, 255)${multi ? ', ...(job.definition.forEachTenant ? [tenantId ?? null] : [])' : ''}]);
      const rows: { id: string }[] = await manager.query("SELECT id FROM job_run WHERE job = $1 AND status = 'queued'${multi ? ' AND ($2::uuid IS NULL OR tenant_id = $2)' : ''}", [name${multi ? ', tenantId ?? null' : ''}]);
      // A run that waits for its next attempt does not have to wait any longer.
      await manager.query('UPDATE job_run SET run_after = now() WHERE id = ANY($1)', [rows.map(r => r.id)]);
      return rows.map(r => r.id);
    });
    if (this.timer) this.poll();
    return ids;
  }

  async list(): Promise<JobView[]> {
    if (!this.registered) await this.register();
    const names = [...this.jobs.keys()];
    const next: { name: string; next_run_at: Date }[] = await this.dataSource.query('SELECT name, next_run_at FROM scheduled_job WHERE name = ANY($1)', [names]);
    const open: { job: string; status: string; n: number }[] = await this.dataSource.query("SELECT job, status, count(*)::int AS n FROM job_run WHERE job = ANY($1) AND status IN ('queued', 'running') GROUP BY job, status", [names]);
    const last: RunRow[] = await this.dataSource.query(\`SELECT DISTINCT ON (job) \${RUN} FROM job_run WHERE job = ANY($1) AND finished_at IS NOT NULL ORDER BY job, finished_at DESC\`, [names]);
    const count = (name: string, status: string): number => open.find(r => r.job === name && r.status === status)?.n ?? 0;
    return [...this.jobs.values()].map(({ definition: { name${multi ? ', forEachTenant' : ''} }, schedule }) => {
      const run = last.find(r => r.job === name);
      return {
        name, schedule: schedule.pattern, timeZone: schedule.timeZone,${multi ? ' forEachTenant: forEachTenant === true,' : ''}
        nextRunAt: iso(next.find(r => r.name === name)?.next_run_at ?? null),
        queued: count(name, 'queued'), running: count(name, 'running'), lastRun: run ? view(run) : null,
      };
    });
  }

  /** The runs of a job, newest first. */
  async runs(name: string, limit: number, status?: JobRunStatus): Promise<JobRunView[]> {
    const rows: RunRow[] = await this.dataSource.query(\`SELECT \${RUN} FROM job_run WHERE job = $1 AND ($3::text IS NULL OR status = $3) ORDER BY created_at DESC, id LIMIT $2\`, [name, limit, status ?? null]);
    return rows.map(view);
  }

  /** Forgets finished runs after JOBS_RETENTION_DAYS, at most once an hour. */
  private async purge(): Promise<void> {
    if (Date.now() - this.purgedAt < HOUR) return;
    this.purgedAt = Date.now();
    await this.dataSource.query('DELETE FROM job_run WHERE finished_at < now() - make_interval(days => $1)', [this.config.retentionDays]);
  }

  private poll(): void {
    this.polling ??= this.pass().then(() => this.purge())
      .catch((error: unknown) => { this.logger.warn({ msg: 'job pass failed', error: message(error) }); })
      .finally(() => { this.polling = undefined; });
  }

  /** Writes the schedules down. A new or changed schedule starts with its next time; it never runs for the past. */
  private async register(): Promise<void> {
    const now = await this.now();
    for (const [name, { schedule }] of this.jobs) {
      await this.dataSource.query(
        \`INSERT INTO scheduled_job (name, schedule, time_zone, next_run_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (name) DO UPDATE SET schedule = EXCLUDED.schedule, time_zone = EXCLUDED.time_zone, next_run_at = EXCLUDED.next_run_at, updated_at = now()
         WHERE scheduled_job.schedule <> EXCLUDED.schedule OR scheduled_job.time_zone <> EXCLUDED.time_zone\`,
        [name, schedule.pattern, schedule.timeZone, schedule.next(now)],
      );
    }
    this.registered = true;
  }

  /** The clock of the database: the replicas agree on it. */
  private async now(): Promise<Date> {
    const [row] = await this.dataSource.query('SELECT now() AS now') as { now: Date }[];
    return row!.now;
  }

  /** Adds the runs of a time that has come, and sets the next time. A replica with an older schedule plans nothing. */
  private async plan(job: Job): Promise<void> {
    const { pattern, timeZone } = job.schedule;
    await this.dataSource.transaction(async manager => {
      const [row] = await manager.query(
        'SELECT next_run_at, now() AS now FROM scheduled_job WHERE name = $1 AND schedule = $2 AND time_zone = $3 AND next_run_at <= now() FOR UPDATE',
        [job.definition.name, pattern, timeZone],
      ) as { next_run_at: Date; now: Date }[];
      if (!row) return;
      await manager.query(this.insertRuns(job, 'schedule'), [job.definition.name, row.next_run_at, null]);
      await manager.query('UPDATE scheduled_job SET next_run_at = $2, updated_at = now() WHERE name = $1', [job.definition.name, job.schedule.next(row.now)]);
    });
  }

  /** $1 job, $2 due, $3 who asked. While one run waits, another would only do the same work again. */
  private insertRuns(job: Job, trigger: 'schedule' | 'manual'${multi ? ", tenants = 'true'" : ''}): string {${multi ? `
    if (job.definition.forEachTenant) return \`INSERT INTO job_run (job, tenant_id, trigger, due_at, requested_by) SELECT $1::text, t.id, '\${trigger}', $2::timestamptz, $3::text FROM tenant t
      WHERE t.status = 'active' AND \${tenants} AND NOT EXISTS (SELECT 1 FROM job_run r WHERE r.job = $1 AND r.tenant_id = t.id AND r.status = 'queued')\`;` : ''}
    return \`INSERT INTO job_run (job, trigger, due_at, requested_by) SELECT $1::text, '\${trigger}', $2::timestamptz, $3::text
      WHERE NOT EXISTS (SELECT 1 FROM job_run r WHERE r.job = $1${multi ? ' AND r.tenant_id IS NULL' : ''} AND r.status = 'queued')\`;
  }

  /** Runs whose lease has ended: their process died. */
  private async recover(job: Job): Promise<void> {
    const rows = changed<{ id: string; status: JobRunStatus }>(await this.dataSource.query(
      \`UPDATE job_run SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'queued' END, finished_at = CASE WHEN attempts >= $2 THEN now() END,
         run_after = now(), lock_token = NULL, locked_until = NULL, last_error = 'The process that ran it stopped.'
       WHERE job = $1 AND status = 'running' AND locked_until < now() RETURNING id, status\`,
      [job.definition.name, job.attempts],
    ));
    for (const row of rows) {
      this.logger.warn({ msg: 'job run was abandoned', job: job.definition.name, runId: row.id, status: row.status });${metrics ? "\n      if (row.status === 'failed') observeJob(job.definition.name, 'failed', 0);" : ''}
    }
  }

  private async claim(job: Job): Promise<{ row: RunRow; token: string } | undefined> {
    const token = randomUUID();
    return this.dataSource.transaction(async manager => {
      await manager.query('SELECT 1 FROM scheduled_job WHERE name = $1 FOR UPDATE', [job.definition.name]);
      const [row] = changed<RunRow>(await manager.query(
        \`UPDATE job_run SET status = 'running', attempts = attempts + 1, started_at = now(), lock_token = $2, locked_until = now() + make_interval(secs => $3 / 1000.0)
         WHERE id = (SELECT q.id FROM job_run q WHERE q.job = $1 AND q.status = 'queued' AND q.run_after <= now()
           AND NOT EXISTS (SELECT 1 FROM job_run r WHERE ${same('r', 'q')} AND r.status = 'running') ORDER BY q.run_after, q.id LIMIT 1)
         RETURNING \${RUN}\`,
        [job.definition.name, token, this.config.leaseMs],
      ));
      return row ? { row, token } : undefined;
    });
  }

  private start(job: Job, run: { row: RunRow; token: string }): Promise<JobOutcome> {
    const controller = new AbortController();
    const done = this.attempt(job, run.row, run.token, controller).finally(() => { this.active.delete(run.row.id); });
    this.active.set(run.row.id, { controller, done });
    return done;
  }

  /** One attempt, from the claim to the saved outcome. Never throws. */
  private async attempt(job: Job, row: RunRow, token: string, controller: AbortController): Promise<JobOutcome> {
    const { name } = job.definition;
    const started = Date.now();
    const limit = setTimeout(() => { controller.abort(new Error(\`The job took longer than \${job.timeoutMs} ms.\`)); }, job.timeoutMs);
    const heartbeat = setInterval(() => { void this.renew(row.id, token, controller); }, this.config.leaseMs / 3);
    let outcome: JobOutcome;
    let error: string | null = null;
    try {
      outcome = await this.execute(job, row, controller.signal);
    } catch (reason) {
      error = message(controller.signal.aborted ? controller.signal.reason : reason);
      outcome = this.stopping ? 'stopped' : row.attempts < job.attempts ? 'retry' : 'failed';
    } finally {
      clearTimeout(limit);
      clearInterval(heartbeat);
    }
    const seconds = (Date.now() - started) / 1000;
    const entry = { msg: 'job run', job: name, runId: row.id, attempt: row.attempts, outcome, seconds, ...(error === null ? {} : { error }) };
    if (outcome === 'failed') this.logger.error(entry); else if (outcome === 'retry') this.logger.warn(entry); else this.logger.log(entry);${metrics ? '\n    observeJob(name, outcome, seconds);' : ''}
    // When this cannot be saved, the lease ends and the run is tried again.
    await this.finish(row, token, outcome, error).catch((reason: unknown) => { this.logger.error({ msg: 'job outcome not saved', job: name, runId: row.id, error: message(reason) }); });
    return outcome;
  }

  private async execute(job: Job, row: RunRow, signal: AbortSignal): Promise<'succeeded' | 'skipped'> {
    const { definition } = job;
    const roles = definition.roles ?? [];${multi ? `
    const tenant = row.tenant_id === null ? undefined : await this.tenant(row.tenant_id, roles);
    if (row.tenant_id !== null && !tenant) return 'skipped';` : ''}
    const context: RequestContext = { requestId: row.id, ip: 'job', principal: { subject: \`job:\${definition.name}\`, roles, claims: {} }${multi ? ', tenant' : ''} };
    const ctx: JobContext = {
      runId: row.id, attempt: row.attempts, dueAt: new Date(row.due_at),${multi ? ' tenantId: tenant?.id,' : ''} signal,
      transaction: fn => this.unitOfWork.run(fn${multi ? ", tenant ? 'tenant' : 'global'" : ''}),
      get: service => this.modules.get(service, { strict: false }),
    };
    await Promise.race([runWithContext(context, async () => { await definition.run(ctx); }), abandoned(signal)]);
    // A job that notices the signal and returns early has not done its work.
    signal.throwIfAborted();
    return 'succeeded';
  }

  /** Renews the lease. A run that lost it belongs to another replica and must stop here. */
  private async renew(id: string, token: string, controller: AbortController): Promise<void> {
    try {
      const rows = changed<{ id: string }>(await this.dataSource.query('UPDATE job_run SET locked_until = now() + make_interval(secs => $3 / 1000.0) WHERE id = $1 AND lock_token = $2 RETURNING id', [id, token, this.config.leaseMs]));
      if (rows.length === 0) controller.abort(new Error('Another process took the run over.'));
    } catch (error) {
      this.logger.warn({ msg: 'job lease not renewed', runId: id, error: message(error) });
    }
  }

  private async finish(row: RunRow, token: string, outcome: JobOutcome, error: string | null): Promise<void> {
    const again = outcome === 'retry' || outcome === 'stopped';
    const waitMs = outcome === 'retry' ? Math.min(HOUR, this.config.retryMs * 2 ** (row.attempts - 1)) : 0;
    await this.dataSource.query(
      \`UPDATE job_run SET status = $3, last_error = $4, attempts = attempts - $5::int, run_after = now() + make_interval(secs => $6 / 1000.0),
         finished_at = CASE WHEN $7::boolean THEN NULL ELSE now() END, lock_token = NULL, locked_until = NULL WHERE id = $1 AND lock_token = $2\`,
      [row.id, token, again ? 'queued' : outcome, error, outcome === 'stopped' ? 1 : 0, waitMs, again],
    );
  }
${tenantLookup(m)}}

/** Rejects when a job goes on for STOP_MS after its signal was aborted. */
function abandoned(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => { setTimeout(() => { reject(signal.reason as Error); }, STOP_MS).unref(); }, { once: true });
  });
}
`);
}
