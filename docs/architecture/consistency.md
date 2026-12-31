# Consistency and partial failure

How every cross-component feature of a generated service behaves when something it depends on fails, and which test
proves it. "Generated test" means a suite StackFoundry writes into the project (`tests/generated/...`) and runs in its
CI against real servers; "StackFoundry CI" means a job in this repository's own workflow.

## Rules that hold everywhere

1. **The service's own database is the only source of truth.** Everything else (broker, cache, search index, other
   services) is derived from it or checked against it, never written instead of it.
2. **Side effects are recorded in the same transaction as the change** (outbox, search queue, inbox, saga state), so a
   rollback leaves nothing behind and a commit can't lose them.
3. **Delivery is at least once; effects are once.** Retries and replays are expected. Event ids, the inbox and
   idempotency keys turn repeats into no-ops.
4. **A missing dependency degrades the feature that needs it, not the service.** Writes keep working while the broker,
   cache or search engine is down; a call that cannot be checked answers 503, never a silent guess.
5. **Access is never decided by a derived copy.** Cache entries, search hits and live events are filtered by the same
   policies as reads.

## Matrix

| Feature (ADR) | Dependency that fails | What happens | Consistency | Proved by |
|---|---|---|---|---|
| Change events, outbox (0031) | Broker down | Writes succeed; events wait in `outbox_event`, retried in order with backoff | Every committed change has exactly one event; rolled back ones none | Generated `messaging/outbox.test.ts` ("keeps writes working ... broker is down", "records nothing for a change that rolls back") |
| Relay (0031) | Broker loses data | `replay-events.generated.sh <since>` republishes; consumers dedupe on the event id | Same ids on replay; JetStream stores each once | Generated `outbox.test.ts` (replay with the same ids) and `replay-events.test.ts` (the script) |
| Live events SSE / WebSocket (0038, 0041) | Client disconnects, or misses events | Reconnect with the last id: missed events replayed from the outbox, else `resync` | No gap and no duplicate across the reconnect | Generated `outbox.test.ts` (Last-Event-ID replay, WebSocket resume) |
| Live events (0031, 0041) | Broker down | New streams answer 503 / close 1013 | Clients resume when it is back | Generated `outbox.test.ts`; `LiveFeed.admit` |
| Event consumers, inbox (0039, 0040) | Handler throws, or crash mid-handler | Transaction rolls back; redelivered with backoff; parked as `failed` after the limit | Handled once per (consumer, event id); nothing acknowledged before commit | Generated `messaging/consumers.test.ts` (NATS and MQTT) |
| Event consumers (0040) | Consumer away (MQTT) | Events queue in its persistent session | Delivered in order when it is back | Generated `consumers.test.ts` ("catches up after being away") |
| Sagas (0042) | Step fails, worker dies | Retry with backoff, then reverse compensation; a dead worker's lease expires and the step runs again | Steps at least once, never concurrent under a lease; undo newest first | Generated `messaging/sagas.test.ts` |
| References between services (0035) | Referenced service down, slow or refusing | Write answers 503 (or 400 for unknown/unreadable), stores nothing | No reference is stored unchecked | Generated `federation/references.test.ts` (stubbed service) |
| Broadcasts to many tenants (0073) | Process dies, tenant unavailable, two broadcasts of one record | Every other tenant gets the record; the rest are retried and then shown as failed | No tenant ends with an older version than one it got; there is no all-or-nothing over tenants | Generated `broadcast.test.ts` (dead process, order, two replicas) |
| Gateway (0028, 0043) | One service down | Its routes answer 503 problem+json with `Retry-After` within the 5 s connect timeout; other services keep answering | Isolation per service; recovery without restarting the gateway | Generated `gateway/partial-failure.generated.sh`; StackFoundry CI `generated-microservices` stops each service in turn and reruns the smoke test after restarting it |
| Cache (0026) | Cache down or failing | Reads go to the database | Version counters: a write makes old entries unreachable; restores flush keys | Generated `security/cache.test.ts` |
| Search (0034) | Engine down | Writes succeed; changes wait in `search_queue`; search answers 503 | The indexer reads the current row, so replays and duplicates are harmless | Generated `search/search.test.ts` |
| Document store (0044) | MongoDB down | The API does not start; running requests answer 503 | Writes acknowledged by a majority and journaled; no cross-store transactions (ids only) | Generated `documents/documents.test.ts`, `disaster-recovery/documents-restore.test.ts` |
| Database (DR plan) | Primary lost | Restore or promote the standby | RPO/RTO targets from `disasterRecovery.tier` | Generated `test:dr` suite, StackFoundry CI drills |

## Known gaps

- The partial-failure script runs in compose (StackFoundry CI). The kind job does not yet scale a service to zero.
- References are checked at write time only: a later delete in the other service leaves a dangling id, reported by
  `check-references.generated.sh` (ADR 0035, no cascades by design).
- Sagas and consumers are at least once towards other services: those services must accept idempotency keys.
