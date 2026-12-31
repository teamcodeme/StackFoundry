# ADR 0104: Events between services in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0031](0031-messaging-outbox.md), [0038](0038-live-events-resume.md), [0039](0039-event-consumers-inbox.md),
  [0040](0040-mqtt-event-consumers.md), [0041](0041-live-events-websocket.md), [0042](0042-sagas.md),
  [0080](0080-go-events-between-services.md), [0100](0100-native-java-backend.md)

## Context

NestJS and Go services tell each other what changed, show changes to callers as they happen, and run workflows over several services.
Java services refused `integrations.messaging`. They have to take part in the same flows, with the same events.

## Decision

1. **Tables, subjects, envelope, settings and limits are those of ADR 0080.** The AsyncAPI document, the replay script with its drill and
   the runbook come from the same templates. The project can change its language: events that wait in the outbox are published by the
   other service.
2. **One `Broker` interface, two brokers**, NATS JetStream (`jnats`) and MQTT 5 (HiveMQ client). One set of checks, `BrokerContract`,
   runs against a real server for both. MQTT has one connection to publish and one to listen (see the update of ADR 0080).
3. **A project has the code and the library of its own broker only.** The generator leaves the package of the other one out, and its
   library out of `pom.xml`. A project without events has neither. That is less to patch, and 6 MB less for most projects.
4. **Handlers and sagas are Spring components.** Every bean of the type `EventHandler` or `Saga<...>` takes part, wherever it is.
   `OwnEventHandlers` and `OwnSagas` in the `app` package are yours and show how. `Sagas` starts a saga, also within the transaction of a
   handler. The sagas are made known to it after all components exist, so a rule about records may start a saga that works with records.
5. **All of it is a `Loop`** (ADR 0103): the relay, each handler, and the runner of the sagas. When the service stops, nothing new
   begins, callers with a stream or a socket are told, work that has begun ends, and the connection to the broker goes last.
6. **WebSockets are those of Tomcat, behind the one servlet.** The request passes the same checks as every other one, and only then does
   the server upgrade it. There is no second way in.
7. **Without `MESSAGING_URL` the service starts and says so**, and events wait in the outbox. In production the setting is required.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody else publishes events | The broker needs a user and password, in production over TLS with a checked certificate and host name |
| Spoofing | Another website opens a WebSocket for a signed-in person | The ticket proves the caller; the origin is checked before that |
| Tampering | A message that is no event reaches a handler | The envelope is checked, and what does not fit is dropped with a log line |
| Repudiation | Events are replayed without a trace | The script writes `dr.events_replay` into the audit log |
| Information disclosure | An event tells what its reader may not see | Events hold ids, never fields; streams apply tenant, role and owner rules |
| Information disclosure | A ticket is read from the database or a log | Only its SHA-256 hash is stored; it is sent inside the socket, works once and for 30 seconds |
| Information disclosure | `MESSAGING_URL` appears in an error or in the settings that a log shows | Errors name the setting, never its value; the address shows its host and port only |
| Denial of service | Many streams, or a reader that stops reading | Limits for the instance and each caller; a reader that falls behind is cut off and can resume |
| Denial of service | One bad event blocks a handler for ever | It is parked after `MESSAGING_CONSUMER_MAX_DELIVER` attempts |
| Elevation of privilege | A handler or a saga works across tenants | Its transaction belongs to the tenant of the event |

## Disaster recovery

No new store: outbox, inbox, tickets and sagas are tables in the database and in its backups. When the broker is down, events wait. When
it lost them, `replay-events.generated.sh` sends them again with the same ids, and the generated drill proves it. The runbook is
`messaging-recovery.md`.

## Not covered

- Trace context in events, which comes with tracing in Java.
- Events with a schema or a database for each tenant, as in the other languages.
- The conformance suites do not check handlers and sagas in any language, because those are code of the project. The runtime's tests do.

## Testing

The runtime tests the relay, inbox, sagas and streams against PostgreSQL, both brokers against real servers, and an event on its way
through a whole service: from the outbox to a stream, a handler and a saga. In CI, `java-store` has NATS and `java-tenant-store` has MQTT, and
both pass the conformance suite for live events and the drill for the replay. No test of the runtime may be skipped there.
