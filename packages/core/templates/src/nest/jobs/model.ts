/** Scheduled jobs (P5, ADR 0071): `jobs: true`. What the other templates need to know about them. */
import type { ProjectModel } from '../model.js';

/** Jobs belong to the deployment, so with tenants only the platform role manages them. */
export function jobsRoute(m: ProjectModel): { readonly controller: string; readonly path: string; readonly permission: string; readonly role: string } {
  const multi = m.tenancy.mode !== 'single';
  const area = multi ? 'platform' : 'admin';
  return { controller: `${area}/jobs`, path: `/api/${area}/jobs`, permission: `${area}:jobs`, role: multi ? m.tenancy.platformRole : 'ROLE_ADMIN' };
}

/** The call an external scheduler makes; it has its own token, not a user's. */
export const JOBS_TRIGGER_PATH = '/api/jobs/run-due';

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'skipped'] as const;

/** The jobs part of the OpenAPI contract. */
export function jobSchemas(m: ProjectModel): Record<string, unknown> {
  const text = { type: 'string' };
  const time = { type: 'string', format: 'date-time' };
  const uuid = { type: 'string', format: 'uuid' };
  const whole = { type: 'integer' };
  const nullable = (schema: Record<string, unknown>) => ({ ...schema, nullable: true });
  const object = (properties: Record<string, unknown>) => ({ type: 'object', required: Object.keys(properties), properties });
  const multi = m.tenancy.mode !== 'single';
  return {
    JobRun: object({
      id: uuid, job: text, ...(multi ? { tenantId: nullable(uuid) } : {}), trigger: { type: 'string', enum: ['schedule', 'manual'] },
      status: { type: 'string', enum: JOB_STATUSES }, dueAt: time, attempts: whole, startedAt: nullable(time), finishedAt: nullable(time), error: nullable(text), requestedBy: nullable(text),
    }),
    ScheduledJob: object({
      name: text, schedule: text, timeZone: text, ...(multi ? { forEachTenant: { type: 'boolean' } } : {}), nextRunAt: nullable(time),
      queued: whole, running: whole, lastRun: { nullable: true, allOf: [{ $ref: '#/components/schemas/JobRun' }] },
    }),
    JobRequest: object({ queued: whole, ids: { type: 'array', items: uuid } }),
    JobsRunDue: object({ succeeded: whole, failed: whole, skipped: whole }),
  };
}
