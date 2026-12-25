# ADR 0032 — Observability: Prometheus metrics and recovery alerts (Phase 5, part 6)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADRs 0010 (disaster recovery baseline), 0029 (Kubernetes) and
0031 (messaging).

## Context
The roadmap lists observability for Phase 5. Generated APIs logged, and backups already wrote a node_exporter textfile
(`backup.prom`), but nothing exposed request, security or outbox signals, and nothing alerted when backups went stale
or events piled up. The DR plan is only as good as the signal that tells an operator to use it.

## Decision
1. **`observability.metrics` (default true).** The NestJS generator adds `prom-client` metrics:
   `http_server_request_duration_seconds` by method, route template and status class (never raw URLs, ids,
   tenants or users), `stackfoundry_security_events_total` by audit action and outcome (from `AuditService.security`),
   the outbox relay's published, failed, pending and oldest-pending-age series (with messaging), process and runtime
   metrics, and `stackfoundry_app_info`. Every series carries `project`.
2. **Own port, never the API.** A plain `node:http` server on `METRICS_PORT` (9464) answers `GET /metrics` only,
   started after the API listens and not keeping the process alive. It is never routed by the gateway, the ingress or
   the web container. `METRICS_PORT` must differ from `PORT`. With `METRICS_TOKEN` (32+ characters) it needs
   `Authorization: Bearer` (constant-time comparison). Production refuses to start without a token unless
   `METRICS_AUTH_EXEMPT_PRIVATE_NETWORK=true`, which compose (port not published) and the Helm chart (NetworkPolicy
   ingress from `networkPolicy.monitoringNamespace` only) set.
3. **Alert rules tied to runbooks.** `infrastructure/monitoring/alerts.generated.yaml`: API absent, 5xx ratio,
   p95 latency, authentication/authorization failures, backup older than the backup interval (the RPO's budget) or
   missing, outbox backlog (messaging). Each rule names the runbook to follow.
4. **Tests.** Generated `tests/generated/security/metrics.test.ts`: metrics are not served on the API port, need the
   token, label by route template with no ids, and count security events.

## Scope and follow-ups
Tracing (OpenTelemetry/OTLP with W3C trace context), log shipping, dashboards and PodMonitor/ServiceMonitor objects
are follow-ups. External providers keep their own observability.

## Consequences
One dependency (`prom-client`) and one extra port per API instance. Operators get the signals that start the DR
runbooks (stale backups, broker loss) instead of finding out during an incident.
