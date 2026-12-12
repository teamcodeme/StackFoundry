# Changelog

## Unreleased
- Shared-database tenancy for the NestJS generator (ADR 0016): `tenant_id` with FORCE row-level security on every tenant table, fail-closed transaction-local tenant context (`UnitOfWork`), `X-Tenant-ID` checked against tenant membership by `TenantGuard`, tenant-scoped unique and composite foreign keys, `@tenancy(global)` reference data, a platform tenants API, and generated adversarial tenant-isolation and RLS tests run as a non-`BYPASSRLS` role.
- Disaster recovery: `restore-tenant.generated.sh` and runbook restore one tenant without touching the others; generated tests for point-in-time recovery (throwaway cluster, WAL archive, encrypted base backup) and single-tenant restore; generated CI installs the PostgreSQL 17 server tools so both run on every change.
- Keycloak: generated integration test against a real Keycloak (throwaway realms, password grant, realm/client role mapping, wrong audience, wrong realm and altered tokens refused); generated CI starts Keycloak 26 for it. Fixes the Keycloak/OIDC token verifier, which did not compile.
- New fixture `tests/fixtures/generator/tenant-store` (shared tenancy + Keycloak) with golden hashes; CI `generated-app` runs demo-store and tenant-store and fails if a DR or Keycloak test skips. Capabilities `tenancy.shared`, `entity.tenancy` and `dr.tenantRestore` are now supported by `native-nestjs`.
- Phase 2 NestJS generator (ADR 0015): `stackfoundry generate` writes an API-only NestJS 12 + Fastify + TypeORM 1.1 project in the `stackfoundry-project-v1` layout from JDL/GDL: CRUD with pagination, sorting and filters, validation, OpenAPI, migrations, contracts package, Docker Compose, JWT/Keycloak/OIDC token verification, deny-by-default policies, append-only audit log, HTTP hardening, encrypted backups, restore scripts and a measured restore drill, generated security/contract/DR tests and CI workflows.
- New packages `@teamcodeme/stackfoundry-templates` (`packages/core/templates`) and `@teamcodeme/stackfoundry-generator-nest` (`packages/generators/nest`); generator-core gains `output/` (merge zones, `package.json` merge, write plan and manifest) and `planEnumLayout`.
- Safe regeneration: `.stackfoundry/manifest.json` with sha256 per file, custom files never touched, merge zones kept, edits to generated files reported as conflicts (nothing written unless `--force`), unchanged schema is a no-op; containment, symlink and atomic-write checks.
- Capability registry: `native-nestjs` is verified and supports the P2 feature set; shared tenancy followed in the next entry. CI `generated-app` job builds and tests the generated demo-store against PostgreSQL 17; golden file hashes in `tests/fixtures/golden/nest/`.
- Reorganise the repository like CRUDForge CLI (ADR 0014): packages grouped into `packages/{core,generators,integrations,runtime,adapters}/`, compiler source split into `parser/`, `ir/`, `validator/`, `config/`, `converter/`, one CLI command per file, generator-core split into `selection/` and `layout/`, tests grouped by package with fixtures in `tests/fixtures/`. Package names are unchanged.
- Add the generated project layout `stackfoundry-project-v1` and the pure `planProjectLayout` planner: per-stack backend/frontend roots, generated/custom/shared/external-provider/state ownership, `stackfoundry-custom-*` and `stackfoundry-routes-*` merge zones, and `security/` plus `disaster-recovery/` artifacts in every project.
- Rename the product to StackFoundry (ADR 0012): packages `@teamcodeme/stackfoundry*`, CLI `stackfoundry`, config `stackfoundry.config.yaml`, state `.stackfoundry/`. Older entries below keep the name used at the time.
- High security by default and a mandatory disaster recovery plan for every generated application (ADR 0013): `security` and `disasterRecovery` config sections, `security.*`/`dr.*` capabilities, roadmap exit criteria and `docs/architecture/security-and-disaster-recovery.md`.
- Adopt the official product vision text and tagline in the README and roadmap.
- Versioned project config (`stackestra.config.yaml`/`.yml`/`.json`) validated with Zod, strict keys and source positions.
- Capability registry per provider and version (native targets, GO-DUCK 2.23.x, JHipster 8.x, CRUDForge) with schema/config consistency checks; nothing claims `supported` before a generator exists.
- CLI `validate`, `inspect` and `convert` (loss-aware JDL/GDL emitter), human and JSON output, exit codes 0/1/2; the CLI is bundled with esbuild so the package has no runtime dependencies.
- Add the P0–P6 roadmap with scope and exit criteria (docs/roadmap.md).
- Phase 1 compiler: Chevrotain JDL and GDL grammars, dialect-neutral syntax tree, canonical IR v1 defined in Zod (JSON Schema export, validateIR, canonicalize), semantic validation with stable NK diagnostics, multi-file schemas and input limits (ADR 0011).
- Document the supported JDL and GDL subsets, IR v1, diagnostic catalogue and JDL/GDL/go-duck compatibility matrix.
- Add dialect fixtures, a golden IR, JDL/GDL equivalence, position and seeded fuzz tests.
- Establish Stackestra branding, private npm workspaces, strict TypeScript, compiler primitives and minimal CLI.
- Preserve original NHipster tree in legacy/nhipster.
- Add CI and package smoke testing; no publishing.
- Adopt CRUDForge-inspired feature-based-v1 generated source layout and tested pure entity path planner.
- Add explicit Angular, React and Next.js frontend selection and framework-specific entity layout tests.
- Add Angular-only CRUDForge delegation selection and ownership contract, with compatibility gates and tests.
- Define first-class tenancy architecture, documented GO-DUCK parity backlog and advanced capability roadmap (ADR 0006; documentation only).
- Add polyglot backend selection and provider ownership contracts with tests and ADR 0007.
- Add native JWT, Keycloak, OIDC and local session authentication selection contracts and tests.
- Harden selection inputs and registries, package/legacy guard, CI pins, dependency audit and clean build; record audit and Phase 1 gates.
- Adopt Stackestra branding (Stack + Orchestra), CLI and proposed npm identities; preserve archived legacy source and existing PR branch.

- Introduce version-first working branches and CI coverage; retain permanent integration branches and release approval gates.
