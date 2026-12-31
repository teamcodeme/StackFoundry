# ADR 0084: Usage metering and tracing in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0033](0033-tracing-opentelemetry.md), [0055](0055-usage-metering.md), [0078](0078-native-go-backend.md)

## Context

`observability.metering: true` tells who uses which route how much. `observability.tracing: true` follows a request through
the service and its events. NestJS services have both; Go services need the same tables, routes, settings and guarantees.

## Decision

1. **Metering** is `internal/platform/usage`. It counts in memory, adds to `usage_counter` every `METERING_FLUSH_MS`, before
   each report and after the last request at shutdown, and keeps the counts when the database is away. The reports, their
   permissions and limits are those of ADR 0055.
2. **Replicas write their rows in the same order**, so that two of them never wait for each other.
3. **A gRPC call counts under the REST route that it reads**, because it is answered by it (ADR 0081).
4. **Tracing is in two packages.** `internal/platform/tracing` starts the spans with the small OpenTelemetry API. The SDK and
   the OTLP exporter are in `tracing/otlp`, which is part of the program only when a project has tracing.
5. **Spans, headers and settings are those of ADR 0033.** The trace of a trusted caller also goes on to the events when no
   collector is configured. The trace id is on every line of the log that belongs to a request.
6. **Methods that callers make up count as `OTHER`** in metrics, usage and spans. A Go server accepts any word as a method, so
   each would otherwise be a new row, label or name.
7. **The shared `events` suite checks the trace**: a change made with a `traceparent` gives an event of the same trace. NestJS
   passes it too.

Libraries: `go.opentelemetry.io/otel` with its SDK and the OTLP/HTTP exporter, version 1.48.

## Security (STRIDE)

The controls of ADR 0033 and 0055 hold. What is special to Go:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A tenant is charged for the requests of others | Only the tenant whose membership was checked counts |
| Tampering | Callers fill the table with methods or paths that they make up | Route templates, one name for unknown methods and one for unknown paths |
| Tampering | A token whose subject holds a zero byte stops every write, because PostgreSQL refuses it | Such a token is not valid |
| Information disclosure | An exporter's error shows the credentials of the collector | Errors go through the logger, which removes them; a wrong setting is named without its value |
| Information disclosure | A failed event puts the text of its error into a span | The span only says that it failed |
| Denial of service | The collector is slow or away | Spans are sent in the background, at most 2,048 wait, and more are dropped |

## Disaster recovery

`usage_counter` is in the backup and the restore check. A crash loses the counts of one flush interval, as in ADR 0055. Spans
are not backed up: they belong to the collector.

## Testing

The runtime tests metering on PostgreSQL (tenants, errors, a database that is away, old rows) and tracing with the exporter of
OpenTelemetry's tests and with a small collector over HTTP. The `operations` and `events` suites run in CI on `go-store` and
`go-tenant-store`.
