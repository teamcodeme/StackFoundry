# ADR 0071: Scheduled jobs

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0042](0042-sagas.md), [ADR 0063](0063-backend-conformance.md), [ADR 0067](0067-google-cloud-run.md)

## Context

Applications close old orders at night, send reports on Monday and clean up every hour. With several replicas a timer in
each process does the work several times. go-duck answers this with an HTTP endpoint behind a token and a lock in Redis:
something outside has to call it, and a job that dies halfway is lost until the next time.

## Decision

`jobs: true` adds a job runner. The project writes its jobs in `apps/api/src/jobs/jobs.ts`; the file is created once and
never overwritten.

1. **PostgreSQL keeps the replicas apart.** `scheduled_job` holds the next time of each job, `job_run` one row for each run.
   The row of the job is locked while runs are planned or claimed. No Redis, no leader, and the clock is the database's.
2. **A time runs once.** Runs of a job never overlap, and at most one waits. After an outage a job runs once, with the first
   missed time as `dueAt`. A new or changed schedule never runs for the past.
3. **A run survives its process.** It holds a lease that is renewed while it works. When the process dies, another replica
   tries the run again; a process that comes back notices that the run is no longer its own. A failing run is tried again,
   later each time, up to `attempts`. So a run is *at least once*: `runId` stays the same and serves as idempotency key.
4. **The schedule is plain cron**: five fields with numbers, `*`, ranges, steps and lists, and a time zone name. No names, no
   `@daily`, no `L`. Every backend language then gives it the same meaning. A time that summer time skips runs right after
   the gap; a time that comes twice runs once. Daily jobs therefore run every day
   ([ADR 0083](0083-go-scheduled-jobs.md) has the exact rule, also for several times a day). A wrong schedule stops the start.
   - The parser is `croner` (MIT, no dependencies). Own code for time zones would be a risk without a benefit.
5. **One run for each tenant** with `forEachTenant`: own row, own attempts, inside the tenant's data in every tenancy mode.
   One failing tenant does not stop the others. A tenant that was suspended meanwhile is `skipped`.
6. **A job has no rights by default.** It acts as `job:<name>` with the roles its definition names, and entity services
   apply their field and row rules to it. The audit log shows it as the actor.
7. **Administrators see and start jobs**: `GET /api/admin/jobs`, `GET .../<name>/runs`, `POST .../<name>/run`. With tenants
   this is `/api/platform/jobs`, for the platform role only.
8. **An external scheduler is possible, not needed.** With `JOBS_TRIGGER_TOKEN` set, `POST /api/jobs/run-due` runs what is due
   and answers when it has ended. `JOBS_SCHEDULER=false` turns the internal one off.
   - go-duck's endpoint names the job to run. Here the caller cannot choose, so a stolen token can only start what would
     start anyway.
9. **On Google Cloud Run** a project with jobs keeps one instance running, like one with events. AWS Lambda is refused: a job
   may run longer than a request.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody guesses the trigger token | At least 32 characters, compared by digest in constant time, failures audited, rate limits; the endpoint is off by default |
| Tampering | A schedule or name reaches the SQL | Both come from the code and are bound |
| Repudiation | Nobody knows who started a job | `jobs.run` in the audit log, `requested_by` on the run |
| Information disclosure | An error text shows internals | Only the administrators of the deployment read it; at most 500 characters |
| Information disclosure | A job mixes tenants | Tenant selection and row-level security as in a request; without a tenant there is no tenant data |
| Denial of service | Jobs use up the database connections | JOBS_CONCURRENCY for each process, a time limit for each attempt |
| Elevation of privilege | A tenant administrator starts a job for everyone | Own permission, platform role only, tested |

## Disaster recovery

The two tables are in the database backup and in the restore check. After a restore, waiting and running runs start again.
A copy that is restored for a drill must run with `JOBS_SCHEDULER=false`, or it acts on the real world. The runbook
`disaster-recovery/runbooks/scheduled-jobs.md` covers this, failed jobs and stopping everything.

## Limits

- The smallest step is a minute, and a run starts up to JOBS_POLL_MS (5 seconds) later.
- A job that ignores its `signal` can go on after its time limit, while a new attempt starts elsewhere. The process cannot
  stop code from outside; the types and the runbook say so.
- Error texts are the job's own words. They must not hold personal data.

## Testing

Generated and run in all five tenancy modes: two replicas for one time, overlap, attempts, a dead process, a time limit,
shutdown, tenants that fail, are suspended or have their own database, permissions, and the trigger with a wrong token. The
schedule has its own tests, including the days summer time begins and ends.
