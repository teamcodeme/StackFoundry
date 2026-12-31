import type { ProjectModel } from '../model.js';
import { file } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { JOBS_TRIGGER_PATH, jobsRoute } from './model.js';

/** disaster-recovery/runbooks/scheduled-jobs.md */
export function jobsRunbook(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const r = jobsRoute(m);
  const { jobs } = stackOf(m);
  return file(`# Scheduled jobs (${m.title})

Jobs are defined in \`${jobs.file}\`. Their schedules are in the table \`scheduled_job\` and their runs in
\`job_run\` (ADR 0071). Both are part of every database backup.

## Look at the jobs

\`GET ${r.path}\` (${r.role}) shows the next time, the waiting and running runs and the last result of every job.
\`GET ${r.path}/<name>/runs?status=failed\` shows what went wrong. \`POST ${r.path}/<name>/run\` starts a job now${multi ? ',\nfor every active tenant or for one with `?tenant=<id>`' : ''}.

## A job failed

1. Read \`error\` of the failed run, and the log lines with its \`runId\`.
2. Fix the cause and start the job by hand. A failed run is not tried again on its own after its last attempt.

## A run seems stuck

A run is \`running\` while its lease is renewed. If the process died, the lease ends after JOBS_LEASE_MS (one minute) and
another replica tries the run again. A job that ignores ${jobs.end} can go on after its time limit; restart the replica.

## After a restore

- Runs that were waiting or running at the restore point start again. Jobs that call other services must send \`${jobs.runId}\`
  as the idempotency key, or their effects have to be compared by hand.
- A time that passed while the database was away gives **one** run for each job, with the first missed time as \`dueAt\`.
- **Restoring a copy for a test or a drill:** start the API with \`JOBS_SCHEDULER=false\` and without
  \`JOBS_TRIGGER_TOKEN\`. Otherwise the copy sends the mails and calls the services of the real system.

## Stop all jobs

Set \`JOBS_SCHEDULER=false\` on every replica and restart them. Nothing is lost: when it is on again, what was due runs once.

## An external scheduler

With \`JOBS_SCHEDULER=false\` and \`JOBS_TRIGGER_TOKEN\` set (32 characters or more), a scheduler outside the application calls
\`POST ${JOBS_TRIGGER_PATH}\` with the header \`X-Jobs-Token\`, for example every minute. The answer comes when the runs have
ended. If the token leaks, change it and restart; it can only run what is due anyway.
`);
}
