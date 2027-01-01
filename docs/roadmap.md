# StackFoundry roadmap (P0–P6)

**One blueprint. Every stack.**

StackFoundry is a universal, model-driven application engineering and orchestration platform designed to transform
JDL and GDL domain specifications into scalable, secure and maintainable applications across multiple programming
languages, frameworks and infrastructure environments. By unifying native generators and external tools such as
GO-DUCK, JHipster and CRUDForge, StackFoundry aims to simplify full-stack application development, multi-tenancy,
security, infrastructure provisioning and continuous software evolution.

Every application StackFoundry generates is secure by default at a high level and ships with a disaster recovery
plan (ADR 0013). That requirement runs through every phase below.

Each phase below delivers one part of that vision: P1 the shared blueprint (one compiler for JDL and GDL), P2–P4
the first complete stack with its security and multi-tenancy, P5 every other stack and the infrastructure around
it, P3 and P6 the continuous evolution and the tooling around the blueprint.

Status: accepted planning baseline, 2026-12-12. This is the single phase numbering for StackFoundry. It folds the
earlier nine-stage dependency order (0–8, still used in the [GO-DUCK parity backlog](architecture/go-duck-parity-roadmap.md))
into seven phases; the mapping is in the last section. Phases describe the order of work, not dates. Nothing here
authorises a merge to `main`, a release or an npm publication: those always need the owner's approval
([ADR 0002](adr/0002-release-governance.md)).

All baseline phases target the **v1.0** release family (branches `v1.0/<kind>/<topic>`, PRs into `development`).
1.0 means "the supported profiles are tested end to end", not "every backlog item is done".

## Summary

| Phase | Theme | Main outcome | Status |
|---|---|---|---|
| P0 | Foundation | Private monorepo, CLI shell, selection contracts, CI, legacy preserved | Done (merged to `development`; release PR to `main` awaiting owner review) |
| P1 | Compiler | JDL + GDL → one validated canonical IR, with specs and a compatibility matrix | Done (merged to `development`) |
| P2 | NestJS backend | Secure reference backend generated from the IR | Done (merged to `development`) |
| P3 | Smart regeneration | Plan/apply, generated vs custom ownership, 3-way merge, reviewed migrations | Done (ADR 0017) |
| P4 | Full stack, security and tenancy | Angular/CRUDForge, React, Next.js; enterprise auth, policies and tenant isolation | In progress (ADR 0018–0024) |
| P5 | Microservices and infrastructure | Polyglot backends via adapters, distributed features, gateway, K8s/Helm | Planned |
| P6 | Studio and plugins (1.0) | Studio, plugin SDK and hub, conversion tooling; 1.0 release gates | Planned |

## Security and disaster recovery in every phase

Not a phase of its own: each phase ships the security and DR pieces for what it generates, and cannot exit without
them ([requirements](architecture/security-and-disaster-recovery.md)).

| Phase | Security | Disaster recovery |
|---|---|---|
| P1 | `security` and `disasterRecovery` config with high/always-on defaults; `security.*`/`dr.*` capabilities required for every project | Tier RPO/RTO model; contradictions rejected |
| P2 | Full baseline in the NestJS backend: auth checks, deny-by-default policies, validation, TLS/headers, rate limits, encryption at rest, secret providers, audit log, hardened containers, generated security tests | PostgreSQL encrypted backups with PITR, offsite and immutable copies, restore scripts, automated restore drill, runbooks, backup metrics and alerts |
| P3 | Regeneration never weakens security settings silently; security diff in every plan | Pre-migration backup and tested rollback for every migration plan |
| P4 | Policies/ABAC, admin boundary, tenant-escape suites, frontend CSP and token handling | Per-tenant backup and restore, tenant export, restore drills per placement mode |
| P5 | Hardening layer around GO-DUCK/JHipster output, secret stores (Vault, cloud managers), K8s NetworkPolicies and Pod Security | MongoDB/other store backups, warm/hot standby, multi-region and cluster-loss recovery, Velero-style K8s backups |
| P6 | Security review of generator and output; SBOM and provenance for releases | DR drill evidence as a 1.0 release gate; Studio shows RPO/RTO and drill status |

## Folder layout (ADR 0014)

StackFoundry's own repository and every generated project follow CRUDForge CLI's organisation
([repository layout](architecture/repository-layout.md), [generated application layout](architecture/generated-source-layout.md)).
Done on `development`: packages grouped by role, source grouped by responsibility, tested project and entity layout
planners. Each later phase renders into that layout:

