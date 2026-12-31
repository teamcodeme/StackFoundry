# ADR 0080: Events between services in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0031](0031-messaging-outbox.md), [0038](0038-live-events-resume.md), [0039](0039-event-consumers-inbox.md),
  [0040](0040-mqtt-event-consumers.md), [0041](0041-live-events-websocket.md), [0042](0042-sagas.md),
  [ADR 0078](0078-native-go-backend.md)

## Context

Services in different languages must understand each other's events. A Go service has to record, publish and consume them as
a NestJS service does: the same tables, subjects, envelope, settings, live streams and recovery script.

## Decision

1. **The database and the contract are shared, the program is not.** Triggers, tables, AsyncAPI document, runbook and
   replay script come from the same templates for every language. A Go and a NestJS service can take part in one flow.
2. **One small `Broker` interface, two brokers.** Everything above it (relay, inbox, live events) does not know whether it
   talks to NATS or MQTT. One set of checks, `brokertest`, runs against real servers for both: order, repeated delivery,
   what came while a consumer was away, and a connection that is cut.
3. **The relay never lets a change overtake another one.** One instance publishes at a time, in the order of the changes. An
   event that the broker refuses holds up those behind it.
4. **An event of an entity that is no longer in the schema is set aside.** It gets the error `unknown resource` and holds up
   nothing. The NestJS relay stopped there for good; it now does the same.
5. **A handler works in one transaction with the note that it did.** That gives an effect once from a delivery at least once.
   After the last attempt the event is parked with its error. A failure of the service's own database uses up no attempt.
   Handlers and sagas of a tenant run as that tenant, so row-level security holds for them too.
6. **Sagas are typed.** `saga.Define` takes the type of the data; steps get and change that type. A step runs under a lease,
   outside of any transaction, and has the same idempotency key each time.
7. **Live events use the policies of reads.** What a stream shows is decided when it opens, and it ends with the token. A
   caller who sees only their own records of an entity gets no events of it, because an event does not say whose it is.
8. **The live events have a suite for every language**, `tests/conformance/suites/events`: over SSE and WebSocket, with
   resume, tenants, roles and limits. The replay script has a drill, for every language too; it had none.
9. **Not yet:** trace context in events, which comes with tracing in Go. Schema, database and hybrid tenancy have no
   messaging in any language.

Libraries: `nats.go`, Eclipse Paho for MQTT 5, and `coder/websocket`. A project with one broker has the code of both, because
the runtime is one module.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody else publishes events | The broker needs a user and password, in production over TLS with a checked certificate |
| Spoofing | Another website opens a WebSocket for a signed-in person | The ticket proves the caller; the origin is checked before that |
| Tampering | A message that is no event reaches a handler | The envelope is checked, and what does not fit is dropped with a log line |
| Repudiation | Events are replayed without a trace | The script writes `dr.events_replay` into the audit log |
| Information disclosure | An event tells what its reader may not see | Events hold ids, never fields; streams apply tenant, role and owner rules |
| Information disclosure | A ticket is read from the database or a log | Only its SHA-256 hash is stored; it is sent inside the socket, works once and for 30 seconds |
| Information disclosure | `MESSAGING_URL` appears in an error | Errors name the setting, never its value |
| Denial of service | Many streams, or a reader that stops reading | Limits for the instance and each caller; a reader that falls behind is cut off and can resume |
| Denial of service | One bad event blocks a handler for ever | It is parked after `MESSAGING_CONSUMER_MAX_DELIVER` attempts |
| Elevation of privilege | A handler works across tenants | Its transaction belongs to the tenant of the event |

## Disaster recovery

No new store: outbox, inbox, tickets and sagas are tables in the database and in its backups. When the broker is down, events
wait. When it lost them, `replay-events.generated.sh` sends them again with the same ids, for as long as the outbox keeps them
(168 hours unless set otherwise). The new drill runs that script on a copy of the tables. The runbook is `messaging-recovery.md`.

## Consequences

- `go test ./...` in a generated project checks the database and broker parts only with `TEST_DATABASE_URL` and
  `TEST_MESSAGING_URL`. The generated CI workflow sets both.
- NestJS projects with messaging change too: the relay fix, the suite and the drill arrive with the next generation.

## Testing

The CI job `generated-go` runs `go-store` with NATS and `go-tenant-store` with MQTT: the tests of the runtime with the race
detector, the conformance suites with live events, and the recovery drills. The job counts skipped tests, so a missing broker
cannot pass unnoticed. A generator test keeps the tables in the runtime's tests equal to those of the generated migrations.

## Update: two connections for MQTT

A service that publishes on the connection it listens on gets its own event back before the acknowledgement. TCP then holds the
acknowledgement up for 40 ms, so at most 25 events left in a second. The service now has one connection for each. The broker
tests publish 50 events, one after the other, and allow a second for them.
