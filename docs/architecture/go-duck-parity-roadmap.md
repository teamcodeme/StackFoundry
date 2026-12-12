# GO-DUCK V3 documented parity and StackFoundry enterprise roadmap

Status: roadmap requirements, not implementation. Reference snapshot: public GO-DUCK V3 documentation reviewed 2026-11-28. Coverage is of public documentation, not private source, deployed functionality or exhaustive CLI-version behavior. Verify exact versions, contradictory docs and licensing before implementing compatibility. Feature claims require tests, not merely scaffolding. Preserve JDL/GDL dialect source positions and strict unsupported diagnostics.

## Parity inventory

Phase numbers in this document use the earlier 0–8 stage list. The current numbering is P0–P6 in [docs/roadmap.md](../roadmap.md), which maps stages 4–5 to P4, 6–7 to P5 and 8 to P6.
Each item is planned unless otherwise noted. Phase numbers below supersede earlier sequencing; no runtime parity is established by Phase 0.

| ID | Capability | Planned phase | Verification |
|---|---|---|---|
| P01 | GDL entities, primitive/custom types, defaults, constraints, enums, relationships incl nested document fields and top-level directives; JDL adapter | 1+ | Versioned fixtures; exact/partial/unsupported matrix |
| P02 | CLI create, incremental import, validation/smart naming, config wizard, preservation markers/reset, dry-run, snapshots and migration generation | 1–3 | Deterministic plans; no-op import; approved destructive changes |
| P03 | REST CRUD, bulk, pagination/sort, dynamic filters including JPA and documented RPC dialect, JSON path queries, eager expansion, count/aggregate, OpenAPI and Swagger/SSO | 2–4 | Versioned API profiles, bounded queries, real DB tests; avoid claiming incompatible page numbering |
| P04 | PostgreSQL and MongoDB, recursive documents and cross-store relations/ID conversion | 2, 6 | Referential policy, type fidelity, explicit cross-store consistency |
| P05 | Tenant registry, opaque tenant IDs, Keycloak membership, isolated DBs, tenant discovery and connection cache | 1–2, 4 | Fail-closed and concurrent isolation tests; no physical name disclosure |
| P06 | Explicit federation annotation, authorized selective fan-out, parallel cross-silo reads, broadcast writes, transactional outbox/saga | 6 | Per-silo authorization, deterministic merge, retries/idempotency, partial failure policy; eventual consistency not distributed ACID |
| P07 | Elasticsearch search and mutation indexing, combined full-text/filter queries and count parity | 6 | Tenant-qualified index queries and eventual sync recovery |
| P08 | GraphQL schema/resolvers/relations and gRPC/Protobuf contracts and compilation, auth across transports | 6 | Contract breaking-change gates, query complexity, stable protobuf tags, transport parity |
| P09 | OIDC/Keycloak, app/service/admin credential separation, super-admin boundary, endpoint/method/role/user allow-deny policy and simulation | 2, 4 | Auth issuer/audience/JWKS, deny by default, admin tests, policy cache invalidation |
| P10 | Audit history with actor, record changes, request metadata; hierarchical metering | 4 | Redaction, tamper evidence where configured, tenant-scoped retrieval |
| P11 | Redis/Valkey caching, tenant and service key namespace, rate limiting | 4, 6 | No cache leakage; bounded memory, invalidation and noisy-neighbor tests |
| P12 | MQTT and NATS, CQRS, WebSocket REST envelopes/signatures, SSE and realtime subscriptions | 6 | Auth for subscription and delivery, replay prevention, event versioning |
| P13 | Standalone gateway, label-based Kubernetes discovery, environment/namespace selection, reverse proxy, authenticated operations dashboard/docs | 7 | Discovery/routing tests, SSRF prevention, least-privilege RBAC, downstream authorization |
| P14 | WSO2 API Manager automated API registration and OAuth2 client credentials | 7 | Idempotent provisioning and version compatibility |
| P15 | Docker/Compose, K8s namespaces, internal DNS, NodePorts where appropriate, config/secrets, HPA, service health | 2, 7 | Build/deploy smoke, NetworkPolicy and resource constraints |
| P16 | OpenTelemetry, metrics, Prometheus, SSE telemetry dashboards, resilience/circuit breakers | 4, 7 | Trace propagation, safe labels, alerting and failure injection |
| P17 | Storage adapters S3/R2, GCS, MinIO, SSH/SFTP, GitHub bootstrap | 7 | Tenant prefixes, authorization, secret references, least privilege, adapter-specific tests |
| P18 | Serverless deployment and visual schema planner | 7–8 | Supported provider builds, planner fixture equivalence |
| P19 | GDL behavioral annotations: Federated, Searchable, Audited, field-level Version, Delete, ArchiveStatus, TrackViews, Document/isDocument, SoftDelete, Draftable, ActiveStatus/IsActive, open action directives; corresponding global directives | 1, 2–6 | Parse known semantics; reject unsupported runtime target; deletion needs explicit approved plan; public endpoints opt-in and bounded |
| P20 | Multiple configuration profiles, typed runtime overrides, service identity and API prefix | 2–7 | Invalid config fails startup; no secrets in repository or logs |

GO-DUCK public docs include inconsistent statements about federation default in older REST docs versus newer multi-tenancy/federation docs. StackFoundry uses explicit opt-in, single tenant by default; verify real compatibility by pinned version, do not reproduce unsafe defaults.

