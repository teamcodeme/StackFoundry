# NexKernel

**Define. Generate. Evolve.**

NexKernel is a TypeScript-first, model-driven application generation platform under development. Target inputs: JDL and GO-DUCK GDL. Target outputs: Node.js/NestJS, Go, Java/Spring Boot, Python/FastAPI and PHP/Laravel APIs and optional Angular, React/Vite or Next.js full-stack applications.

## Phase 0 status

This workspace contains a working help/version CLI, typed compiler primitives, package smoke checks and CI. It does not parse DSL contents, generate applications or publish packages yet. All npm packages are private pending release approval and a licensing audit.

### Development
Requires Node.js 22.14+ in the 22.x line or Node.js 24.x and npm.

```bash
npm ci
npm run check
node packages/cli/bin/nexkernel.mjs --help
node packages/cli/bin/nexkernel.mjs --version
```

### Structure
- packages/cli, packages/compiler and packages/generator-core: implemented foundation (including pure entity path planning)
- packages/parser-jdl, parser-gdl, remaining generator-* and other documented directories: reserved, not yet implemented
- apps/studio and apps/docs: reserved Next.js applications
- legacy/nhipster: exact original source tree, isolated from root workspaces
- docs/: architecture, ADRs, contribution and release requirements

Work through feature branches and pull requests into development; main is release-only. See CONTRIBUTING.md and docs/architecture/phase-0.md.

### Licensing
Preferred future license is Apache-2.0, subject to upstream review. No new license grant or npm release is made by this change. See docs/legal/license-audit.md. Existing legacy materials retain their original metadata.

## Generated application layout
NexKernel uses a CRUDForge-inspired, feature-based-v1 layout. See [generated source layout](docs/architecture/generated-source-layout.md). The pure path planner does not generate source files yet.

## Frontend targets
Fullstack projects explicitly select angular, react or nextjs. API-only projects omit frontend. See [frontend targets](docs/architecture/frontend-targets.md). Only layout planning is implemented in Phase 0.

## CRUDForge integration
Angular supports an optional external CRUDForge CLI provider in the Phase 0 selection contract. See [integration design](docs/architecture/crudforge-integration.md). Actual CLI execution is not implemented.

## Enterprise roadmap
Multi-tenancy is first-class in the target compiler and backend architecture, with explicit single-tenant support. See [multi-tenancy architecture](docs/architecture/multi-tenancy.md) and [GO-DUCK parity and advanced roadmap](docs/architecture/go-duck-parity-roadmap.md). Runtime features are planned, not implemented.

## Backend targets
See [polyglot backend design](docs/architecture/backend-targets.md). Phase 0 validates explicit language/framework/provider profiles and output ownership; NestJS remains the default path-planning reference. No actual backend generator runs yet.

## Authentication
Native JWT, Keycloak, external OIDC and local sessions are selectable planned profiles. See [authentication architecture](docs/architecture/authentication.md). Phase 0 validates selection only.

## Phase 0 audit
See [audit findings](docs/architecture/phase-0-audit.md) and [Phase 1 plan](docs/architecture/phase-1-implementation.md). Run npm run check inside Git checkout; legacy remains archival and must not be deployed with its committed defaults.
