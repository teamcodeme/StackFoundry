# NestJS generator (Phase 2)

How `stackfoundry generate` turns a JDL/GDL schema into a NestJS API. Decision record: [ADR 0015](../adr/0015-phase-2-nest-generator.md); shared tenancy, tested recovery and Keycloak: [ADR 0016](../adr/0016-shared-tenancy-pitr-keycloak.md).

## Try it

```bash
npm run build
cp -R tests/fixtures/generator/demo-store /tmp/demo-store
node packages/core/cli/bin/stackfoundry.mjs generate --config /tmp/demo-store/config/stackfoundry.config.yaml
cd /tmp/demo-store && cp .env.example .env   # fill in the secrets
npm install && npm run build && docker compose -f infrastructure/docker/compose.generated.yaml up
```

The project is generated next to `config/` (the folder above it), or into `--out`. `--dry-run` prints the plan.

## Where the code lives

| Folder | Job |
|---|---|
| `packages/generators/nest/src/model/` | IR + config → view model (`build-model.ts`), field mapping and example values (`fields.ts`), naming and reserved words (`naming.ts`) |
| `packages/generators/nest/src/render/` | View model → `GeneratedFile[]`, checked against the layout planners |
| `packages/generators/nest/src/dependencies/` | Pinned version catalog and import-derived `package.json` dependencies |
| `packages/core/templates/src/nest/` | Typed template functions by unit: `api/`, `entity/`, `security/`, `audit/`, `disaster-recovery/`, `contracts/`, `project/`, `ci/`, `tests/`, `shared/` |
| `packages/core/generator-core/src/output/` | Merge zones, `package.json` merge, write plan and manifest |
| `packages/core/cli/src/commands/generate.ts` | Capability gate, plan, report; `utils/write-files.ts` is the only disk writer |

## What a project gets

```text
<project>/
├── config/stackfoundry.config.yaml        yours
├── jdl/ gdl/                              your schemas
├── apps/api/
│   ├── Dockerfile.generated (+ .dockerignore)  multi-stage, non-root, read-only
│   ├── package.json                       shared (keys merged)
│   └── src/
│       ├── main.ts, app.module.ts         yours (scaffolded once)
│       ├── app.module.generated.ts, bootstrap/, config/, common/{errors,query,request-context}/
│       ├── security/{auth,guards,policies}/   deny-by-default guards, token verifier, policies
│       ├── audit/                         append-only audit log
│       ├── database/{data-source,migrate,unit-of-work,migrations/}
│       ├── tenancy/, platform/            shared tenancy only: tenant guard, tenants API
│       ├── health/
│       └── modules/core/entities/<entity>/{models,dto,repositories,services,controllers,mappers,validators,constants,testing}/
├── packages/contracts/                    OpenAPI 3 + TypeScript contracts
├── security/                              baseline, access policies, SECURITY.md, threat model, runbooks
├── disaster-recovery/                     dr-plan.md, backup/, restore/, drills/, runbooks/
├── infrastructure/docker/                 compose (postgres 17 with WAL archiving, migrate job, api)
├── tests/generated/{contract,security,tenancy,disaster-recovery,support}/   tests/custom/ is yours
├── .github/workflows/                     ci, security, dr-drill
└── .stackfoundry/{manifest.json,snapshots/ir.json}
```

Per entity: REST CRUD under `/api/<plural>` with pagination (`page`, `size` ≤ 100), whitelisted sorting and
go-duck/JHipster-style filters (`field.equals`, `.in`, `.contains`, `.gt`, `.gte`, `.lt`, `.lte`, …), validation from IR
constraints, optimistic locking for `@Version`, relations (many-to-one, one-to-many, one-to-one, many-to-many),
enums as PostgreSQL types, blobs with content types, and OpenAPI docs (off in production).

## Supported today

| Area | Supported | Refused with a clear error (planned) |
|---|---|---|
| Mode | `api` | `fullstack` (P4) |
| Auth | `jwt`, `keycloak`, `oidc` (token verification) | `local` sessions and token issuance (P4) |
| Tenancy | `single`, `shared` (one database, `tenant_id` + row-level security), `schema` (ADR 0022), `database` (ADR 0023), `hybrid` (ADR 0058), federated reads (ADR 0053) | |
| Schema | all scalar types except `object`, enums, relations, `readOnly`, `filterable`, pagination, defaults, `@Version`, GDL `open` actions, `@Audited`, `@SoftDelete`, `@Draftable`, `@TrackViews`, `@ArchiveStatus`, `@ActiveStatus` ([ADR 0025](../adr/0025-entity-features.md)) | `@Document`/embedded (P5), `@Searchable` (P5), `@Federated` (P5) |
| Persistence | PostgreSQL | MongoDB (P5) |
| Topology | gateway + one project per service from JDL application blocks, Keycloak/OIDC, single tenancy ([ADR 0028](../adr/0028-gateway-topology.md)) | multi-tenant services, frontend behind the gateway, Kubernetes (P5) |
| Cache | `integrations.cache: redis | valkey`: encrypted response cache for entity reads, tenant namespaces, per-tenant version invalidation ([ADR 0026](../adr/0026-response-cache.md)) | microservice and gateway caching (P5) |

