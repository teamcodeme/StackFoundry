# Backend conformance: the features every language must have

The rule is [ADR 0063](../adr/0063-backend-conformance.md). "Required" means a language is not supported in v1.0 without
it. Go has its first twenty-two parts ([ADR 0078](../adr/0078-native-go-backend.md), [ADR 0079](../adr/0079-go-shared-tenancy.md),
[ADR 0080](../adr/0080-go-events-between-services.md), [ADR 0081](../adr/0081-go-grpc.md),
[ADR 0082](../adr/0082-go-messagepack-and-access-rules.md), [ADR 0083](../adr/0083-go-scheduled-jobs.md),
[ADR 0084](../adr/0084-go-metering-and-tracing.md), [ADR 0085](../adr/0085-go-cache-and-shared-rate-limits.md), [ADR 0086](../adr/0086-go-file-storage.md), [ADR 0087](../adr/0087-go-search.md), [ADR 0088](../adr/0088-go-graphql.md), [ADR 0089](../adr/0089-go-kubernetes.md), [ADR 0090](../adr/0090-go-cloud-run.md), [ADR 0091](../adr/0091-go-questions-in-plain-language.md), [ADR 0092](../adr/0092-go-offline-clients.md), [ADR 0093](../adr/0093-go-schema-per-tenant.md), [ADR 0094](../adr/0094-go-tenant-databases.md), [ADR 0095](../adr/0095-go-reads-and-broadcasts-across-tenants.md), [ADR 0096](../adr/0096-go-mongodb-documents.md), [ADR 0097](../adr/0097-go-several-services.md), [ADR 0098](../adr/0098-go-full-stack.md), [ADR 0099](../adr/0099-go-aws-lambda.md)); what it lacks is refused by name when a project asks for it. Java has its
first eighteen parts ([ADR 0100](../adr/0100-native-java-backend.md), [ADR 0101](../adr/0101-java-tenants.md), [ADR 0102](../adr/0102-java-tenant-databases.md), [ADR 0103](../adr/0103-java-reads-and-broadcasts-across-tenants.md), [ADR 0104](../adr/0104-java-events-between-services.md), [ADR 0105](../adr/0105-java-grpc.md), [ADR 0106](../adr/0106-java-messagepack-and-access-rules.md), [ADR 0107](../adr/0107-java-scheduled-jobs.md), [ADR 0108](../adr/0108-java-metering-and-tracing.md), [ADR 0109](../adr/0109-java-cache-and-shared-rate-limits.md), [ADR 0110](../adr/0110-java-file-storage.md), [ADR 0111](../adr/0111-java-search.md), [ADR 0112](../adr/0112-java-graphql.md), [ADR 0113](../adr/0113-java-kubernetes-and-cloud-run.md), [ADR 0114](../adr/0114-java-questions-in-plain-language.md), [ADR 0115](../adr/0115-java-offline-clients.md), [ADR 0116](../adr/0116-java-documents.md), [ADR 0117](../adr/0117-java-several-services.md)), with the same rule. Python starts at zero.

"Tested" means generated tests cover it in CI today. The shared black-box suite (`tests/conformance`,
`npm run test:conformance`) covers the HTTP parts for any language and runs in CI on nine NestJS projects, eight Go projects and five Java projects; ADR 0063 lists its
suites and what is not in it yet. Those features are still tested with NestJS in process. The Postman run of ADR 0074 works
for every language too.

