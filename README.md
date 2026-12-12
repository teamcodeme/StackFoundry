# StackFoundry

**One blueprint. Every stack.**

*StackFoundry = Stack + Foundry: every stack is cast from one blueprint.*

StackFoundry is a universal, model-driven application engineering and orchestration platform designed to transform JDL and GDL domain specifications into scalable, secure and maintainable applications across multiple programming languages, frameworks and infrastructure environments.

By unifying native generators and external tools such as GO-DUCK, JHipster and CRUDForge, StackFoundry aims to simplify full-stack application development, multi-tenancy, security, infrastructure provisioning and continuous software evolution.

Every application StackFoundry generates is **secure by default at a high level** and comes with a **disaster recovery plan**: backups, restore, RPO/RTO targets, restore drills and runbooks.

> **Development preview — Phase 1 (compiler) feature-complete, pending review.** The CLI validates, inspects and converts JDL and GDL schemas against a versioned project config and a provider capability registry. StackFoundry does not yet generate applications, execute external generators or implement runtime authentication/tenancy. No public npm release is available.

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

The following seven design profiles are recognized by the Phase 0 selection contract. Actual application generation is planned for each.

| Language | Framework | Generation provider |
|---|---|---|
| Node.js / TypeScript | NestJS | StackFoundry Native (initial reference) |
| Go | Gin + Kratos | GO-DUCK |
| Go | Gin | StackFoundry Native |
| Java | Spring Boot | JHipster |
| Java | Spring Boot | StackFoundry Native |
| Python | FastAPI | StackFoundry Native |
| PHP | Laravel | StackFoundry Native |

Additional frameworks can be evaluated after the initial profiles are verified. See [backend targets](docs/architecture/backend-targets.md).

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

Native JWT is the default planning selection. No runtime token issuance, verification or session management exists yet. All modes require tested backend capabilities and independent tenant authorization. See [authentication architecture](docs/architecture/authentication.md).

### Multi-tenancy

Planned profiles: single-tenant, shared PostgreSQL database with row-level security, schema-per-tenant, database-per-tenant and hybrid placement. Controlled federation is a separate explicit opt-in. Tenant identity is not proof of membership. See [multi-tenancy architecture](docs/architecture/multi-tenancy.md).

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
node packages/cli/bin/stackfoundry.mjs --help
node packages/cli/bin/stackfoundry.mjs validate fixtures/dialects/jdl/store.jdl
node packages/cli/bin/stackfoundry.mjs convert fixtures/dialects/equivalent/blog.jdl --to gdl
```

No database, Docker or Kubernetes installation is required for the checks. Run the checks inside a Git checkout so legacy integrity can be verified.

### Available now

- CLI `validate`, `inspect` and `convert` with human and JSON output and stable exit codes ([CLI reference](docs/cli/README.md)).
- JDL and GDL compiler: Chevrotain grammars, canonical IR v1 validated with Zod, source-located diagnostics, multi-file schemas. See [schema languages](docs/language/README.md) and the [compatibility matrix](docs/language/compatibility-matrix.md).
- Versioned project config (`stackfoundry.config.yaml`) with strict keys, and a capability registry that checks a schema against the selected providers and versions.
- Validated backend/frontend/provider/authentication selection.
- Pure, CRUDForge-inspired entity layout planning.
- Strict TypeScript build, regression tests, workspace privacy and legacy tree guards, dependency audit in CI and offline CLI package smoke test.

## CLI

Implemented (Phase 1), see the [CLI reference](docs/cli/README.md):

```bash
stackfoundry validate                      # schema files from stackfoundry.config.yaml
stackfoundry validate ./domain.jdl --format json
stackfoundry inspect ./domain.gdl --format human
stackfoundry convert ./domain.jdl --to gdl --out ./domain.gdl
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

```text
StackFoundry/
├── apps/                     # Reserved Studio and documentation apps
├── packages/
│   ├── cli/                  # CLI: validate, inspect, convert (bundled)
│   ├── compiler/             # JDL/GDL parsers, IR v1, config, capabilities, converter
│   ├── generator-core/       # Selection and layout planning
│   ├── parser-jdl/           # Reserved (parsers live in compiler, ADR 0011)
│   ├── parser-gdl/           # Reserved (parsers live in compiler, ADR 0011)
│   ├── generator-*/          # Reserved language/UI/infra renderers
│   ├── integration-*/        # Reserved external adapters
│   ├── runtime*/             # Reserved enterprise runtime modules
│   ├── adapter-typeorm/      # Reserved persistence adapter
│   ├── plugin-sdk/           # Reserved extension interface
│   └── templates/            # Reserved templates
├── docs/                     # Architecture, ADRs and licensing
├── examples/                 # Illustrative examples
├── fixtures/                 # Dialect fixtures and golden IR
├── tests/                    # Foundation and regression tests
├── scripts/                  # Build and integrity checks
├── legacy/nhipster/          # Exact original application tree
└── .github/workflows/         # CI
```

Generated projects will use a separate, consistent root containing `apps/api`, optional `apps/web`, `packages/contracts`, `config`, domain files, infrastructure and a generation manifest. External providers retain their native structures. See [generated source layout](docs/architecture/generated-source-layout.md).

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| P0 | Monorepo, CLI, selection and layout contracts, CI, legacy preservation | Done; release to `main` awaiting owner review |
| P1 | JDL/GDL specifications, Chevrotain grammar, canonical IR, compatibility matrix, config, capabilities and compiler CLI | Implemented, in review |
| P2 | Secure NestJS/PostgreSQL reference backend, REST, authentication, initial tenant isolation | Planned |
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
