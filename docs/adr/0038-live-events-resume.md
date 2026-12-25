# ADR 0038 — Resumable live events (Last-Event-ID replay from the outbox) (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADR 0031 (messaging outbox and `GET /api/events`). Part of
issue #38.

## Context
`GET /api/events` streams change events as server-sent events, but every stream ends (after
`MESSAGING_SSE_MAX_SECONDS`, at token expiry, or when the network drops). Events published while a client was
reconnecting were lost to it, so every reconnect had to re-read everything it showed. Browsers' `EventSource` already
sends the id of the last event it saw in the `Last-Event-ID` header, and the outbox keeps every event for
`MESSAGING_OUTBOX_RETENTION_HOURS`, in commit order.

## Decision
1. **Replay from the outbox.** When a stream opens with `Last-Event-ID`, the API looks the event up in `outbox_event`
   and sends the events after it, in outbox order, with their original ids, before live events. The same access rules
   as live events apply: only resources the caller may read, owner-scoped resources only to callers who see every row,
   and in shared tenancy only the selected tenant plus shared data. An anchor from another tenant counts as unknown.
2. **No gap, no duplicates.** The live subscription starts before the outbox is read; live events are held until the
   replay is sent, and replayed ids are skipped when they arrive live. Pending (not yet published) events are replayed
   too, since their changes committed.
3. **Resync when a replay is not possible.** If the id is not a UUID, is unknown (purged, or from a restored database),
   or more than `MESSAGING_SSE_RESUME_MAX` (default 1000, 0 turns resume off) events follow it, the first event is
   `resync` (empty data): the client re-reads what it shows, then keeps the stream. A database error also yields
   `resync` rather than closing the stream.
4. **Shared event mapping.** The outbox row to CloudEvent mapping moves to `events.generated.ts` (`toChangeEvent`,
   `OUTBOX_COLUMNS`), used by both the relay and the resume, so replayed and published events are identical.

## Tests
The generated messaging suite opens a stream with the id of an earlier event and receives the next one without new
writes (from the outbox, with its original id, without the anchor itself), and gets `resync` for an unknown id. It runs
for NATS (demo-store) and MQTT with shared tenancy (tenant-store) in CI.

## Consequences
Clients that keep `Last-Event-ID` (EventSource does) no longer lose events across reconnects within the retention
window. A resume costs two indexed queries on `outbox_event`. WebSockets, consumer handlers and sagas remain
follow-ups of #38.
