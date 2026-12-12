# Generator platform rebuild — architecture proposal

> Historical proposal (frontend targets also expanded by [ADR 0004](../adr/0004-frontend-targets.md)): the generated application layout is superseded by [feature-based-v1](generated-source-layout.md) and ADR 0003. Product name is NexKernel.

Status: proposed, not implemented. Working name: NHipster (final name TBD by owner).
Baseline: main @ 990eb23c46f2eb84ef3f7d6b8d260663b544f740.

## 1. Current state and goal
The existing repository is a JHipster 8.10.0 / Node blueprint 3.2.0 generated monolith (NestJS 11, Angular 19, TypeORM 0.3.20, PostgreSQL, JWT). Root is private, has server/client workspaces and no independent generator CLI or DSL compiler in the inspected tree. It is a reference app, not the product to publish.
Build an independent TypeScript-first compiler/generator supporting JDL and GO-DUCK GDL as versioned input dialects, NestJS on Node.js as API runtime, optional Next.js App Router for generated web apps and Studio. Retain API-only generation as a first-class workflow. Do not claim performance superiority without benchmarks.

## 2. Proposed repository
```
apps/
  studio/                    # optional Next.js schema editor, preview, local CLI integration
packages/
  cli/                       # public executable; orchestration only
  compiler/                  # source spans, IR, linker, validation, diagnostics
  parser-jdl/                # JDL adapter
  parser-gdl/                # GDL adapter
  generator-core/            # plan, diff, safe writer, file manifest
  generator-nest/            # NestJS app/modules/controllers/services
  generator-next/            # optional Next.js UI
  generator-contracts/       # OpenAPI, TS clients, later proto/GraphQL/AsyncAPI
  generator-infra/           # Docker, Compose, later Helm/K8s and CI
  adapter-typeorm/           # PostgreSQL schema and migrations
  plugin-sdk/                # versioned capability and plugin contracts
  runtime/                   # small reusable optional runtime
  templates/                 # versioned, testable templates
examples/
  jdl/
  gdl/
  generated/
fixtures/
  dialects/
  golden/
tests/
  integration/
  e2e/
  security/
  compatibility/
docs/
  architecture/
  language/
  cli/
  deployment/
  adr/
.github/workflows/
```
Use npm workspaces, strict TypeScript, a pinned supported Node LTS matrix, ESM for new tooling, explicit package exports and dependency boundaries. Preserve original application on main and migrate it to an isolated legacy reference only after approval; do not overwrite or delete it during bootstrap. Start with internal private workspace packages and one public CLI with bundled internal modules/templates; publish SDK/runtime separately only when stable and needed.

## 3. Compiler and generation
Source -> format-specific parser -> AST with source positions -> normalize to versioned canonical IR -> symbol/relationship linker -> semantic and target-capability validation -> deterministic generation plan -> review -> write artifacts.
IR includes project, service, entity stable IDs, field stable IDs, types, validation, defaults, indexes, unique constraints, relationships and ownership, enums, API operations, policy, tenancy, annotations, source metadata and extensions. Keep dialect-specific semantics and source spans; never silently ignore unsupported options or map them to weaker behavior. Strict mode fails on unsupported features; optional inspect-only mode can retain unknown nodes with diagnostics.
Use maintained grammar tooling (e.g. Chevrotain) and assess upstream JDL parser reuse after API/license review; implement GDL grammar using documented public syntax and licensed fixtures. Pin compatibility by language versions. Support entity-first JDL and type-first GDL, relationships, enums, comments, annotations, options and explicit field mapping. Do not use regex-only translation.
JDL example:
```jdl
entity Project {
  name String required maxlength(120)
}
```
GDL example (documented syntax):
```gdl
entity Project {
  string(120) name required
}
```
Both should normalize to equivalent schema meaning, excluding source metadata. Numeric Long/bigint and BigDecimal use lossless serialization (strings at JSON boundaries by default); dates/timezones, nullability, defaults, indexes and relation ownership require explicit mappings. Reject lossy conversions unless user explicitly accepts a reported loss. GDL entity/field annotations such as Audited, Searchable, Version, isDocument and Delete are not presumed supported until behavior and tests exist. Maintain a capability matrix with exact/partial/unsupported status for each version/dialect/target.