The exact list is the `native-nestjs` entry in `packages/core/compiler/src/validator/capabilities.ts`;
`stackfoundry validate` shows each finding.

## Shared tenancy (row-level security)

`tenancy: { mode: shared }` keeps every tenant in one PostgreSQL database and lets the database enforce isolation:

- Every tenant-owned table gets `tenant_id uuid NOT NULL DEFAULT current_tenant_id()`, `ENABLE` + `FORCE ROW LEVEL
  SECURITY` and one policy with the same `USING` and `WITH CHECK` (`tenant_id = current_tenant_id()`).
  `current_tenant_id()` reads the transaction-local `app.tenant_id` setting, so a missing tenant matches no rows.
- Unique keys become `(tenant_id, column)`; foreign keys between tenant tables are composite
  `(tenant_id, column) → (tenant_id, id)`, so a row can never point into another tenant even with a guessed id.
  Join tables carry `tenant_id` and their own policy.
- Entities marked `@tenancy(global)` or `@tenancy(system)` are shared reference data: no tenant column, readable by
  every signed-in user, writable only by `ROLE_PLATFORM_ADMIN`. A global entity may not point at tenant data.
- Every request runs in a `UnitOfWork` transaction that sets `app.tenant_id` first. `TenantGuard` (after
  authentication, before authorization) requires `X-Tenant-ID`, checks the tenant is active and that the caller is a
  member, and takes the caller's roles from `tenant_member`; unknown, suspended and non-member tenants all get the
  same 403. Only the platform role comes from the token.
- `/api/platform/tenants` (platform admins) creates, suspends and lists tenants and manages members; every change is
  audited, and audit rows carry the tenant.
- The API connects with a role that has no `BYPASSRLS`; the generated tests connect with such a role too, so they
  prove the policies, not application filters.
- `disaster-recovery/restore/restore-tenant.generated.sh` restores one tenant from a logical backup in one transaction
  and leaves every other tenant as it is (runbook `tenant-restore.md`).

## Keycloak

With `auth: { mode: keycloak }`, `tests/generated/security/keycloak.integration.test.ts` runs against a real
Keycloak (`KEYCLOAK_TEST_URL`, `npm run test:keycloak`): it creates two throwaway realms through the admin API, signs
users in with the password grant and checks that realm and client roles map to API roles, and that tokens for another
client, from another realm or with an altered payload are refused. The generated CI workflow starts Keycloak 26 for it.

## Regeneration rules

| File kind | On regenerate |
|---|---|
| `*.generated.*`, `tests/generated/` | Rewritten. If you edited it: conflict, nothing written (unless `--force`) |
| Yours (`main.ts`, `app.module.ts`, `<entity>.module.ts`, `<entity>.service.ts`, `policy-extensions.ts`, `tests/custom/`, …) | Created once, never touched again |
| Shared (`README.md`, `dr-plan.md`, `SECURITY.md`, runbooks, `.env.example`) | Regenerated around your `stackfoundry-custom-start/end` zones; edits outside zones are conflicts |
| `package.json` | Generated keys win; scripts and dependencies you add are kept |

## Verification

- `tests/generator/nest.test.mjs`: golden file list and hashes for the demo-store (single tenant, JWT) and
  tenant-store (shared tenancy, Keycloak) fixtures, determinism, layout and ownership, RLS and tenancy output,
  security/DR presence, model errors, dependency derivation.
- `tests/core/output.test.mjs`: merge zones, `package.json` merge, write plan actions, conflicts, orphans.
- `tests/cli/generate.test.mjs`: in-place generation, no-op regeneration, custom files and zones kept, conflicts,
  `--force`, `--dry-run`, JSON output, capability gate, symlink refusal.
- CI `generated-app` (matrix demo-store, tenant-store): generates the fixture and runs the generated project's audit,
  shellcheck, lint, build, migrations and tests on PostgreSQL 17: contract, access control, hardening, rate limit,
  audit, adversarial tenant isolation and RLS (tenant-store), the Keycloak integration test against a real Keycloak 26
  (tenant-store), the restore drill, point-in-time recovery on a throwaway cluster, and the single-tenant restore
  (tenant-store). The DR and Keycloak steps fail if any of their tests skipped.
