# ADR 0083: Scheduled jobs in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0071](0071-scheduled-jobs.md), [0078](0078-native-go-backend.md)

## Context

`jobs: true` gives a NestJS service work on a schedule that runs once over all replicas. ADR 0071 describes it without a
language: two tables, leases, attempts, one run for each tenant, an API for administrators and a call for an outside
scheduler. Go services need the same.

## Decision

1. **The runner is part of the runtime** (`internal/platform/jobs`), with the tables, statements, settings, routes, metrics and
   outcomes of ADR 0071. NestJS and Go replicas could share one database.
2. **Jobs are written in `apps/api/internal/app/jobs.go`**, created once and never overwritten. A job gets a `ctx` that ends with
   its time limit, with the service or when another replica has taken the run over; `run.InTx` for the data of its tenant; and
   `tools.Records`, which applies the field and row rules to the job's `Roles`.
3. **The schedule is read by our own code**, about 100 lines on the time zones of Go's standard library. The common library
   for Go leaves out a time that summer time skips, which ADR 0071 does not allow.
4. **What summer time does is now written down exactly**, as the NestJS runner has always done it:
   - A schedule with **one time of the day** (one hour and one minute) comes on each of its days exactly once: right after the
     gap when its time is skipped, and the first time when it comes twice.
   - A schedule with **several times a day** follows the clock: a skipped time is left out, and a repeated one comes twice.
5. **The time zones are inside the program**, because the image has no operating system that would bring them.
6. **A call may ask for more than a minute.** The HTTP server ends every answer after a minute, but the call of an outside
   scheduler waits for the runs. It gets more time only after its token was checked.

## Security (STRIDE)

The controls of ADR 0071 hold. What is special to Go:

| Threat | Risk | Control |
|---|---|---|
| Denial of service | Somebody without the token holds connections open for hours | The usual minute applies until the token was checked |
| Denial of service | A job panics and takes the service with it | The panic is caught and counts as a failed attempt |
| Denial of service | A job ignores the end of its `ctx` | The runner goes on without it after 5 seconds; the run is tried again elsewhere, as ADR 0071 says |
| Tampering | An error holds bytes that the database refuses, so the outcome is lost and the job runs again and again | Error texts are cleaned and cut to 500 characters; sagas and events now use the same function |
| Information disclosure | A job sees another tenant | The tenant is looked up when the run starts and selected for each transaction; row-level security applies |

## Disaster recovery

`scheduled_job` and `job_run` are in the backup and the restore check. `disaster-recovery/runbooks/scheduled-jobs.md` is
generated for Go projects, with the names that Go code uses. A copy for a drill must run with `JOBS_SCHEDULER=false`.

## Testing

The runtime tests the runner on PostgreSQL: three replicas for one time, overlap, attempts, a dead process, a time limit,
shutdown, tenants that fail or are suspended, and the trigger with a wrong token. The schedule was compared with the parser of
the NestJS runner on 60,000 random schedules in eight time zones. Two differed: a day that Samoa left out in 2011, where Go
follows rule 4, and a step longer than its range. The shared `operations` suite runs in CI on `go-store` and `go-tenant-store`.
