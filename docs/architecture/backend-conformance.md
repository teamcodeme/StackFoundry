# Backend conformance: the features every language must have

The rule is [ADR 0063](../adr/0063-backend-conformance.md). "Required" means a language is not supported in v1.0 without
it. NestJS is the only backend that exists today, so the last column is its state. Go, Java and Python start at zero.

"Tested" means generated tests cover it in CI today. The shared black-box suite (`tests/conformance`,
`npm run test:conformance`) covers the HTTP parts for any language and runs in CI on nine NestJS projects; ADR 0063 lists its
suites and what is not in it yet. Those features are still tested with NestJS in process. The Postman run of ADR 0074 works
for every language too.

| Area | Contract | Required | NestJS |
|---|---|---|---|
| REST | CRUD, paging, sorting, filters, `?include=`, aggregates, bulk create and delete, problem+json, OpenAPI | yes | Tested |
| REST | Record tools: export (CSV, NDJSON, XLSX), clone, check-unique, autocomplete, impact, timeline, anonymize | yes | Tested ([ADR 0069](../adr/0069-record-tools.md)), not yet for MongoDB records |
| REST | Bulk change, replace and status transition, trends, pivot | yes | Tested ([ADR 0070](../adr/0070-reports-and-bulk-changes.md)), not yet for MongoDB records |
| REST | The API contract names every route; a Postman collection made from it runs against the service without an unknown answer | yes | Tested with Newman ([ADR 0074](../adr/0074-complete-contract-and-postman.md)) |
| REST | MessagePack next to JSON for bodies and answers, chosen by the caller, with the data model of JSON | yes | Tested ([ADR 0075](../adr/0075-messagepack.md)) |
| REST | Questions in plain language: a model picks one read request, which runs with the caller's permissions; no record goes to the provider | yes | Tested with a stand-in provider ([ADR 0076](../adr/0076-questions-in-plain-language.md)), not yet for MongoDB records |
| REST | Offline clients: `GET /api/sync` gives each record and change once and none too few; `Idempotency-Key` and `If-Match` on single writes | yes | Tested ([ADR 0077](../adr/0077-offline-clients.md)), tenancy single and shared, not yet for MongoDB records |
| Read APIs | GraphQL, gRPC, gRPC-Web, all read-only and with the REST access rules | yes | Tested |
| Identity | JWT and Keycloak/OIDC, cached signing keys, roles, owner rows, field rules | yes | Tested |
| Identity | Access rules changed while the service runs | yes | Tested ([ADR 0072](../adr/0072-access-rules-at-runtime.md)) |
| Tenancy | Save one record in many tenants, with a result for each | yes | Tested ([ADR 0073](../adr/0073-broadcasts.md)) |
| Tenancy | Shared, schema, database and hybrid; federated reads | yes | Tested; Helm for hybrid is deployed in CI |
| Record lifecycle | Audit log, soft delete, drafts, archive, read receipts | yes | Tested |
| Events | Transactional outbox, NATS and MQTT, publishing, consumers with an inbox, sagas | yes | Tested |
| Events | SSE and WebSocket with resume | yes | Tested |
| Background work | Outbox relay, search indexer and consumers with leases | yes | Tested |
| Background work | Jobs on a schedule, run by one replica, also started by an HTTP call | yes | Tested ([ADR 0071](../adr/0071-scheduled-jobs.md)) |
| Documents | MongoDB next to PostgreSQL, embedded entities | yes | Tested |
| Search | Elasticsearch through a queue table | yes | Tested |
| Files | One storage interface over the S3 API: AWS S3 and self-hosted stores | yes | Tested on SeaweedFS |
| Files | Google Cloud Storage through its S3-compatible API | yes | Not tested on a real bucket |
| Cache | Redis or Valkey, keys per tenant and service | yes | Tested |
| Performance | Connection pools, limits on page size, statement timeouts | yes | Tested |
| Performance | Rate limit for each address or user | yes | Tested |
| Performance | Rate limit counted over all replicas when a cache is configured | yes | Tested ([ADR 0065](../adr/0065-shared-rate-limits.md)); client plans in the managed gateway have their own count (ADR 0061) |
| Observability | Prometheus metrics, alert rules, OpenTelemetry traces | yes | Tested |
| Observability | Datadog and StatsD push | yes | Tested against a stand-in agent |
| Observability | Usage metering per tenant, caller and route | yes | Tested |
| Observability | Structured logs: one JSON line per request with route, status, time and request id, never a token or a body | yes | Tested ([ADR 0064](../adr/0064-structured-logs.md)) |
| Observability | Environment name (such as staging) on metrics, traces and logs | yes | Tested: `APP_ENVIRONMENT` ([ADR 0064](../adr/0064-structured-logs.md)) |
| Observability | Live system status for administrators, as an API and an event stream | yes | Tested ([ADR 0066](../adr/0066-system-status.md)) |
| Delivery | Container image, health routes, Compose, Helm with autoscaling on CPU, secret stores | yes | Tested |
| Delivery | SonarQube scan, build and deploy scripts | yes | Generated |
| Delivery | AWS Lambda | no | Tested for NestJS |
| Delivery | Google Cloud Run, with the same container image | yes | Tested without a Google account ([ADR 0067](../adr/0067-google-cloud-run.md)) |
| Recovery | Encrypted backups, restore, drill, runbooks, standby | yes | Tested |

Vercel Functions are not a target for services (Diya chose "Add Google Cloud Run only", 2026-12-27): they cannot keep the
outbox relay, event consumers and open sockets running. Service discovery belongs to the gateway, not to a backend language
([ADR 0068](../adr/0068-gateway-service-discovery.md)). A backend of any language is found the same way: by the label and
the annotation its Helm chart puts on the Service, and by accepting the `service:<entity>:read` roles.
