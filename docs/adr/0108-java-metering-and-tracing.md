# ADR 0108: Usage metering and tracing in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0033](0033-tracing-opentelemetry.md), [0055](0055-usage-metering.md), [0084](0084-go-metering-and-tracing.md),
  [0100](0100-native-java-backend.md)

## Context

`observability.metering: true` tells who uses which route how much. `observability.tracing: true` follows a request through the service
and its events. NestJS and Go services have both; Java services refused the settings.

## Decision

1. **Table, routes, permissions, limits, settings, spans and headers** are those of ADR 0033, 0055 and 0084. Replicas in several
   languages could share one database and one collector.
2. **Metering** is `platform.usage`. It counts in memory and writes with one statement every `METERING_FLUSH_MS`, before each report and
   after the last request at shutdown. The counts are kept when the database is away. Every replica writes its rows in the same order,
   so that two of them never wait for each other.
3. **A gRPC call counts under the REST route that it reads**, because it is answered by it (ADR 0105).
4. **Tracing is in two packages.** `platform.tracing` says what a span is and needs no library. `platform.tracing.otlp` sends spans with
   the OpenTelemetry SDK and the HTTP client of Java. A project without tracing has neither that package nor its libraries.
5. **No agent, no Spring starter.** An agent changes code while it is loaded, and both make spans of everything that they know, with
   addresses and statements in them. Here a span has a method, a route template and a status.
6. **The trace of a trusted caller goes on without a collector**, to the events and to `traceId` in the log. The trace of an untrusted
   caller is only a link of the span.
7. **Methods that callers make up count as `OTHER`** in metrics, usage and spans.

## Security (STRIDE)

The controls of ADR 0033 and 0055 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A tenant is charged for the requests of others | Only the tenant whose membership was checked counts |
| Tampering | Callers fill the table with methods or paths that they make up | Route templates, one name for unknown methods and one for unknown paths |
| Tampering | A `traceparent` or the subject of a token holds characters that the database or the log refuses | A `traceparent` must have its exact form; a token whose subject has a zero byte is not valid |
| Information disclosure | The credentials of the collector show in a log or an error | They are never logged; a wrong setting is named without its value |
| Information disclosure | A failed event puts the text of its error into a span | The span only says that it failed |
| Denial of service | The collector is slow or away | Spans are sent in the background, at most 2,048 wait, and more are dropped |
| Denial of service | The database is away when the service stops | The last write has 5 seconds |

## Disaster recovery

`usage_counter` is in the backup and the restore check. A crash loses the counts of one flush interval, as in ADR 0055. Spans are not
backed up: they belong to the collector.

## Testing

The runtime tests metering on PostgreSQL (tenants, errors, a database that is away, old rows) and tracing with the exporter of
OpenTelemetry's tests and with a small collector over HTTP. The `operations` and `events` suites run in CI on `java-store` and
`java-tenant-store`, which send traces; the other Java fixtures have metering only.