| Phase | Layout work |
|---|---|
| P2 | NestJS renderer writes `apps/api`, `packages/contracts`, `security/`, `disaster-recovery/`, `tests/generated/` and `.stackfoundry/manifest.json` as planned; templates in `packages/core/templates/src/nest/<unit>/` |
| P3 | Enforce the ownership classes: 3-way merge for `shared` files and merge zones, never touch `custom` files or `tests/custom/`, layout-version moves need a reviewed plan |
| P4 | Frontend renderers fill the `apps/web` shells; CRUDForge owns `apps/web` when selected |
| P5 | Native Go/Java/Python layouts become planned paths; `services/<service>/` for microservices with per-service backup and restore |
| P6 | Studio shows the layout and ownership; plugin SDK template packs follow `templates/<stack>/<unit>/` |

## P0 — Foundation

**Scope.** npm workspaces with strict ESM TypeScript; every package private and `UNLICENSED` until the licence audit
clears; CLI help/version; dialect detection; validated backend/frontend/provider/auth selection contracts; generated
source layout planner; CI on Node 22 and 24 with dependency audit and package smoke test; the original NHipster tree
preserved byte-for-byte under `legacy/nhipster`; ADRs 0001–0009.

**Exit criteria.**
- `npm run check` green in CI on Node 22 and 24. ✔
- Foundation guard: all manifests private/unlicensed, legacy tree hash unchanged. ✔
- Phase 0 audit findings dispositioned ([phase-0-audit.md](architecture/phase-0-audit.md)). ✔
- Owner approval of the `development` → `main` release PR. *Pending (owner).*
- Branch protection on `main` and `development`. *Pending (owner action, finding A07).*

## P1 — Compiler

**Scope.**
- Written specifications of the supported JDL and GDL subsets, a canonical IR v1 reference, a diagnostic catalogue and
  a JDL/GDL/go-duck compatibility matrix ([docs/language](language/README.md)).
- Chevrotain lexer and grammars for both dialects (no regex translation), one dialect-neutral syntax tree, lowering
  to an IR defined in Zod (types inferred from the schema, JSON Schema exported).
- Semantic validation: names, duplicates, types, constraints, defaults, relationships, annotations, options,
  directives, tenancy classification, limits. Anything not modelled is an error or an explicit warning, never dropped.
- Multi-file schemas (mixing dialects), deterministic order, source spans on every node.
- Then: versioned project config schema (strict unknown keys) feeding the existing selection contracts; capability
  registry per provider/version; `stackfoundry validate` and `stackfoundry inspect` with human and JSON output and exit
  codes; loss-aware `convert` between dialects for the equivalent subset.

**Exit criteria.**
- Supported subsets documented; every row of the compatibility matrix backed by at least one test.
- Equivalent JDL and GDL fixtures compile to byte-identical canonical IR, checked against a golden file.
- Invalid input yields stable `NK` codes with file/line/column and a non-zero CLI exit; the compiler never throws on
  user input (seeded fuzz tests).
- Every unsupported construct (e.g. JDL `application {}`) is reported, none silently ignored.
- `validate`/`inspect` shipped in the CLI with the package smoke test still passing offline.
- Phase 0 checks still green.
- Config enforces high security and an always-on DR plan by default; weakening needs explicit acceptance.

## P2 — NestJS reference backend

**Scope.** First real generator, consuming only the IR: NestJS (Fastify) + TypeORM + PostgreSQL; REST CRUD with
pagination, sorting and go-duck/JHipster-style filters; validation from IR constraints; OpenAPI; migrations;
Docker Compose; native JWT and Keycloak/OIDC authentication (ADR 0008); single-tenant and shared-database/RLS tenancy
with fail-closed tenant context; generated `apps/api` layout (ADR 0003) inside the `stackfoundry-project-v1` project
layout (ADR 0014), rendering exactly what `planProjectLayout` and `planEntityLayout` plan. API-only mode.

**Status.** First PR, merged ([ADR 0015](adr/0015-phase-2-nest-generator.md), [NestJS generator](architecture/nest-generator.md)):
`stackfoundry generate` for API-only, single-tenant projects with JWT/Keycloak/OIDC verification, the full security
baseline and DR plan, golden tests and the `generated-app` CI job. Second PR ([ADR 0016](adr/0016-shared-tenancy-pitr-keycloak.md)):
shared-database tenancy with row-level security and adversarial cross-tenant tests, a platform tenants API,
single-tenant restore, point-in-time recovery tested in CI on a throwaway PostgreSQL 17 cluster, and Keycloak
integration tests against a real Keycloak 26. With it every P2 exit criterion is covered in CI.

