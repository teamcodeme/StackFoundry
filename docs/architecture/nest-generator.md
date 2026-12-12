# NestJS generator (Phase 2)

How `stackfoundry generate` turns a JDL/GDL schema into a NestJS API. Decision record: [ADR 0015](../adr/0015-phase-2-nest-generator.md).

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
│       ├── database/{data-source,migrate,migrations/}
│       ├── health/
│       └── modules/core/entities/<entity>/{models,dto,repositories,services,controllers,mappers,validators,constants,testing}/
├── packages/contracts/                    OpenAPI 3 + TypeScript contracts
├── security/                              baseline, access policies, SECURITY.md, threat model, runbooks
├── disaster-recovery/                     dr-plan.md, backup/, restore/, drills/, runbooks/
├── infrastructure/docker/                 compose (postgres 17 with WAL archiving, migrate job, api)
├── tests/generated/{contract,security,disaster-recovery,support}/   tests/custom/ is yours
├── .github/workflows/                     ci, security, dr-drill
└── .stackfoundry/{manifest.json,snapshots/ir.json}
```

Per entity: REST CRUD under `/api/<plural>` with pagination (`page`, `size` ≤ 100), whitelisted sorting and
go-duck/JHipster-style filters (`field.equals`, `.in`, `.contains`, `.greaterThan`, …), validation from IR
constraints, optimistic locking for `@Version`, relations (many-to-one, one-to-many, one-to-one, many-to-many),
enums as PostgreSQL types, blobs with content types, and OpenAPI docs (off in production).

## Supported today

| Area | Supported | Refused with a clear error (planned) |
|---|---|---|
| Mode | `api` | `fullstack` (P4) |
| Auth | `jwt`, `keycloak`, `oidc` (token verification) | `local` sessions and token issuance (P4) |
| Tenancy | `single` | `shared`/RLS (rest of P2), `schema`/`database`/`hybrid` (P4) |
| Schema | all scalar types except `object`, enums, relations, `readOnly`, `filterable`, pagination, defaults, `@Version`, GDL `open` actions | `@Document`/embedded (P5), `@Searchable` (P5), `@SoftDelete`/`@Audited` per entity (P4) |
| Persistence | PostgreSQL | MongoDB (P5) |

The exact list is the `native-nestjs` entry in `packages/core/compiler/src/validator/capabilities.ts`;
`stackfoundry validate` shows each finding.

## Regeneration rules

| File kind | On regenerate |
|---|---|
| `*.generated.*`, `tests/generated/` | Rewritten. If you edited it: conflict, nothing written (unless `--force`) |
| Yours (`main.ts`, `app.module.ts`, `<entity>.module.ts`, `<entity>.service.ts`, `policy-extensions.ts`, `tests/custom/`, …) | Created once, never touched again |
| Shared (`README.md`, `dr-plan.md`, `SECURITY.md`, runbooks, `.env.example`) | Regenerated around your `stackfoundry-custom-start/end` zones; edits outside zones are conflicts |
| `package.json` | Generated keys win; scripts and dependencies you add are kept |

## Verification

- `tests/generator/nest.test.mjs`: golden file list and hashes for the demo-store fixture, determinism, layout and
  ownership, security/DR presence, model errors, dependency derivation.
- `tests/core/output.test.mjs`: merge zones, `package.json` merge, write plan actions, conflicts, orphans.
- `tests/cli/generate.test.mjs`: in-place generation, no-op regeneration, custom files and zones kept, conflicts,
  `--force`, `--dry-run`, JSON output, capability gate, symlink refusal.
- CI `generated-app`: generates demo-store and runs the generated project's audit, shellcheck, lint, build,
  migrations, tests (contract, access control, hardening, rate limit, audit) and restore drill on PostgreSQL 17.