## 4. Safe evolution
Store target project state in a branded hidden directory (temporary .nhipster/): schema IR snapshots, source ownership, generator and template versions, stable IDs, file hashes, prior generated base content, migration history references and lock. Commit reproducibility metadata without secrets.
- Plan/diff is the same execution pipeline as apply; never writes.
- Omitted entities in incremental import are retained. Explicit full reconciliation still requires reviewed deletion intent.
- Owned generated files can be regenerated only if unchanged, or via three-way merge with conflict reports; handwritten extension files are never overwritten. Prefer generated base classes/modules and custom composition over magic markers. Honor preserve markers if supported.
- Explicit rename metadata distinguishes renames from drops/adds. Destructive migrations require an explicit per-plan acknowledgement; generate migration files only, never apply to a database by default. Separate migrate command and deployment approval.
- Write using staging, lock and precondition checks; prevent path traversal/symlink escape. Recover interrupted writes using journal/backup; no partially applied source plan on normal failures.
- Deterministic outputs, no-op re-generation, idempotent import, portable file paths, stable protobuf tags later.

## 5. Generated application
```
my-app/
  apps/
    api/src/
      modules/project/
        generated/          # entity, DTOs, controller/service base, repository
        custom/             # developer-owned extension and business rules
      common/               # errors, filtering, validation, auth, pagination
      config/
      migrations/
      main.ts
    web/                    # optional Next.js App Router
  packages/contracts/
  schemas/
  infra/
  tests/
  .nhipster/
  nhipster.config.yaml
```
Default modular monolith, API-only or full-stack presets, PostgreSQL + TypeORM adapter, NestJS REST and OpenAPI, DTOs distinct from ORM entities, class-validator, configurable prefixes, consistent error response, pagination, sorting and allowlisted typed filters. Support aggregate count/sum/min/max/avg with authorization and tenant scoping in later releases; do not expose unrestricted arbitrary SQL. Add optimistic concurrency, unique constraint handling, migrations and transactions with PostgreSQL integration tests.
Use local dev Compose, explicit health/readiness, env validation, no committed secrets, migration-on-deploy as explicit separate job (no production synchronize). Optional Keycloak/OIDC, roles and policies, audit with redaction, rate limits, CORS allowlist, tenant membership from verified identity; deny untrusted tenant header claims. Add isolated multi-tenant support only with adversarial tests. Generated UI uses typed clients and server-side auth/BFF where appropriate, no duplicated domain logic.

## 6. Planned CLI (working executable name)
```sh
nhipster init my-app --preset api
nhipster validate schemas/domain.jdl
nhipster validate schemas/domain.gdl --format gdl
nhipster inspect schemas/domain.gdl --format gdl
nhipster plan schemas/domain.jdl --output ./my-app
nhipster generate schemas/domain.jdl --output ./my-app --dry-run
nhipster generate schemas/domain.gdl --output ./my-app
nhipster diff schemas/domain.jdl --output ./my-app
nhipster doctor
nhipster convert schemas/domain.gdl --to jdl
nhipster create-gateway --config gateway.yaml
```
These are proposed commands, not existing functionality. Explicit --format overrides extension detection; ambiguity fails. CI uses noninteractive mode and stable diagnostic codes. Conversion, gateway and plugins are later milestones.