| Area | Contract | Required | NestJS | Go | Java |
|---|---|---|---|---|---|
| REST | CRUD, paging, sorting, filters, `?include=`, aggregates, bulk create and delete, problem+json, OpenAPI | yes | Tested | Tested | Tested |
| REST | Record tools: export (CSV, NDJSON, XLSX), clone, check-unique, autocomplete, impact, timeline, anonymize | yes | Tested ([ADR 0069](../adr/0069-record-tools.md)), not yet for MongoDB records | Tested | Tested |
| REST | Bulk change, replace and status transition, trends, pivot | yes | Tested ([ADR 0070](../adr/0070-reports-and-bulk-changes.md)), not yet for MongoDB records | Tested | Tested |
| REST | The API contract names every route; a Postman collection made from it runs against the service without an unknown answer | yes | Tested with Newman ([ADR 0074](../adr/0074-complete-contract-and-postman.md)) | Tested by the conformance suites; not with Newman | Tested by the conformance suites; not with Newman |
| REST | MessagePack next to JSON for bodies and answers, chosen by the caller, with the data model of JSON | yes | Tested ([ADR 0075](../adr/0075-messagepack.md)) | Tested ([ADR 0082](../adr/0082-go-messagepack-and-access-rules.md)) | Tested ([ADR 0106](../adr/0106-java-messagepack-and-access-rules.md)) |
| REST | Questions in plain language: a model picks one read request, which runs with the caller's permissions; no record goes to the provider | yes | Tested with a stand-in provider ([ADR 0076](../adr/0076-questions-in-plain-language.md)), not yet for MongoDB records | Tested with a stand-in provider ([ADR 0091](../adr/0091-go-questions-in-plain-language.md)) | Tested with a stand-in provider ([ADR 0114](../adr/0114-java-questions-in-plain-language.md)) |
| REST | Offline clients: `GET /api/sync` gives each record and change once and none too few; `Idempotency-Key` and `If-Match` on single writes | yes | Tested ([ADR 0077](../adr/0077-offline-clients.md)), tenancy single and shared, not yet for MongoDB records | Tested ([ADR 0092](../adr/0092-go-offline-clients.md)), tenancy single and shared | Tested ([ADR 0115](../adr/0115-java-offline-clients.md)), tenancy single and shared |
| Read APIs | GraphQL, read-only and with the REST access rules | yes | Tested | Tested ([ADR 0088](../adr/0088-go-graphql.md)) | Tested ([ADR 0112](../adr/0112-java-graphql.md)) |
| Read APIs | gRPC and gRPC-Web, read-only and with the REST access rules | yes | Tested | Tested ([ADR 0081](../adr/0081-go-grpc.md)) | Tested ([ADR 0105](../adr/0105-java-grpc.md)) |
| Identity | JWT and Keycloak/OIDC, cached signing keys, roles, owner rows, field rules | yes | Tested | Tested | Tested |
| Identity | Users of the service itself: sign-in, sessions that go on, sign-out, a lock after failures, commands for operators | yes | Tested ([ADR 0018](../adr/0018-fullstack-angular.md)) | Tested ([ADR 0098](../adr/0098-go-full-stack.md)) | Not yet |
| Web | The generated Angular, React or Next.js app: `/api/account`, `/api/account/tenants` and browser tests through its real web server | yes | Tested | Tested with Angular ([ADR 0098](../adr/0098-go-full-stack.md)) | Not yet |
| Identity | Access rules changed while the service runs | yes | Tested ([ADR 0072](../adr/0072-access-rules-at-runtime.md)) | Tested ([ADR 0082](../adr/0082-go-messagepack-and-access-rules.md)) | Tested ([ADR 0106](../adr/0106-java-messagepack-and-access-rules.md)) |
| Tenancy | Save one record in many tenants, with a result for each | yes | Tested ([ADR 0073](../adr/0073-broadcasts.md)) | Tested ([ADR 0095](../adr/0095-go-reads-and-broadcasts-across-tenants.md)) | Tested ([ADR 0103](../adr/0103-java-reads-and-broadcasts-across-tenants.md)) |
| Tenancy | Shared database with row-level security: tenant administration, members, quotas, restore and export of one tenant | yes | Tested | Tested ([ADR 0079](../adr/0079-go-shared-tenancy.md)) | Tested ([ADR 0101](../adr/0101-java-tenants.md)) |
| Tenancy | The service refuses to run as a database role that gets around row-level security | yes | Tested | Tested ([ADR 0079](../adr/0079-go-shared-tenancy.md)) | Tested ([ADR 0101](../adr/0101-java-tenants.md)) |
| Tenancy | A schema for each tenant | yes | Tested ([ADR 0022](../adr/0022-schema-per-tenant.md)) | Tested ([ADR 0093](../adr/0093-go-schema-per-tenant.md)) | Tested ([ADR 0101](../adr/0101-java-tenants.md)) |
| Tenancy | Database for each tenant, and hybrid | yes | Tested; Helm for hybrid is deployed in CI | Tested ([ADR 0094](../adr/0094-go-tenant-databases.md)); Helm for hybrid is deployed in CI | Tested ([ADR 0102](../adr/0102-java-tenant-databases.md)) |
| Tenancy | Read the records of many tenants in one list (shared tables) | yes | Tested ([ADR 0053](../adr/0053-federated-reads.md)) | Tested ([ADR 0095](../adr/0095-go-reads-and-broadcasts-across-tenants.md)) | Tested ([ADR 0103](../adr/0103-java-reads-and-broadcasts-across-tenants.md)) |
| Services | A record may point at a record of another service; each write asks its owner with the token of the caller | yes | Tested ([ADR 0035](../adr/0035-cross-service-references.md)) | Tested ([ADR 0097](../adr/0097-go-several-services.md)) | Tested ([ADR 0117](../adr/0117-java-several-services.md)) |
| Record lifecycle | Audit log, soft delete, drafts, archive, read receipts | yes | Tested | Tested | Tested |
| Events | Transactional outbox, NATS and MQTT, publishing, consumers with an inbox, sagas | yes | Tested | Tested ([ADR 0080](../adr/0080-go-events-between-services.md)) | Tested ([ADR 0104](../adr/0104-java-events-between-services.md)) |
| Events | SSE and WebSocket with resume | yes | Tested | Tested ([ADR 0080](../adr/0080-go-events-between-services.md)) | Tested ([ADR 0104](../adr/0104-java-events-between-services.md)) |
| Background work | Outbox relay, search indexer and consumers with leases | yes | Tested | Tested | Tested; search indexer not yet |
| Background work | Jobs on a schedule, run by one replica, also started by an HTTP call | yes | Tested ([ADR 0071](../adr/0071-scheduled-jobs.md)) | Tested ([ADR 0083](../adr/0083-go-scheduled-jobs.md)) | Tested ([ADR 0107](../adr/0107-java-scheduled-jobs.md)) |
| Documents | MongoDB next to PostgreSQL, embedded entities | yes | Tested ([ADR 0044](../adr/0044-mongodb-document-entities.md)) | Tested ([ADR 0096](../adr/0096-go-mongodb-documents.md)) | Tested ([ADR 0116](../adr/0116-java-documents.md)) |
| Search | Elasticsearch through a queue table | yes | Tested | Tested ([ADR 0087](../adr/0087-go-search.md)) | Tested ([ADR 0111](../adr/0111-java-search.md)) |
| Files | One storage interface over the S3 API: AWS S3 and self-hosted stores | yes | Tested on SeaweedFS | Tested on SeaweedFS ([ADR 0086](../adr/0086-go-file-storage.md)) | Tested on SeaweedFS ([ADR 0110](../adr/0110-java-file-storage.md)) |
| Files | Google Cloud Storage through its S3-compatible API | yes | Not tested on a real bucket | Not tested on a real bucket | Not tested on a real bucket |
| Cache | Redis or Valkey, keys per tenant and service | yes | Tested | Tested ([ADR 0085](../adr/0085-go-cache-and-shared-rate-limits.md)) | Tested ([ADR 0109](../adr/0109-java-cache-and-shared-rate-limits.md)) |
| Performance | Connection pools, limits on page size, statement timeouts | yes | Tested | Tested | Tested |
| Performance | Rate limit for each address or user | yes | Tested | Tested | Tested |
| Performance | Rate limit counted over all replicas when a cache is configured | yes | Tested ([ADR 0065](../adr/0065-shared-rate-limits.md)); client plans in the managed gateway have their own count (ADR 0061) | Tested ([ADR 0085](../adr/0085-go-cache-and-shared-rate-limits.md)) | Tested ([ADR 0109](../adr/0109-java-cache-and-shared-rate-limits.md)) |
| Observability | Prometheus metrics, alert rules, OpenTelemetry traces | yes | Tested | Tested ([ADR 0084](../adr/0084-go-metering-and-tracing.md)) | Tested ([ADR 0108](../adr/0108-java-metering-and-tracing.md)) |
| Observability | Datadog and StatsD push | yes | Tested against a stand-in agent | Unit-tested | Unit-tested |
| Observability | Usage metering per tenant, caller and route | yes | Tested | Tested ([ADR 0084](../adr/0084-go-metering-and-tracing.md)) | Tested ([ADR 0108](../adr/0108-java-metering-and-tracing.md)) |
| Observability | Structured logs: one JSON line per request with route, status, time and request id, never a token or a body | yes | Tested ([ADR 0064](../adr/0064-structured-logs.md)) | Tested | Tested |
| Observability | Environment name (such as staging) on metrics, traces and logs | yes | Tested: `APP_ENVIRONMENT` ([ADR 0064](../adr/0064-structured-logs.md)) | Tested on metrics and logs | Tested on metrics and logs |
| Observability | Live system status for administrators, as an API and an event stream | yes | Tested ([ADR 0066](../adr/0066-system-status.md)) | Tested | Tested |
| Delivery | Container image, health routes, Compose, Helm with autoscaling on CPU, secret stores | yes | Tested | Tested; Compose generated ([ADR 0089](../adr/0089-go-kubernetes.md)) | Tested; Compose generated ([ADR 0113](../adr/0113-java-kubernetes-and-cloud-run.md)) |
| Delivery | SonarQube scan, build and deploy scripts | yes | Generated | Generated | Generated |
| Delivery | AWS Lambda | no | Tested without an AWS account ([ADR 0054](../adr/0054-serverless-aws-lambda.md)) | Tested the same way ([ADR 0099](../adr/0099-go-aws-lambda.md)) | Not yet |
| Delivery | Google Cloud Run, with the same container image | yes | Tested without a Google account ([ADR 0067](../adr/0067-google-cloud-run.md)) | Tested the same way ([ADR 0090](../adr/0090-go-cloud-run.md)) | Tested the same way ([ADR 0113](../adr/0113-java-kubernetes-and-cloud-run.md)) |
| Recovery | Events that a broker lost are published again, from the outbox | yes | Tested | Tested | Tested |
| Recovery | Encrypted backups, restore, drill, runbooks, standby | yes | Tested | Tested; standby generated only | Tested; standby not yet |

Vercel Functions are not a target for services (Diya chose "Add Google Cloud Run only", 2026-12-27): they cannot keep the
outbox relay, event consumers and open sockets running. Service discovery belongs to the gateway, not to a backend language
([ADR 0068](../adr/0068-gateway-service-discovery.md)). A backend of any language is found the same way: by the label and
the annotation its Helm chart puts on the Service, and by accepting the `service:<entity>:read` roles.
