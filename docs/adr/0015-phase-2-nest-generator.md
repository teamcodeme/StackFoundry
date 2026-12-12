# ADR 0015 — Phase 2 NestJS generator

Status: proposed, 2026-12-12 (Phase 2, first PR). Builds on ADRs 0003, 0008, 0011, 0013 and 0014.

## Context
Phase 2 is StackFoundry's first real generator: it must turn the IR v1 produced by the JDL/GDL compiler into a
NestJS API that builds, passes its own tests against PostgreSQL, ships the security baseline and disaster recovery
plan of ADR 0013, and lands exactly in the `stackfoundry-project-v1` layout of ADR 0014. go-duck's lessons apply:
templates that drift between code paths, hard-coded dependency lists, whole-file "preserve" markers and output that
nobody compiles in CI.

## Decision
1. **Pipeline.** `IR + config → view model → pure template functions → GeneratedFile[] → write plan → safe writer`.
   Each step is a separate unit:
   - `packages/generators/nest/src/model/` builds a view model (names, columns, relations, examples, DR timings) and
     returns errors instead of throwing for anything the generator cannot do yet.
   - `packages/core/templates/src/nest/<unit>/` holds the templates as typed TypeScript functions, grouped by unit
     like CRUDForge (`api/`, `entity/`, `security/`, `audit/`, `disaster-recovery/`, `contracts/`, `project/`, `ci/`,
     `tests/`, `shared/`). No template engine: the compiler type-checks every template.
   - `packages/generators/nest/src/render/` maps the model to paths and checks the rendered set against
     `planProjectLayout`, `planEntityLayout` and the new `planEnumLayout` in both directions, so nothing is written
     outside the planned layout and nothing planned is silently missing.
   - `packages/core/generator-core/src/output/` plans writes (pure) and owns the manifest and merge rules; the CLI's
     `utils/write-files.ts` is the only code that touches disk.
2. **Generated stack.** NestJS 12 (ESM) on Fastify, TypeORM 1.1 on PostgreSQL 17, TypeScript 6.0, class-validator,
   `@nestjs/swagger`, `@nestjs/throttler`, `@fastify/helmet`, `jose`; tests on the Node test runner (no Jest, which
   still struggles with ESM). Versions are pinned exactly in one catalog
   (`packages/generators/nest/src/dependencies/catalog.ts`); `package.json` dependencies are **derived from what the
   rendered code imports**, and an import missing from the catalog fails generation.
3. **Ownership on disk.** `*.generated.*` files and `tests/generated/` belong to the generator. Custom files
   (`app.module.ts`, `<entity>.module.ts`, `<entity>.service.ts`, `policy-extensions.ts`, `tsconfig.json`,
   `eslint.config.mjs`, `tests/custom/`) are scaffolded once and never touched again. Shared files (README, DR plan,
   SECURITY.md, runbooks, `.env.example`, compose override) keep `stackfoundry-custom-start/end <id>` zones;
   `package.json` files are merged by key. `.stackfoundry/manifest.json` records ownership and sha256 per file.
   An edit to a generated file, or to a shared file outside its zones, is a **conflict**: nothing at all is written
   until it is moved or `--force` is passed (`--force` never touches custom files). Regenerating an unchanged schema
   writes nothing. Orphans are reported, never deleted (removals are P3). Paths are checked for containment and
   portability, symlinks are refused and every file is replaced atomically.
4. **Security by default (ADR 0013).** Global guards in a fixed order (rate limit → authentication → authorization),
   deny by default; only GDL `open` actions are public. Tokens are verified with `jose` (HS256 with a ≥32-byte secret
   or JWKS for `jwt`; JWKS, issuer and audience for `keycloak`/`oidc`). Permissions are `<entity>:<action>` with a
   generated default policy and a custom extension point. Helmet CSP/HSTS, strict CORS without wildcards, body limits,
   whitelist validation, problem+json errors without internals, request ids, `no-store`, UUID keys, parameterised
   queries only, an append-only `audit_log` (database trigger blocks UPDATE/DELETE/TRUNCATE), a least-privilege
   database role separate from the migration owner, TLS to the database required in production, and a non-root
   read-only container. Generated tests cover access control, hardening, rate limiting and audit.
5. **Disaster recovery by default (ADR 0013).** Every project gets an age-encrypted `pg_dump` backup with checksum
   and metadata, an offsite copy under S3 Object Lock (compliance mode) when offsite is on, WAL archiving for
   point-in-time recovery, database and full (PITR) restore scripts guarded by an explicit confirmation, a restore
   drill that measures RPO/RTO against the configured tier and emits JSON plus Prometheus metrics, a scheduled drill
   workflow, a DR plan and five runbooks. A generated test runs backup → restore → verify.
6. **Capability gate.** `stackfoundry generate` runs only when every finding from the capability registry is
   `supported` or `not-applicable` for a verified provider. `native-nestjs` is marked verified because CI's
   `generated-app` job generates the demo-store fixture and runs install, audit, shellcheck, lint, build, migrations,
   the generated tests and the restore drill against PostgreSQL 17.

## Not in this PR (rest of Phase 2)
Shared-database/RLS tenancy with fail-closed tenant context and adversarial tenant-isolation tests (`tenancy.shared`
and `entity.tenancy` stay `planned` and are refused); PITR restore exercised in CI (the drill covers dump restore
today); Keycloak/OIDC integration tests against a real identity provider (JWKS verification is covered with a local
key server). Token issuance and `auth.mode: local` stay P4.

## Consequences
- Template changes show up in `tests/fixtures/golden/nest/demo-store.files.json` (`UPDATE_GOLDEN=1 npm test`) and in
  the generated-app CI job; reviewers inspect the generated project, not only the templates.
- The writer's conflict rule is stricter than go-duck's whole-file skip; P3 replaces "conflict" with a 3-way merge.
- Adding a package to generated code means adding it to the catalog first, which keeps versions reviewable.
