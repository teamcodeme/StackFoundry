# ADR 0039 — Idempotent event consumers with an inbox (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADRs 0031 (outbox, NATS JetStream) and 0038. Part of issue #38.

## Context
Generated services publish change events reliably (ADR 0031), but nothing helped a service react to another
service's events. Hand-written consumers tend to get three things wrong: they handle a redelivered or replayed event
twice, they acknowledge before their own write commits (losing the event on a crash), and one poison event blocks
everything behind it.

## Decision
1. **Handlers are yours.** `apps/api/src/messaging/event-handlers.ts` is created once and never overwritten. It
   exports `EVENT_HANDLERS`: each has a stable `name`, the `subjects` it consumes (all in one stream) and
   `handle(event, manager)`. The types live in `events.generated.ts`.
2. **One durable JetStream consumer per handler**, named `<project>-<handler>`, explicit acknowledgement, created with
   deliver policy `new` (events from first deployment on; backfill by replaying the source). The stream is found from
   the first subject. Settings (subjects, ack wait) are updated on start.
3. **Inbox in the handler's transaction.** Each delivery runs in one transaction that first claims
   `(consumer, event_id)` in `inbox_event` (`INSERT ... ON CONFLICT DO UPDATE ... WHERE status <> 'handled'
   RETURNING`), then runs the handler. A claimed id is a duplicate: acknowledged without running the handler. The
   message is acknowledged only after commit, so a crash means redelivery, which the inbox makes safe. In shared
   tenancy the event's tenant is set for row-level security, as for a request.
4. **Retries and parking.** A failure rolls back everything (the claim too) and is retried with exponential backoff
   (`MESSAGING_CONSUMER_RETRY_MS`, capped at 30 s). After `MESSAGING_CONSUMER_MAX_DELIVER` (5) attempts the event is
   parked as `failed` with its payload and error and the delivery is terminated, so later events keep flowing. A replay
   of the source after a fix runs parked events again; handled ones stay skipped. Unreadable deliveries are dropped
   with a warning.
5. **Retention.** Handled rows are purged after `MESSAGING_INBOX_RETENTION_HOURS` (336), which must exceed the sources'
   replay windows (outbox retention, 168). Parked rows are kept until handled.
6. **NATS first.** MQTT has no negative acknowledgement; MQTT consumers followed in
   [ADR 0040](0040-mqtt-event-consumers.md) (persistent sessions, one instance per handler, retries in place). `MESSAGING_CONSUMERS_ENABLED=false` turns consumers off on a replica.

## Disaster recovery
The messaging runbook gains a consumers section: inspecting parked events, replaying the source after a fix, what a
database restore means for the inbox (events after the restore point are handled again when replayed), recreating a
lost broker consumer, and retention.

## Tests
Generated `tests/generated/messaging/consumers.test.ts` (real NATS, required in CI): an id is handled once across
redeliveries; a failing handler's writes roll back, it is retried, then parked with payload and error, and a later
replay handles it; junk is dropped; and an end-to-end durable consumer handles the same event published twice under
different message ids exactly once, with nothing left unacknowledged.

## Consequences
Services can react to each other's events with exactly-once effects on their own database. Handlers must still be
written for the thin event (read the record from its owner's API). Sagas (multi-step workflows with compensation) build
on this and remain a follow-up of #38.
