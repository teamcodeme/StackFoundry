# ADR 0064: Structured logs and the name of the environment

- Status: Accepted (Diya asked for the features in the go-duck summary to be covered, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0032](0032-observability-metrics.md), [ADR 0033](0033-tracing-opentelemetry.md)

## Decision

1. **One JSON object per line, on standard output**, is the default in production. Text for people is the default
   elsewhere. The platform (Docker, Kubernetes, a log agent) collects and stores the lines; the API has no log files,
   shipping or rotation.
2. **The field names are a contract** that every backend language meets: `time` (ISO 8601, UTC), `level` (`error`, `warn`,
   `info`, `debug`), `service`, `environment`, `logger`, `message`, and `requestId` and `traceId` when there is a request.
   Other fields of a message are kept, but cannot replace `time`, `level`, `service`, `environment`, `logger` or `message`.
3. **One line per answered request**, `logger: "request"`, with `method`, `route`, `status` and `ms`. `route` is the
   template (`/api/products/:id`). A 5xx answer is an `error`. Successful health checks are left out.
4. **`APP_ENVIRONMENT`** names the deployment on logs (`environment`), metrics (label `environment`) and traces
   (`deployment.environment.name`, the OpenTelemetry name). `NODE_ENV` cannot do this: staging runs with
   `NODE_ENV=production`.
5. **No logging library in the API.** The Nest logger interface needs one small class. The composer already uses pino
   through Fastify and is set to the same field names.
   - Considered: pino in the API as well. It is faster when a process writes very many lines, but adds a dependency tree to
     every generated project for one line per request.

## Security

| Threat | Control |
| --- | --- |
| Information disclosure: ids, search text or tokens in a URL reach the log | Only the route template is logged; never the URL, headers, body, user or client address. The one exception is the audit line of a call to an open API at the gateway ([ADR 0046](0046-service-grpc-and-composition-gateway.md)), where the address is the only trace of the caller |
| Information disclosure: a library puts a credential in an error text | `Bearer` and `Basic` values and passwords in connection URLs are removed from every line |
| Tampering: a line break in a message forges an entry | Values are JSON strings, so a message stays on its line |
| Denial of service: huge messages | Text values are cut at 8,192 characters |

Who did what stays in the audit log, which is append-only and backed up. Logs hold nothing to restore.
