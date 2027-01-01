# StackFoundry

**One blueprint. Every stack.**

*StackFoundry = Stack + Foundry: every stack is cast from one blueprint.*

StackFoundry is a universal, model-driven application engineering and orchestration platform designed to transform JDL and GDL domain specifications into scalable, secure and maintainable applications across multiple programming languages, frameworks and infrastructure environments.

By unifying native generators and external tools such as GO-DUCK, JHipster and CRUDForge, StackFoundry aims to simplify full-stack application development, multi-tenancy, security, infrastructure provisioning and continuous software evolution.

Every application StackFoundry generates is **secure by default at a high level** and comes with a **disaster recovery plan**: backups, restore, RPO/RTO targets, restore drills and runbooks.

> **Development preview — Phase 2 in progress.** The CLI validates, inspects and converts JDL and GDL schemas, and `stackfoundry generate` writes a secure, API-only NestJS + PostgreSQL backend, single-tenant or multi-tenant on one database with row-level security, with its disaster recovery plan ([NestJS generator](docs/architecture/nest-generator.md)). Other tenancy modes, frontends and external generators are not generated yet. No public npm release is available.

## Contents

- [Product vision](#product-vision)
- [Technology targets](#technology-targets)
- [Enterprise capabilities](#enterprise-capabilities)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [CLI](#cli)
- [Repository structure](#repository-structure)
- [Roadmap](#roadmap)
- [Development and security](#development-and-security)
- [License and provenance](#license-and-provenance)

## Product vision

Define the business domain once, choose a compatible technology stack, and generate or evolve an application without coupling the domain specification to a single programming language. StackFoundry's TypeScript-based orchestration is independent of the generated backend runtime.

Design principles:

- **One canonical domain model:** separate JDL/GDL parsers, a versioned intermediate representation (IR), source diagnostics and explicit capability validation.
- **Independent technology choices:** backend language, framework, generation provider, frontend, authentication and tenant isolation.
- **Plug-and-play providers:** integrate GO-DUCK, JHipster and CRUDForge through verified, version-pinned adapters rather than duplicating their implementations.
- **Safe evolution:** deterministic generation plans, generated/custom file ownership, reviewed migrations and no silent semantic loss.
- **Secure by default, at a high level:** every generated application gets authenticated tenant membership, deny-by-default authorization, encrypted data, managed secrets, audit logging, rate limiting and generated security tests. Weakening any of it is an explicit, reviewed config decision.
- **Disaster recovery built in:** every generated application ships with encrypted offsite and immutable backups, restore tooling (down to a single tenant), RPO/RTO targets, scheduled restore drills and runbooks. See [security and disaster recovery](docs/architecture/security-and-disaster-recovery.md).
- **Native conventions:** preserve framework-specific source structures and use shared API contracts to connect the frontend and backend.

## Technology targets

### Backend

The following six design profiles are recognized by the Phase 0 selection contract. NestJS is built, and native Go has its first twenty-two parts ([ADR 0078](docs/adr/0078-native-go-backend.md): REST; [ADR 0079](docs/adr/0079-go-shared-tenancy.md): tenants in a shared database; [ADR 0080](docs/adr/0080-go-events-between-services.md): events between services; [ADR 0081](docs/adr/0081-go-grpc.md): gRPC; [ADR 0082](docs/adr/0082-go-messagepack-and-access-rules.md): MessagePack and access rules; [ADR 0083](docs/adr/0083-go-scheduled-jobs.md): scheduled jobs; [ADR 0084](docs/adr/0084-go-metering-and-tracing.md): usage metering and tracing; [ADR 0085](docs/adr/0085-go-cache-and-shared-rate-limits.md): cache and shared rate limits; [ADR 0086](docs/adr/0086-go-file-storage.md): file storage; [ADR 0087](docs/adr/0087-go-search.md): search; [ADR 0088](docs/adr/0088-go-graphql.md): GraphQL; [ADR 0089](docs/adr/0089-go-kubernetes.md): Kubernetes; [ADR 0090](docs/adr/0090-go-cloud-run.md): Google Cloud Run; [ADR 0091](docs/adr/0091-go-questions-in-plain-language.md): questions in plain language; [ADR 0092](docs/adr/0092-go-offline-clients.md): offline clients; [ADR 0093](docs/adr/0093-go-schema-per-tenant.md) and [ADR 0094](docs/adr/0094-go-tenant-databases.md): a schema or a database for each tenant; [ADR 0095](docs/adr/0095-go-reads-and-broadcasts-across-tenants.md): reads and broadcasts across tenants; [ADR 0096](docs/adr/0096-go-mongodb-documents.md): documents in MongoDB; [ADR 0097](docs/adr/0097-go-several-services.md): several services behind the gateway; [ADR 0098](docs/adr/0098-go-full-stack.md): full-stack projects; [ADR 0099](docs/adr/0099-go-aws-lambda.md): AWS Lambda). Native Java has its first eighteen parts ([ADR 0100](docs/adr/0100-native-java-backend.md): REST; [ADR 0101](docs/adr/0101-java-tenants.md): tenants in shared tables or in a schema for each; [ADR 0102](docs/adr/0102-java-tenant-databases.md): a database for each tenant, or for some; [ADR 0103](docs/adr/0103-java-reads-and-broadcasts-across-tenants.md): reads and broadcasts across tenants; [ADR 0104](docs/adr/0104-java-events-between-services.md): events between services; [ADR 0105](docs/adr/0105-java-grpc.md): gRPC; [ADR 0106](docs/adr/0106-java-messagepack-and-access-rules.md): MessagePack and access rules; [ADR 0107](docs/adr/0107-java-scheduled-jobs.md): scheduled jobs; [ADR 0108](docs/adr/0108-java-metering-and-tracing.md): usage metering and tracing; [ADR 0109](docs/adr/0109-java-cache-and-shared-rate-limits.md): cache and shared rate limits; [ADR 0110](docs/adr/0110-java-file-storage.md): file storage; [ADR 0111](docs/adr/0111-java-search.md): search; [ADR 0112](docs/adr/0112-java-graphql.md): GraphQL; [ADR 0113](docs/adr/0113-java-kubernetes-and-cloud-run.md): Kubernetes and Google Cloud Run; [ADR 0114](docs/adr/0114-java-questions-in-plain-language.md): questions in plain language; [ADR 0115](docs/adr/0115-java-offline-clients.md): offline clients; [ADR 0116](docs/adr/0116-java-documents.md): MongoDB documents; [ADR 0117](docs/adr/0117-java-several-services.md): several services behind the gateway). The rest of Java, then Python follow as native generators for v1.0 ([ADR 0060](docs/adr/0060-v1-backend-languages.md)).

| Language | Framework | Generation provider |
|---|---|---|
| Node.js / TypeScript | NestJS | StackFoundry Native (initial reference) |
| Go | Gin + Kratos | GO-DUCK |
| Go | Gin | StackFoundry Native |
| Java | Spring Boot | JHipster |
| Java | Spring Boot | StackFoundry Native |
| Python | FastAPI | StackFoundry Native |

.NET is the first candidate after v1.0; PHP is not part of v1.0. See [backend targets](docs/architecture/backend-targets.md).

### Frontend

| Target | Generation provider |
|---|---|
| Angular | StackFoundry Native or CRUDForge CLI |
| React + Vite | StackFoundry Native |
| Next.js | StackFoundry Native |
| API-only | No frontend |

Initially, a project selects one backend and at most one frontend. The proposed shared API profile enables independent UI selection; real compatibility must be tested. See [frontend targets](docs/architecture/frontend-targets.md) and [CRUDForge integration](docs/architecture/crudforge-integration.md).

### Authentication

| Mode | Identity source |
|---|---|
| Native JWT | Application-managed identity and signed JWT access tokens |
| Keycloak | Centralized OIDC identity provider |
| External OIDC | Existing compatible identity provider |
| Local session | Application-managed server-side session |

Native JWT is the default selection. The NestJS generator verifies JWT, Keycloak and OIDC access tokens (Keycloak is tested against a real server); token issuance and local sessions are planned for P4. All modes require tested backend capabilities and independent tenant authorization. See [authentication architecture](docs/architecture/authentication.md).

### Multi-tenancy

Generated today: single-tenant, shared PostgreSQL database with row-level security, one PostgreSQL schema per tenant, and one PostgreSQL database per tenant (adversarial cross-tenant tests and single-tenant restore included for all three), and hybrid placement: a shared pool plus dedicated databases for chosen tenants (P5, ADR 0058), with a tool that moves a tenant either way and a restore that works in both. Controlled federation is a separate explicit opt-in. Tenant identity is not proof of membership. See [multi-tenancy architecture](docs/architecture/multi-tenancy.md).

## Enterprise capabilities

The roadmap includes documented GO-DUCK V3 parity requirements and additional StackFoundry capabilities. These are targets, not claims of implemented support.

| Area | Planned capabilities |
|---|---|
| APIs and contracts | REST CRUD, OpenAPI, typed SDKs, bulk operations, pagination, filtering, aggregation, GraphQL, gRPC/Protobuf |
| Persistence | PostgreSQL, TypeORM reference adapter, MongoDB, hybrid persistence, migrations, Redis/Valkey, search |
| Security | Native JWT, OIDC/Keycloak, tenant isolation, endpoint/row/field policies, RBAC/ABAC/ReBAC, audit, policy simulation |
| Business engines | Configurable workflows and approvals, tenant lifecycle, SaaS plans/entitlements, feature flags, reports and dashboards |
| Distributed systems | NATS/MQTT, outbox/inbox, sagas, CQRS, SSE/WebSockets, federation, versioned event contracts |
| Infrastructure | Gateway, service discovery, WSO2, Docker, Kubernetes/Helm, storage, observability, serverless |
| Developer experience | Safe regeneration, migration plans, schema conversion, automated contract/security tests, plugin SDK, Studio |

Read the [GO-DUCK parity and advanced roadmap](docs/architecture/go-duck-parity-roadmap.md) for the full backlog, implementation phases and release criteria.

## Architecture

```mermaid
flowchart TD
    JDL[JDL] --> IR[Versioned canonical IR]
    GDL[GDL] --> IR
    CFG[Project configuration] --> V[Semantic and capability validation]
    IR --> V
    V --> B[Backend adapter]
    V --> C[Shared API contracts]
    V --> F[Frontend adapter]
    B --> S[Staged outputs]
    C --> S
    F --> S
    V --> I[Infrastructure adapter]
    I --> S
    S --> T[Build, contract and security checks]
    T --> W[Reviewed file and migration plan]
```

The diagram represents the target architecture. Implemented so far: the JDL/GDL compiler, project configuration and capability validation, and pure selection/path planning.

## Quick start

Use Node.js 22.14+ (22.x) or Node.js 24.x, npm and Git. Work from `development` (the integration branch).

```bash
git clone --branch development https://github.com/teamcodeme/StackFoundry.git StackFoundry
cd StackFoundry
npm ci --ignore-scripts
npm run check
node packages/core/cli/bin/stackfoundry.mjs --help
node packages/core/cli/bin/stackfoundry.mjs validate tests/fixtures/dialects/jdl/store.jdl
node packages/core/cli/bin/stackfoundry.mjs convert tests/fixtures/dialects/equivalent/blog.jdl --to gdl
```

No database, Docker or Kubernetes installation is required for the checks. Run the checks inside a Git checkout so legacy integrity can be verified.

### Available now

- CLI `validate`, `inspect` and `convert` with human and JSON output and stable exit codes ([CLI reference](docs/cli/README.md)).
- JDL and GDL compiler: Chevrotain grammars, canonical IR v1 validated with Zod, source-located diagnostics, multi-file schemas. See [schema languages](docs/language/README.md) and the [compatibility matrix](docs/language/compatibility-matrix.md).
- Versioned project config (`stackfoundry.config.yaml`) with strict keys, and a capability registry that checks a schema against the selected providers and versions.
- Validated backend/frontend/provider/authentication selection.
- Pure, CRUDForge-style layout planning for generated projects (project skeleton with security and DR artifacts) and entities. See [generated application layout](docs/architecture/generated-source-layout.md).
- Strict TypeScript build, regression tests, workspace privacy and legacy tree guards, dependency audit in CI and offline CLI package smoke test.

## CLI

Implemented (Phases 1–2), see the [CLI reference](docs/cli/README.md):

```bash
stackfoundry validate                      # schema files from stackfoundry.config.yaml
stackfoundry validate ./domain.jdl --format json
stackfoundry inspect ./domain.gdl --format human
stackfoundry convert ./domain.jdl --to gdl --out ./domain.gdl
stackfoundry generate --dry-run              # NestJS API project next to config/; --force to overwrite edited generated files
```

Planned, **not executable yet**:

```bash
stackfoundry create example \
  --preset fullstack \
  --backend golang \
  --backend-framework gin-kratos \
  --backend-generator go-duck \
  --frontend angular \
  --frontend-generator crudforge \
  --schema ./domain.gdl \
  --auth keycloak \
  --tenancy database
```

The proposed package is `@teamcodeme/stackfoundry`. Scope ownership, package availability, licensing and release approval remain prerequisites; do not attempt public npm installation or publishing yet.

## Repository structure

Organised like [CRUDForge CLI](https://github.com/teamcodeme/crudforge-cli): packages grouped by role, source grouped
by responsibility ([repository layout](docs/architecture/repository-layout.md), ADR 0014).

```text
StackFoundry/
├── apps/                         # Reserved Studio and documentation apps
├── packages/
│   ├── core/
│   │   ├── cli/                  # CLI: src/commands/{validate,inspect,convert}.ts (bundled)
│   │   ├── compiler/             # src/{parser,ir,validator,config,converter}/
│   │   ├── generator-core/       # src/{selection,layout}/: selection contracts, project + entity layout planners
│   │   ├── plugin-sdk/           # Reserved extension interface
│   │   └── templates/            # Reserved template packs: <stack>/<unit>/
│   ├── generators/               # Reserved native renderers: nest, go, java, python, angular, react, next, contracts, gateway, infra, workflow
│   ├── integrations/             # Reserved external providers: crudforge, go-duck, jhipster
│   ├── runtime/                  # Reserved runtime modules: core, audit, events, security, tenancy
│   └── adapters/                 # Reserved persistence adapters: typeorm
├── tests/                        # compiler/, cli/, core/, foundation/, helpers/, fixtures/{dialects,golden}/
├── docs/                         # Architecture, ADRs, language specs, roadmap
├── examples/                     # Illustrative examples
├── scripts/                      # Build, integrity and smoke checks
├── legacy/nhipster/              # Exact original application tree
└── .github/                      # CI, issue and PR templates
```

Every generated application follows one layout too: `config/`, `jdl/`/`gdl/`, `apps/api`, `apps/web`,
`packages/contracts`, `infrastructure/`, **`security/`**, **`disaster-recovery/`**, `tests/{generated,custom}/` and
`.stackfoundry/`, with generated, custom and shared files kept apart. See
[generated application layout](docs/architecture/generated-source-layout.md).

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| P0 | Monorepo, CLI, selection and layout contracts, CI, legacy preservation | Done; release to `main` awaiting owner review |
| P1 | JDL/GDL specifications, Chevrotain grammar, canonical IR, compatibility matrix, config, capabilities and compiler CLI | Done (merged to `development`) |
| P2 | Secure NestJS/PostgreSQL reference backend, REST, authentication, initial tenant isolation | In progress: single-tenant generator with security baseline and DR in review; RLS tenancy next |
| P3 | Smart regeneration: ownership, 3-way merge, reviewed migrations, contract compatibility | Planned |
| P4 | Full stack (Angular/CRUDForge, React, Next.js), advanced security and tenancy | Planned |
| P5 | Polyglot backends via adapters, distributed systems, gateway, Kubernetes and infrastructure | Planned |
| P6 | Studio, plugins and the 1.0 release gates | Planned |

Scope and exit criteria for each phase: [roadmap](docs/roadmap.md).

See [Phase 1 implementation plan](docs/architecture/phase-1-implementation.md), [Phase 0 audit](docs/architecture/phase-0-audit.md) and [architecture decisions](docs/adr/).

## Development and security

Version-first work branches (e.g. `v1.0/feature/phase-1-compiler`) target `development`; `main` is release-only and requires owner approval. Branch rulesets must be configured and verified before integration. No public npm publication is authorized. See [versioned branch strategy](docs/architecture/versioned-branch-strategy.md).

The original NHipster application is preserved as an archival baseline, outside the new npm workspace. Do not deploy it using committed default credentials or signing keys. Review and rotate any reused credentials. Do not include secrets in issues, configuration examples or logs.

See [contributing](CONTRIBUTING.md), [security policy](SECURITY.md) and [changelog](CHANGELOG.md).

## License and provenance

Preferred future license: Apache-2.0, subject to upstream provenance and redistribution review. All active packages remain private and UNLICENSED; the legacy application's original license metadata is unchanged. No new license grant is made by this README. External tools are independent projects; integration references do not establish affiliation, endorsement or redistribution rights.

See [license and provenance gate](docs/legal/license-audit.md).

---

**StackFoundry — One blueprint. Every stack.**
