/** What a project writes for scheduled jobs (ADR 0071), and the schedule itself. */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

/** apps/api/src/jobs/job.types.generated.ts */
export function jobTypes(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Scheduled jobs (ADR 0071). A run starts once over all replicas, but it can start again after a crash or an error:',
    '// write jobs so that a second run does no harm.',
    "import type { Type } from '@nestjs/common';",
    "import type { EntityManager } from 'typeorm';",
    '',
    'export interface JobContext {',
    '  /** Stays the same when the run is tried again: send it to other services as their idempotency key. */',
    '  readonly runId: string;',
    '  /** 1 = the first attempt. */',
    '  readonly attempt: number;',
    '  /** The time the run was planned for. After an outage there is one run, with the first time that was missed. */',
    '  readonly dueAt: Date;',
    multi ? '  /** The tenant of this run (forEachTenant), else undefined. */' : undefined,
    multi ? '  readonly tenantId: string | undefined;' : undefined,
    '  /** Aborted when the job takes too long, or when the process stops. Pass it to fetch, and check it in long loops. */',
    '  readonly signal: AbortSignal;',
    `  /** Runs fn in one transaction on the ${multi ? "tenant's data (forEachTenant), or on the global data" : 'database'}. */`,
    '  transaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T>;',
    '  /** A service of the application, such as an entity service. It applies the field and row rules for `roles`. */',
    '  get<T>(service: Type<T>): T;',
    '}',
    '',
    'export interface JobDefinition {',
    '  /** Stable and unique: lower-case letters, digits and -, at most 64. */',
    '  readonly name: string;',
    '  /** Five fields: minute, hour, day of the month, month, day of the week (0 or 7 = Sunday). */',
    '  readonly schedule: string;',
    "  /** A time zone name such as 'Asia/Colombo'. Default: UTC. */",
    '  readonly timeZone?: string;',
    multi ? '  /** One run for every active tenant, each with its own attempts, instead of one run without a tenant. */' : undefined,
    multi ? '  readonly forEachTenant?: boolean;' : undefined,
    '  /** Roles the job has in the services it calls. Default: none. */',
    '  readonly roles?: readonly string[];',
    '  /** How often a failing run is tried, 1 to 20. Default: 3. */',
    '  readonly attempts?: number;',
    '  /** Longest time of one attempt, 1 second to 24 hours. Default: 10 minutes. */',
    '  readonly timeoutMs?: number;',
    '  run(ctx: JobContext): Promise<void>;',
    '}',
  ));
}

/** apps/api/src/jobs/jobs.ts — yours: created once, never overwritten. */
export function jobsScaffold(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  return file(lines(
    '// Your scheduled jobs (ADR 0071). StackFoundry creates this file once and never overwrites it.',
    '//',
    '// Example:',
    '//   {',
    "//     name: 'close-old-orders',",
    "//     schedule: '30 2 * * *',",
    "//     timeZone: 'Asia/Colombo',",
    multi ? '//     forEachTenant: true,' : undefined,
    '//     async run(ctx) {',
    '//       await ctx.transaction(m => m.query("UPDATE ... WHERE placed_at < $1", [ctx.dueAt]));',
    '//     },',
    '//   },',
    "import type { JobDefinition } from './job.types.generated.js';",
    '',
    'export const JOBS: readonly JobDefinition[] = [];',
  ));
}

/** apps/api/src/jobs/schedule.generated.ts */
export function jobSchedule(): string {
  return file(`${GENERATED_TS}
// The schedule of a job (ADR 0071). Only the five standard cron fields are allowed, so a schedule means the same in every
// backend language. Summer time: a time that is skipped runs right after the gap, a time that comes twice runs once.
import { Cron } from 'croner';

const FIELD = /^(\\*(\\/\\d{1,2})?|\\d{1,2}(-\\d{1,2}(\\/\\d{1,2})?)?)(,(\\*(\\/\\d{1,2})?|\\d{1,2}(-\\d{1,2}(\\/\\d{1,2})?)?))*$/;

export class Schedule {
  private readonly cron: Cron;

  /** Throws when the schedule or the time zone is wrong, or when it never comes. */
  constructor(readonly pattern: string, readonly timeZone: string) {
    const fields = pattern.split(' ');
    if (fields.length !== 5 || !fields.every(f => FIELD.test(f))) throw new Error(\`schedule \${JSON.stringify(pattern)} must have five fields of numbers, *, ranges, steps and lists\`);
    if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) throw new Error(\`time zone \${JSON.stringify(timeZone)} must be a name such as Asia/Colombo\`);
    this.cron = new Cron(pattern, { timezone: timeZone, paused: true });
    this.next(new Date());
  }

  /** The first time after \`after\`. */
  next(after: Date): Date {
    const next = this.cron.nextRun(after);
    if (!next) throw new Error(\`schedule \${JSON.stringify(this.pattern)} never comes\`);
    return next;
  }
}
`);
}

/** apps/api/src/jobs/schedule.generated.spec.ts */
export function jobScheduleSpec(): string {
  return file(`${GENERATED_TS}
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Schedule } from './schedule.generated.js';

const next = (pattern: string, timeZone: string, after: string): string => new Schedule(pattern, timeZone).next(new Date(after)).toISOString();

describe('job schedule', () => {
  it('gives the next time in the time zone of the job, never the same time again', () => {
    assert.equal(next('30 2 * * *', 'Asia/Colombo', '2026-01-01T00:00:00Z'), '2026-01-01T21:00:00.000Z');
    assert.equal(next('0 * * * *', 'UTC', '2026-01-01T10:00:00Z'), '2026-01-01T11:00:00.000Z');
    assert.equal(next('*/15 8-17 * * 1-5', 'UTC', '2026-01-02T17:45:00Z'), '2026-01-05T08:00:00.000Z');
  });

  it('runs on the day of the month or the day of the week when both are given, and takes 7 as Sunday', () => {
    assert.equal(next('0 0 13 * 5', 'UTC', '2026-01-01T00:00:00Z'), '2026-01-02T00:00:00.000Z');
    assert.equal(next('0 0 * * 7', 'UTC', '2026-01-01T00:00:00Z'), '2026-01-04T00:00:00.000Z');
  });

  it('runs once on the days summer time begins and ends', () => {
    assert.equal(next('30 2 * * *', 'America/New_York', '2026-03-07T12:00:00Z'), '2026-03-08T07:00:00.000Z');
    assert.equal(next('30 2 * * *', 'America/New_York', '2026-03-08T07:00:00Z'), '2026-03-09T06:30:00.000Z');
    assert.equal(next('30 1 * * *', 'America/New_York', '2026-10-31T12:00:00Z'), '2026-11-01T05:30:00.000Z');
    assert.equal(next('30 1 * * *', 'America/New_York', '2026-11-01T05:30:00Z'), '2026-11-02T06:30:00.000Z');
  });

  it('refuses what is not a schedule', () => {
    for (const pattern of ['', '* * * *', '* * * * * *', '61 * * * *', '*/0 * * * *', '5-1 * * * *', '0 0 * JAN *', '0 0 L * *', '@daily', '0 0 31 2 *']) {
      assert.throws(() => new Schedule(pattern, 'UTC'), Error, pattern);
    }
    for (const zone of ['Mars/Olympus', '+05:30', '']) assert.throws(() => new Schedule('0 0 * * *', zone), Error, zone);
  });
});
`);
}