**Exit criteria.**
- Generated project for the fixture schemas builds, lints and passes generated unit, API contract and database tests
  against real PostgreSQL in CI.
- Adversarial tenant-isolation tests pass (no cross-tenant read/write via REST, filters or relations); no
  tenant-enabled preview ships before this gate.
- Golden-file tests for generated output; deterministic regeneration of an unchanged schema is a no-op.
- Generated dependency manifests derived from what templates import (no hard-coded duplicates).
- Security baseline of ADR 0013 generated and covered by generated security tests; no secrets in output.
- Backup, point-in-time restore and the restore drill run green in CI against PostgreSQL, measuring RPO/RTO
  against the configured tier; runbooks generated.

## P3 — Smart regeneration

**Scope.** `.stackfoundry/` snapshots of IR and file hashes; plan/apply with dry run; `generated/` vs `custom/` ownership
split; 3-way merge for shared files instead of go-duck's whole-file skip; rename identity so renames are not
drop+add; migration planning from IR diffs, with destructive changes (drop column/table, type narrowing,
`@Delete`) requiring explicit approval; contract compatibility checks between versions.

**Status.** Done ([ADR 0017](adr/0017-smart-regeneration.md), [smart regeneration](architecture/regeneration.md)):
`plan`/`apply` with saved, fingerprinted plans; snapshots of IR, schema, API contract, security posture and
migration history; 3-way merge of shared files against content-addressed baselines; removal of untouched files;
immutable migrations planned from schema diffs with safe / may-fail / destructive steps and declared renames;
approvals for destructive and breaking changes; security diff that refuses weakening without
`acceptReducedSecurity`; generated `safe-migrate` (verified backup, revert on failure), rollback script, runbook and
rollback tests; `@Delete` as a reviewed removal plan. CI regenerates both fixtures with a schema change on
PostgreSQL 17 and reruns every generated suite.

**Exit criteria.**
- Property tests: regenerate(old → new) preserves every custom edit outside generated regions, or reports a conflict.
- Every destructive migration is listed in the plan and blocked until approved; data-preservation tests on PostgreSQL.
- One shared create/update pipeline (no copy-pasted code paths).
- Every migration plan takes a verified backup first and has a tested rollback; regeneration cannot lower security
  settings without the explicit config acceptance.
- Beta label allowed only after these gates.

## P4 — Full stack, security and tenancy

**Scope.**
- Frontends: Angular (native or the pinned, verified CRUDForge provider, ADR 0005), React + Vite, Next.js; typed API
  SDK from shared contracts; full-stack mode.
- Security: endpoint/row/field policies, deny by default, RBAC/ABAC, policy simulation (go-duck DuckGuard parity),
  audit history, admin boundary, `open` public actions from the IR.
- Tenancy: schema-per-tenant and database-per-tenant placement, tenant registry with opaque IDs, provisioning,
  quotas, restore; Redis/Valkey caching with tenant namespaces.
- go-duck entity features: soft delete, drafts, archive/active status, read receipts, optimistic locking.

