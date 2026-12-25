# ADR 0033: Tracing with OpenTelemetry

- Status: accepted
- Date: 2026-12-25
- Phase: P5 (part of observability, after ADR 0032)

## Context
Metrics (ADR 0032) say that something is slow or failing, not where. With messaging (ADR 0031) a change crosses
the API, the database transaction, the outbox relay and the broker, and consumers need to join the trace of the
request that made the change. Tracing must not leak private data and must not let outside callers control it.

## Decision
1. **Opt in.** `observability.tracing` (default false) generates `apps/api/src/observability/tracing.generated.ts`.
   Without `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` nothing leaves the process.
2. **OpenTelemetry SDK 3.x, OTLP/HTTP, manual spans.** `@opentelemetry/sdk-trace` 3.2 with a batch processor and the
   OTLP/HTTP exporter. Spans come from Fastify hooks, not from auto-instrumentation: the generated API is ESM, where
   module patching needs a loader hook and silently does nothing when it is missing (we checked). Manual hooks are
   deterministic and testable.
3. **Spans hold no private data.** A SERVER span per request, named `<method> <route template>`, with method, route
   template and status code only: no URL, query string, headers, bodies, ids, tenants, users or addresses. Only
   `traceparent` and `tracestate` are read, each capped at 512 characters.
4. **Callers cannot steer tracing.** A caller's trace is continued only with `TRACING_TRUST_PARENT=true` (default
   outside production; set it behind the gateway or a trusted proxy). Otherwise it is kept as a span link, so an
   outside caller can neither pick our trace ids nor force sampling. Root spans are sampled at `TRACING_SAMPLE_RATIO`
   (default 0.1 in production, 1 elsewhere); a trusted parent's decision is kept.
5. **Secure export.** Production needs an `https://` endpoint unless `TRACING_TLS_EXEMPT_PRIVATE_NETWORK=true`.
   Credentials go in `OTEL_EXPORTER_OTLP_TRACES_HEADERS`; credentials in the URL are refused. Span limits cap
   attribute sizes and counts. Closing the server flushes queued spans.
6. **Traces through the outbox.** With messaging, the unit of work puts the active traceparent in a transaction-local
   setting; the outbox trigger stores it in `outbox_event.traceparent` only if it is a well-formed W3C traceparent.
   The relay sends it as the CloudEvents `traceparent` extension and wraps each publish in a PRODUCER span in that
   trace. The AsyncAPI schema documents the attribute. Enabling tracing later is a safe migration (add the column,
   replace the trigger function) that reverts cleanly.
7. **Kubernetes.** The Helm chart allows egress to port 4318 in `networkPolicy.monitoringNamespace` only.
8. **Tests.** Generated `tests/generated/security/tracing.test.ts` uses an in-memory exporter: trusted parents are
   continued, untrusted ones linked, malformed ones ignored, no private value appears in any span, and (with
   messaging) the outbox row, the CloudEvent and the PRODUCER span share the caller's trace.

## Consequences
One extra `set_config` per write transaction when tracing and messaging are both on. Database and outgoing HTTP
calls are not separate spans yet; adding them (with the ESM loader hook) is a follow-up, as are trace ids in logs
and consumer-side spans.
