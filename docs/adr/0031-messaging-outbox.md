# ADR 0031 — Messaging: transactional outbox, NATS JetStream, live events (Phase 5, part 5)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADRs 0016 (shared tenancy), 0021 (access policies) and 0029
(Kubernetes). Part of issue #38.

## Context
The roadmap promises NATS/MQTT, outbox/saga, SSE/WebSockets and AsyncAPI for Phase 5, and the config already accepts
`integrations.messaging: nats | mqtt | kafka`, but nothing was generated. Publishing from the service after a write
loses events when the process dies between commit and publish, and publishing before commit announces changes that
roll back. The audit service writes on its own connection, so it cannot carry events either.

## Decision
1. **Outbox in the writing transaction, recorded by the database.** `integrations.messaging: nats` adds a platform
   table `outbox_event` (bigint identity for order, random `event_id` for identity, tenant, resource, action, record
   id, `published_at`, `attempts`, `last_error`) and an `AFTER INSERT OR UPDATE OR DELETE` trigger on every entity
   table that calls `outbox_record('<Entity>')`. Every write path (services, fixtures, scripts, restores) records its
   event in the same transaction, so an event exists exactly when its change committed. The function runs with a fixed
   `search_path`. Join and receipt tables publish nothing of their own.
2. **Thin events.** An event names the resource, action, record id and tenant, never field values. Consumers read the
   record through the API, where row, field and tenant policies apply; nothing in the broker needs encrypting or
   redacting, and changing a field policy cannot leak through old events.
3. **Relay with one publisher.** `OutboxRelay` takes `pg_try_advisory_xact_lock` so one replica publishes at a time,
   reads pending rows in id order with `FOR UPDATE SKIP LOCKED`, publishes CloudEvents 1.0 JSON to JetStream with the
   event id as `Nats-Msg-Id` (deduplicated within the stream's 2 minute window), and marks rows published in the same
   transaction. A failed publish stops the batch, records `attempts` and `last_error`, and retries with backoff to
   30 s, so order holds. Published rows are purged after `MESSAGING_OUTBOX_RETENTION_HOURS` (168), which is the replay
   window. Delivery is at least once; consumers deduplicate on the event id.
4. **Subjects and stream.** Single tenancy: `<prefix>.<resource>.<action>`. Shared tenancy:
   `<prefix>.t.<tenant>.<resource>.<action>` and `<prefix>.global.<resource>.<action>`, so broker permissions and
   consumers can be scoped per tenant. The API creates the stream `<PREFIX>_EVENTS` on `<prefix>.>` if it is missing
   (file storage, `MESSAGING_STREAM_MAX_AGE_HOURS`) and never changes an existing one.
5. **Live events over SSE.** `GET /api/events` (permission `events:read`, granted to every role that may read some
   resource) streams events as server-sent events. Access is decided when the stream opens: only resources the caller
   may read, owner-scoped resources only for callers who see every row (bypass roles), and in shared tenancy only the
   selected tenant plus shared reference data. Streams end after `MESSAGING_SSE_MAX_SECONDS` (900) or at token expiry,
   connections are capped per process and per caller (429), and the endpoint answers 503 while the broker is away.
6. **Secure by default.** Production needs `MESSAGING_URL` with a user and password and `tls://`, unless
   `MESSAGING_TLS_EXEMPT_PRIVATE_NETWORK=true`. Compose runs `nats:2.15-alpine` with JetStream, a password from the
   environment, a read-only root file system, no capabilities and no host port. The Helm chart adds the secret key,
   a pod label and an egress rule to the broker; kind gets a throwaway broker.
7. **Disaster recovery.** The database is the system of record. Broker down: writes continue, events wait.
   Broker data lost: `disaster-recovery/messaging/replay-events.generated.sh <since>` (needs `CONFIRM_REPLAY=yes`,
   audited) marks events since a time as pending and the relay republishes them with the same ids. Database restored:
   the outbox comes back with the data; runbook `messaging-recovery.md` covers consumers resynchronising. Restore
   checks include `outbox_event`.
8. **Contract and tests.** `packages/contracts/asyncapi/asyncapi.generated.yaml` (AsyncAPI 3.0) documents every
   channel and the event schema. Generated `tests/generated/messaging/outbox.test.ts` runs against a real NATS server
   (`TEST_MESSAGING_URL`; it fails in CI without one): exactly one event per committed change, none for a rollback,
   writes and pending events while publishing fails, order, subjects, deduplication on replay, and the SSE stream
   with a refused caller. The generated and repository CI start NATS.

## MQTT (addendum, P5 part 7)
`integrations.messaging: mqtt` reuses everything above except the broker client. The outbox, the relay, the SSE
endpoint, the replay script and the tests are the same; only `broker.generated.ts` changes:
- MQTT 5 over `mqtt.js` 5.18.1 (`mqtt://` or `mqtts://`, CA via `MESSAGING_TLS_CA_FILE`, certificates verified).
- QoS 1 publishes with the event id as a user property, timed out by `MESSAGING_PUBLISH_TIMEOUT_MS`; offline publishes
  are refused rather than queued in memory, because the outbox is the queue.
- Topics are the subjects with `/` as the level separator (`sf/<project>/<resource>/<action>`, shared tenancy
  `.../t/<tenant>/...` and `.../global/...`); the CloudEvents `type` keeps the dotted form for both providers.
- MQTT has no broker-side deduplication or history, so consumers deduplicate on the CloudEvents id and use persistent
  sessions; a replay republishes the same ids in order (the generated test checks this).
- Production needs credentials and `mqtts://` unless `MESSAGING_TLS_EXEMPT_PRIVATE_NETWORK=true`. Compose runs
  `eclipse-mosquitto:2.0` as uid 1883 with anonymous access off, a password file written to tmpfs at start, a
  read-only root file system, no capabilities and no host port; Helm opens egress on 1883; kind gets a throwaway
  Mosquitto. Fixture tenant-store uses MQTT, so CI covers both providers.

## Scope and follow-ups
Supported: `native-nestjs` with tenancy `single` or `shared`, Compose and Kubernetes, NATS JetStream or MQTT 5.
Schema and database tenancy are refused for now (tenant tables live outside one outbox; a per-tenant outbox relay is
a follow-up). Kafka stays unsupported on the native generator. Sagas (done, ADR 0042), consumer handlers (done, ADR 0039; MQTT ADR 0040), WebSockets (done, ADR 0041), Last-Event-ID resume (done, ADR 0038)
and per-tenant broker accounts are follow-ups of #38.

## Consequences
Every write pays one extra insert, in the same transaction. Events survive process crashes and broker outages, and
order per record follows commit order. Consumers must be idempotent, which the stable event id makes simple.