**Status.** In progress. Part 1 ([ADR 0018](adr/0018-fullstack-angular.md), [full-stack mode](architecture/fullstack.md)):
full-stack mode with the native Angular app in the CRUDForge feature structure, built-in sign-in for `jwt`
(scrypt, lockout, rotating HttpOnly refresh cookie with reuse detection), OIDC/Keycloak with PKCE in the browser,
account and tenant endpoints, tenant switcher, nginx with a strict nonce-based CSP, and Playwright E2E tests run in
CI against the real container. Part 2 ([ADR 0019](adr/0019-react-and-typed-sdk.md)): the typed API SDK in the
contracts package for every project, and the native React + Vite app on it, with the same security model and E2E
suite (CI fixture `react-store`). The CRUDForge provider waits on UUID support in CRUDForge (issue #51, P5).
Part 3 ([ADR 0020](adr/0020-nextjs.md)): the native Next.js app on the same screens, served by its standalone server
with a per-request CSP nonce from its proxy (CI fixture `next-store`). All three frontends pass the same E2E suite.
Part 4 ([ADR 0021](adr/0021-access-policies.md)): access policies from `security.policies` (roles per action,
owner rows, field visibility), the admin boundary, policy simulation, audit history API and a generated adversarial
policy suite. Part 5 ([ADR 0022](adr/0022-schema-per-tenant.md)): schema-per-tenant placement with provisioning
through a database function, migrations run in every tenant schema, and single-tenant schema restore (CI fixture
`schema-store`). Part 6 ([ADR 0023](adr/0023-database-per-tenant.md)): database-per-tenant placement with a tenant
migrator and provisioner, a version gate per tenant, backups holding every tenant database, and single-tenant
database restore (CI fixture `db-store`). Part 7 ([ADR 0024](adr/0024-tenant-quotas-and-export.md)): per-tenant record
quotas and an encrypted single-tenant export in every multi-tenant mode. Part 8 ([ADR 0025](adr/0025-entity-features.md)):
the go-duck entity features (audit stamps and history, soft delete and restore, drafts and publishing, read receipts,
archived/active flags) with generated tests in three placement modes. Part 9 ([ADR 0026](adr/0026-response-cache.md)):
a Redis/Valkey response cache with tenant namespaces, per-tenant version invalidation and encrypted entries.

**Exit criteria.**
- Each frontend target builds and passes E2E tests against the generated backend; one frontend per project.
- Policy and tenant-escape adversarial suites pass for every placement mode; secrets never in config maps or logs.
- Every go-duck entity annotation in the compatibility matrix has a generated, tested behaviour on the NestJS target.
- Single-tenant restore works for every placement mode without affecting other tenants (drill in CI).

## P5 — Microservices and infrastructure

**Scope.** Backend adapters: native Go, then Java/Spring Boot, then Python/FastAPI, matching NestJS
([ADR 0060](adr/0060-v1-backend-languages.md)); go-duck and JHipster stay references and optional external providers;
MongoDB and hybrid stores, nested documents; Elasticsearch search;
GraphQL and gRPC/Protobuf; NATS/MQTT, outbox/saga, SSE/WebSockets, AsyncAPI; explicit federation; service
assignment (JDL `microservice`, `application` and `deployment` blocks); gateway with discovery, WSO2; Docker,
Kubernetes/Helm, storage adapters, observability, serverless.

**Progress.** Part 1 ([ADR 0027](adr/0027-service-assignment.md)): JDL application and deployment blocks and
`microservice` options compile into the IR with service ownership rules. Part 2 ([ADR 0028](adr/0028-gateway-topology.md)): an nginx
gateway and one complete NestJS project per service, planned and applied together (fixture `micro-store`). Part 3
([ADR 0029](adr/0029-kubernetes-helm.md)): a hardened Helm chart (Pod Security restricted, default-deny NetworkPolicies,
secret stores through External Secrets) deployed to kind in CI with smoke tests (fixtures `micro-store`, `kube-store`).
Part 4 ([ADR 0030](adr/0030-standby-cluster-loss.md)): warm/hot standby through a replication slot with status and
promote scripts and a generated failover test, a cluster-loss drill on kind in CI, an optional Velero schedule and
zone spreading. Part 5 ([ADR 0031](adr/0031-messaging-outbox.md)): a transactional outbox recorded by triggers, a relay to
NATS JetStream, live events over SSE and an AsyncAPI contract, with a replay script for broker loss. Part 6 ([ADR 0032](adr/0032-observability-metrics.md)): Prometheus metrics on
their own port and alert rules for the API and its recovery signals. Part 7: the same outbox over MQTT 5
(Mosquitto). Part 8 ([ADR 0033](adr/0033-tracing-opentelemetry.md)): OpenTelemetry traces that
follow a change from the request through the outbox to the broker. Part 9 ([ADR 0034](adr/0034-search-elasticsearch.md)): full-text
search for `@Searchable` entities through a queue table, with results filtered by the normal read path. Part 10
([ADR 0035](adr/0035-cross-service-references.md)): one-way references between microservices, stored as ids and checked
through the other service's API with the caller's token. Part 11 ([ADR 0036](adr/0036-graphql-read-api.md)): a
read-only GraphQL API over the entity services, with the REST API's access rules and bounded documents. Part 12
([ADR 0037](adr/0037-grpc-read-api.md)): a read-only gRPC listener with the same rules, TLS in production and field
numbers derived from field names. Part 13 ([ADR 0038](adr/0038-live-events-resume.md)): live event streams resume
after a reconnect from `Last-Event-ID`, replaying missed events from the outbox, or ask the client to resync. Part 14
([ADR 0039](adr/0039-event-consumers-inbox.md)): idempotent event consumers through durable JetStream consumers and an
inbox table, with retries and parking of events a handler keeps failing on. Part 15
([ADR 0040](adr/0040-mqtt-event-consumers.md)): the same consumers on MQTT, through persistent QoS 1 sessions held by
one instance per handler. Part 16 ([ADR 0041](adr/0041-live-events-websocket.md)): live events over WebSocket with
single-use tickets, sharing the access rules and resume of the event stream. Part 17 ([ADR 0042](adr/0042-sagas.md)): orchestrated sagas
with durable state, leases, retries and reverse compensation. Part 18
([ADR 0043](adr/0043-partial-failure-gateway.md)): the gateway answers 503 for a service that is down, a generated
partial-failure test proves the others keep working, and [consistency.md](architecture/consistency.md) maps every
feature's failure behaviour to its test. Part 19 ([ADR 0044](adr/0044-mongodb-document-entities.md)): `@Document` entities in
MongoDB next to PostgreSQL, with strict collection validators, the relational API conventions, and their own
encrypted backup, restore and drill. The managed gateway ([ADR 0059](adr/0059-managed-gateway.md)): APIs, copies, clients
and blocks made at runtime in the composer, with their own store, audit log and restore drill, and client
plans, versions, a usage report and declared requests ([ADR 0061](adr/0061-gateway-plans-versions-usage.md)), and an
admin screen at `/gateway/` ([ADR 0062](adr/0062-gateway-admin-screen.md)). The native Go backend, part 1
([ADR 0078](adr/0078-native-go-backend.md)): REST, one tenant, through the same conformance suites as NestJS (fixture `go-store`).
Part 2 ([ADR 0079](adr/0079-go-shared-tenancy.md)): tenants in a shared database (fixture `go-tenant-store`).
Part 3 ([ADR 0080](adr/0080-go-events-between-services.md)): events between services over NATS and MQTT, live events and sagas.
Part 4 ([ADR 0081](adr/0081-go-grpc.md)): the read-only gRPC API and gRPC-Web.
Part 5 ([ADR 0082](adr/0082-go-messagepack-and-access-rules.md)): MessagePack next to JSON, and access rules at runtime.
Part 6 ([ADR 0083](adr/0083-go-scheduled-jobs.md)): scheduled jobs.
Part 7 ([ADR 0084](adr/0084-go-metering-and-tracing.md)): usage metering and OpenTelemetry traces.
Part 8 ([ADR 0085](adr/0085-go-cache-and-shared-rate-limits.md)): the response cache, and rate limits shared by all replicas.
Part 9 ([ADR 0086](adr/0086-go-file-storage.md)): files of records in an S3-compatible bucket.
Part 10 ([ADR 0087](adr/0087-go-search.md)): records found by their text, with Elasticsearch.
Part 11 ([ADR 0088](adr/0088-go-graphql.md)): the read-only GraphQL API.
Part 12 ([ADR 0089](adr/0089-go-kubernetes.md)): Kubernetes with the Helm chart of ADR 0029 (fixture `go-kube-store`).
Part 13 ([ADR 0090](adr/0090-go-cloud-run.md)): Google Cloud Run (fixture `go-run-store`).
Part 14 ([ADR 0091](adr/0091-go-questions-in-plain-language.md)): questions in plain language.
Part 15 ([ADR 0092](adr/0092-go-offline-clients.md)): offline clients, with the client of the SDK for every language.
Part 16 ([ADR 0093](adr/0093-go-schema-per-tenant.md)): a schema for each tenant (fixture `go-schema-store`).
Part 17 ([ADR 0094](adr/0094-go-tenant-databases.md)): a database for each tenant, and shared tables with databases for some, with moves
(fixtures `go-db-store` and `go-hybrid-store`).
Part 18 ([ADR 0095](adr/0095-go-reads-and-broadcasts-across-tenants.md)): lists over many tenants, and one record saved in many tenants.
Part 19 ([ADR 0096](adr/0096-go-mongodb-documents.md)): documents in MongoDB (fixture `go-doc-store`).
Part 20 ([ADR 0097](adr/0097-go-several-services.md)): several services behind the gateway (fixture `go-micro-store`).
Part 21 ([ADR 0098](adr/0098-go-full-stack.md)): full-stack projects with a Go service (fixture `go-fullstack-store`).
Part 22 ([ADR 0099](adr/0099-go-aws-lambda.md)): AWS Lambda (fixture `go-lambda-store`). With it, Go offers everything that NestJS offers.
The native Java backend, part 1 ([ADR 0100](adr/0100-native-java-backend.md)): REST, one tenant, through the same conformance suites (fixture `java-store`).
Part 2 ([ADR 0101](adr/0101-java-tenants.md)): tenants in shared tables or in a schema for each (fixtures `java-tenant-store`, `java-schema-store`).
Part 3 ([ADR 0102](adr/0102-java-tenant-databases.md)): a database for each tenant, or for some of them (fixtures `java-db-store`, `java-hybrid-store`).
Part 4 ([ADR 0103](adr/0103-java-reads-and-broadcasts-across-tenants.md)): lists over many tenants, and one record saved in many tenants.
Part 5 ([ADR 0104](adr/0104-java-events-between-services.md)): events between services over NATS or MQTT, live updates and sagas.
Part 6 ([ADR 0105](adr/0105-java-grpc.md)): the read-only gRPC API and gRPC-Web.
Part 7 ([ADR 0106](adr/0106-java-messagepack-and-access-rules.md)): MessagePack and access rules.
Part 8 ([ADR 0107](adr/0107-java-scheduled-jobs.md)): scheduled jobs.
Part 9 ([ADR 0108](adr/0108-java-metering-and-tracing.md)): usage metering and tracing.
Part 10 ([ADR 0109](adr/0109-java-cache-and-shared-rate-limits.md)): cache and shared rate limits.
Part 11 ([ADR 0110](adr/0110-java-file-storage.md)): file storage.
Part 12 ([ADR 0111](adr/0111-java-search.md)): search.
Part 13 ([ADR 0112](adr/0112-java-graphql.md)): GraphQL.
Part 14 ([ADR 0113](adr/0113-java-kubernetes-and-cloud-run.md)): Kubernetes and Google Cloud Run.
Part 15 ([ADR 0114](adr/0114-java-questions-in-plain-language.md)): questions in plain language.
Part 16 ([ADR 0115](adr/0115-java-offline-clients.md)): offline clients.
Part 17 ([ADR 0116](adr/0116-java-documents.md)): documents in MongoDB (fixture `java-doc-store`).
Part 18 ([ADR 0117](adr/0117-java-several-services.md)): several services behind the gateway (fixture `java-micro-store`).

**Exit criteria.**
- Each backend profile passes the same black-box suite, generated from the IR, for every required feature in
  [backend-conformance.md](architecture/backend-conformance.md) ([ADR 0063](adr/0063-backend-conformance.md)).
- External providers run pinned versions with recorded provenance; their output is verified, not trusted.
- Microservice sample (gateway + 2 services) deploys to a kind/K8s cluster in CI with smoke tests and NetworkPolicies.
- Federation and cross-store features have explicit consistency and partial-failure tests.
- External provider output passes the same security baseline and DR drills as native output; standby and
  cluster-loss recovery meet the critical tier targets in a test cluster.

## P6 — Studio, plugins and 1.0

**Scope.** Studio (schema/ER editor over the same compiler, config builder, plan and migration preview); plugin SDK
with versioned capabilities, signed template packs and a Hub; JDL ↔ GDL conversion and reverse engineering;
workflow, entitlement and reporting packs; offline clients; benchmarks. Then the 1.0 release.

**Exit criteria (1.0 release gates).**
- Supported profiles listed and each covered by CI end to end.
- Licence and provenance audit complete; packages switched from `UNLICENSED` to the approved licence (Apache-2.0 proposed).
- npm scope ownership confirmed, trusted publishing configured, SBOM and provenance attached.
- Security review of generated code and of the generator; docs site published.
- DR drill evidence (achieved RPO/RTO per tier) recorded for every supported profile.
- Owner approval of the release PR to `main` and of the publication.

## Mapping from the earlier 0–8 stages

| Earlier stage | Now |
|---|---|
| 0 Foundation | P0 |
| 1 Compiler | P1 |
| 2 Secure backend | P2 |
| 3 Evolution | P3 |
| 4 Enterprise tenancy/security, 5 Frontends and business packs | P4 (business packs move to P6) |
| 6 Distributed capabilities, 7 Gateway and operations | P5 |
| 8 Ecosystem | P6 |