## Advanced recommendations (not identified as first-class features in reviewed public docs; not proof of absence)
| ID | Capability | Priority | Phase |
|---|---|---|---|
| D01 | Dual JDL/GDL compiler, capability reports, loss-aware conversion, shared IR | P0 | 1, 8 |
| D02 | Multi-frontend Angular/React/Next and optional CRUDForge adapter; typed API SDK | P0 | 5 |
| D03 | Three-way merge, generated/custom ownership, schema rename identity, reviewed migration plans and compatibility gates | P0 | 3 |
| D04 | Shared-table RLS, schema-per-tenant, database-per-tenant and later mixed placement; tenant onboarding, suspension, backup/export/restore and migration orchestration | P0 | 1–2, 4, 6 |
| D05 | Row/field/action policies, ABAC/ReBAC, UI permission manifest and policy tests; backend authoritative | P0 | 4 |
| D06 | Declarative workflow/state machines, dynamic multi-level approvals, delegation, SLA/escalation, maker-checker, compensation | P1 | 5–6 |
| D07 | Tenant plans/entitlements, quotas, feature flags, per-tenant config, usage-to-billing integration | P1 | 5–6 |
| D08 | Generated API contract tests, tenant escape adversarial fixtures, migration simulation, property-based schema tests, SBOM and provenance | P0 | 1–4 |
| D09 | AsyncAPI, event versioning, idempotency/inbox, replay and DLQ operations console | P1 | 6 |
| D10 | Tenant-level restore/recovery, data retention, residency policy, anonymization, deletion approvals | P1 | 4, 7 |
| D11 | Declarative report/dashboard definitions, safe aggregates, export jobs, tenant-scoped read models | P1 | 5–6 |
| D12 | Offline-first clients and synchronization/conflict policies | P2 | 8 |
| D13 | Plugin SDK with versioned capabilities, reviewed local installation, isolated execution and signed/verified template packs | P1 | 5–8 |
| D14 | Studio beyond schema visualization: schema/API/policy/workflow/migration preview and CI feedback | P2 | 8 |
| D15 | Modular monolith to microservice extraction plan with explicit bounded contexts, event contracts, data migration | P2 | 8 |
| D16 | Localization, tenant branding, accessibility, generated UI test matrix | P1 | 5 |

## Dependency-ordered roadmap
0 Foundation: private workspace, CLI help/version, layout and provider contracts, docs, CI and legacy preservation. Owner review, license audit and branch protection pending.
1 Compiler: versioned dialect parsers, canonical IR, tenancy classification/policies and data ownership modeled before generating APIs, static validation/capability matrix. Unsupported constructs rejected.
2 Secure backend: NestJS/PostgreSQL REST, shared-table RLS and tenant identity context, single-tenant option, auth/authorization, transaction boundaries, OpenAPI, Compose, migrations and adversarial tenant tests. Do not ship tenant-enabled alpha without isolation gates.
3 Evolution: ownership/hash/three-way merge, safe migrations, plan/apply, reproducibility and contract compatibility. Beta only after data-preservation gates.
4 Enterprise tenancy/security: isolated DB and schema placement, provisioning, quotas, audit, Redis, policy simulation, ABAC/field access, migration and tenant restore tests.
5 Frontends and business packs: Angular/CRUDForge (pinned verified provider), React, Next; workflow, entitlement and reporting modules incrementally. Each target has build/E2E and parity tests. One frontend per project.
6 Distributed capabilities: MongoDB/hybrid, federation/outbox/saga, search, GraphQL, gRPC, NATS/MQTT, WebSockets/SSE, AsyncAPI, retries/DLQ. No implicit cross-tenant access.
7 Gateway and operations: standalone gateway, WSO2, K8s/Helm, storage, serverless, observability, backup/residency, deployment tests.
8 Ecosystem: Studio, plugin marketplace model, conversion/reverse engineering, offline clients, service extraction, benchmarks.
Feature packs are independently opt-in. 1.0 means tested supported profiles, not every future feature completed. No npm publication without owner approval.

## Sources
- https://goduck.theheavenscode.com/
- https://goduck.theheavenscode.com/cli.html
- https://goduck.theheavenscode.com/configuration.html
- https://goduck.theheavenscode.com/rest.html
- https://goduck.theheavenscode.com/graphql.html
- https://goduck.theheavenscode.com/grpc.html
- https://goduck.theheavenscode.com/gdl-annotations.html
- https://goduck.theheavenscode.com/gdl-advanced.html
- https://goduck.theheavenscode.com/multitenancy.html
- https://goduck.theheavenscode.com/federation.html
- https://goduck.theheavenscode.com/hybrid-store.html
- https://goduck.theheavenscode.com/security.html
- https://goduck.theheavenscode.com/keycloak.html
- https://goduck.theheavenscode.com/audit.html
- https://goduck.theheavenscode.com/redis.html
- https://goduck.theheavenscode.com/gateway.html
- https://goduck.theheavenscode.com/realtime.html
- https://goduck.theheavenscode.com/observability.html
- https://goduck.theheavenscode.com/serverless.html
- https://goduck.theheavenscode.com/wizard.html

## Polyglot amendment
ADR 0007 adds backend provider tracks without reducing parity or security gates. See [backend targets](backend-targets.md). Capability status is per pinned provider/framework/version, not inherited from the NestJS target or GO-DUCK documentation.