## 7. Roadmap and exit gates
0 Foundation: license/provenance audit, naming/scope approval, baseline build/test, ADRs, CI, repo workspace skeleton; no npm publication.
1 Compiler MVP: parse entity/enum/relationship/type/validation subset in both dialects, shared IR, readable diagnostics, compatibility matrix and golden equivalence tests.
2 API generation: new backend from either format, build/typecheck, Postgres migrations, CRUD/validation/relations, pagination, OpenAPI, integration tests. First alpha candidate after safety gates.
3 Safe evolution: manifest, plan/diff, incremental imports, custom code protection, rename/drop approval, failure recovery; regression tests for preserved custom edits and live migration data. First beta candidate.
4 Full-stack/security: Next.js admin/CRUD templates, typed API SDK, Keycloak/OIDC, roles/policies, audit, tenant isolation and filtering/aggregates. Feature-level opt-ins and security tests.
5 Distributed profiles: standalone gateway, service discovery, Redis, queues, transactional outbox, WebSocket/SSE, GraphQL, gRPC/Protobuf, Kubernetes/Helm, OpenTelemetry. Design each capability independently, test contracts, reliability and load.
6 Ecosystem: plugin SDK, Studio, DB adapters, optional reverse-engineering, conversions with loss reports, performance benchmarking and stable releases.
Release versions proposed 0.1.0-alpha.1 -> 0.1.0-beta.1 -> 1.0.0 after supported features meet documented guarantees. No claims of full JDL/GDL compatibility until matrix and fixtures demonstrate it.

## 8. Public npm release and GitHub governance
Final package name/scope and CLI name require owner approval and registry/trademark check. Prefer owner-controlled scope such as @teamcodeme/<product> if actually owned. Private workspace root; public CLI package with bin pointing at compiled executable, files allowlist (dist/templates/README/LICENSE), engines, repository, bugs, exports where appropriate. Audit existing code, templates, dependencies and notices; root currently UNLICENSED and server MIT metadata is not sufficient evidence of rights for all sources. Preserve upstream notices and obtain permission for any reused code; do not copy GO-DUCK implementation without license permission.
Proposed development branch and feature PRs; main protected for owner approval, CI must pass. GitHub Actions on PR: npm ci, lint, typecheck, unit/fixture tests, package build, generate from JDL and GDL, build generated apps, real PostgreSQL E2E, migration/diff/overwrite tests, npm pack and isolated tarball install/CLI smoke test. Scan secrets/dependencies and inspect tarball. CI must never publish from PR.
Initial public alpha: owner creates/controls npm scope and authenticates locally (2FA), verifies name and reviews tarball, publishes with alpha dist-tag. Configure npm trusted publishing (GitHub-hosted workflow, OIDC, id-token: write, least privilege, protected environment and release tag). Use staged publishing with owner approval where supported, or a protected release workflow. Public repository + public package + trusted publishing enable automatic provenance. No tokens in source, no release before approval.
Example from public CLI package directory (after package is built and configured):
```sh
npm pack --dry-run
npm pack
npm publish --access public --tag alpha
```
Publishing is intentionally not performed in this architecture PR.

## 9. Acceptance and decision log
Owner to approve final brand, npm scope ownership, open-source license, Node support policy, NestJS + TypeORM default, Next.js optional frontend/studio, compatibility targets, CI release policy. Initial scope only PostgreSQL and REST; others are explicitly planned. Do not change existing app, rename repository, or publish before these choices and acceptance tests.
Benchmark against equivalent GO-DUCK workloads with same infrastructure, dataset, authentication, and query shape: generation time, regeneration correctness, memory, throughput, latency p50/p95/p99, cold starts and developer steps. Treat feature breadth and safety independently of raw performance.

## References
- Existing repo: https://github.com/MS-Official/nhipster
- GO-DUCK docs: https://goduck.theheavenscode.com/
- GDL entity syntax: https://goduck.theheavenscode.com/gdl-entities.html
- GO-DUCK CLI and evolution: https://goduck.theheavenscode.com/cli.html
- JDL: https://www.jhipster.tech/jdl/intro/
- npm trusted publishing: https://docs.npmjs.com/trusted-publishers/
- npm scoped packages: https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/


Historical note: the product subsequently adopted the name Stackestra and then StackFoundry (ADR 0012); refer to the current README and ADRs for the active direction.
