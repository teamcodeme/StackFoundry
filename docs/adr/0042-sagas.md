# ADR 0042 — Sagas with compensation (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADRs 0031 (outbox) and 0039/0040 (consumers). Part of issue #38.

## Context
Work that spans services (reserve stock, take payment, confirm the order) cannot use one database transaction. Each
service commits on its own, so a failure halfway needs the earlier steps undone. Hand-written versions usually lose
progress on a crash, run a step twice at the same time, or forget the undo.

## Decision
1. **Orchestrated sagas, defined by you.** `apps/api/src/sagas/sagas.ts` (created once, never overwritten) lists
   `defineSaga({ name, steps: [{ name, run, compensate? }] })`. A step gets `ctx.data` (saved after it succeeds),
   `ctx.idempotencyKey` (`<saga id>:<step>`, to pass to other services), `ctx.attempt` and `ctx.transaction()`
   (this service's database, with the saga's tenant set in shared tenancy).
2. **State in Postgres.** One `saga_instance` row per instance: status (running, compensating, completed,
   compensated, failed), current step, data, attempts, `next_run_at`, `locked_until`, last error. `start()` can take
   the caller's `manager`, so a saga started from an event handler exists only if the handler commits, and a `key`
   (unique per saga) so a repeated start returns the first instance.
3. **Worker.** Every `SAGA_POLL_MS` each API instance claims due rows (`FOR UPDATE SKIP LOCKED`, then a lease of
   `SAGA_LEASE_MS`), runs the step outside any transaction and saves the outcome. A dead worker's lease runs out and
   the step runs again: steps are at least once, never concurrent while the lease holds.
4. **Failure.** A failing step is retried with backoff (`SAGA_RETRY_MS`, doubling, at most 5 min) up to
   `SAGA_MAX_ATTEMPTS`; then the completed steps with a `compensate` are undone newest first (the failed step is not:
   it made no lasting change). A compensation that keeps failing parks the saga as `failed` for an operator (runbook).
5. **Retention.** Finished sagas are deleted after `SAGA_RETENTION_HOURS` (336); parked ones stay.

## Verification
Generated `sagas.test.ts` (PostgreSQL only): order and saved data, idempotent keyed start, start joined to a rolled
back transaction leaves nothing, retry then reverse compensation skipping steps without one, parking on a failing
compensation, and a step held by another worker's lease does not run until the lease expires.

## Consequences
Cross-service workflows get durable progress and a defined undo. Steps must be idempotent and the services they call
should accept idempotency keys. Choreography (sagas driven purely by events) remains possible with event handlers.
