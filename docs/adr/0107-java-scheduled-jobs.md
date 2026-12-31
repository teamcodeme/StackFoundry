# ADR 0107: Scheduled jobs in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0071](0071-scheduled-jobs.md), [0083](0083-go-scheduled-jobs.md), [0100](0100-native-java-backend.md)

## Context

`jobs: true` gives NestJS and Go services work on a schedule that runs once over all replicas, with a conformance suite. Java services
refused the setting. Spring has `@Scheduled`, which runs on every replica, keeps no history and knows no tenants.

## Decision

1. **Tables, routes, settings, metrics, outcomes and the runbook** are those of ADR 0071 and 0083, and so is what summer time does to a
   schedule. Replicas in several languages could share one database.
2. **A job is a component that implements `Job`**, anywhere in the project; `OwnJobs.java` shows how. Its definition is read and checked
   once, at the start. `run.inTx` works on the data of its tenant, and `Records` apply the field and row rules to its `roles()`.
3. **The end of a job is an interrupt.** Waiting and calls of an `HttpClient` end by it; a statement of the
   database ends by its own time limit. What comes first counts: the job
   returned, took too long, lost its lease, or the service stops. A job that returns early after its interrupt has not succeeded.
4. **A job has a thread of the system**, not a virtual one: jobs that compute for an hour would take the few threads that all requests
   share. Another thread renews the lease.
5. **The schedule is read by our own code** on the time zones of Java. The cron expressions of Spring have a field for seconds and other
   rules for days and for summer time.
6. **Time zones have their full names**, such as `America/New_York`. Java 21 does not know the short names `EST`, `MST` and `HST`, and
   a job with one stops the start.

## Security (STRIDE)

The controls of ADR 0071 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody without the token starts jobs | The token is compared in constant time; the route is 404 without a token in the settings, and the token runs only what is due |
| Tampering | An error holds bytes that the database refuses, so the outcome is lost and the job runs again and again | Error texts are cleaned and cut to 500 characters |
| Repudiation | Nobody knows who started a job | The run names the person, and the audit log has the event |
| Information disclosure | A job sees another tenant | The tenant is looked up when the run starts and selected for each transaction; another thread of the job has no tenant and is refused |
| Denial of service | A job ends with an `Error`, or never | It is caught and counts as a failed attempt. After its interrupt a job has 5 seconds; then the service goes on without it |
| Denial of service | Jobs that compute hold up the requests | They have threads of their own, at most `JOBS_CONCURRENCY` |
| Elevation of privilege | A job may do more than people may | It has only the roles that its definition names, and none by itself |

## Disaster recovery

`scheduled_job` and `job_run` are in the backup and the restore check. `disaster-recovery/runbooks/scheduled-jobs.md` is generated for
Java projects, with the names that Java code uses. A copy for a drill must run with `JOBS_SCHEDULER=false`.

## Testing

The runtime tests the runner on PostgreSQL: three replicas for one time, overlap, attempts, a dead process, a time limit, shutdown of
the runner and of a whole service, tenants that fail or are suspended, jobs that
compute on every processor, and the trigger with a wrong token. The schedule has the examples
of the Go runner. The shared `operations` suite runs in CI on `java-store` and `java-tenant-store`.
