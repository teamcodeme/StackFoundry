# ADR 0040 — Event consumers on MQTT (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Extends ADR 0039 (consumers and inbox) to `integrations.messaging: mqtt`
(ADR 0033). Part of issue #38.

## Context
ADR 0039 gave NATS projects idempotent consumers through durable JetStream consumers. MQTT projects had none. MQTT 5
has no negative acknowledgement and no broker-side redelivery delay, and its shared subscriptions are the obvious way
to spread load. We tested Mosquitto 2.0 locally: a persistent session (`clean: false`, session expiry) queues QoS 1
messages while the client is away and redelivers unacknowledged ones (with DUP) after a crash. A shared subscription
(`$share/...`) did not redeliver the in-flight message after a crash, so it cannot give at-least-once here.

## Decision
1. **One persistent session per handler.** Client id `<project>-<handler>`, `clean: false`, session expiry 7 days
   (the sources' outbox replay window), QoS 1 subscriptions to the handler's topic filters. Events queue on the broker
   while the consumer is down and arrive in order.
2. **One instance holds it.** A second client with the same id would take the session over, so each handler's loop
   first takes a session-level Postgres advisory lock (`inbox:<client id>`) on its own connection; other replicas poll
   every 5 s. Losing the lock connection ends the session so another instance can take over. The inbox makes the
   overlap during a takeover safe.
3. **Acknowledge after handling.** The client's `handleMessage` hook sends the PUBACK only once the delivery is handled,
   is a duplicate, or is parked, so a crash means redelivery. Deliveries are handled one at a time.
4. **Retries in place.** Without a negative acknowledgement, a failing handler is retried in the same delivery with
   backoff (`MESSAGING_CONSUMER_RETRY_MS`, doubling, at most 30 s) up to `MESSAGING_CONSUMER_MAX_DELIVER` attempts, then
   parked in `inbox_event` exactly as on NATS. If even parking fails (database down), it waits and tries again without
   counting the attempt.
5. **Same inbox, same handler file.** `inbox_event`, `event-handlers.ts`, the config keys and the runbook section are
   shared with NATS; `subjects` holds MQTT topic filters (`sf/<service>/product/#`). The generated Mosquitto keeps up to
   100,000 queued messages per session (`max_queued_messages`, default 1000).

## Verification
Generated `consumers.test.ts` against a real Mosquitto (required in CI): handled once across redeliveries; rollback,
retry and parking; junk dropped; a live session handles the same event published twice once, and an event published
while the consumer was shut down arrives when it starts again; a held advisory lock keeps a second instance from taking
the session until it is released.

## Consequences
MQTT services get the same exactly-once effects as NATS ones. Throughput per handler is one instance at a time (no
shared subscriptions); split work across handlers for parallelism. A poison event delays the events behind it by its
retries (at most about the sum of the backoffs) before it is parked. A session lost on the broker (rebuilt, expired or
over the queue limit) is recreated with only new events; replay the source to backfill (runbook).
