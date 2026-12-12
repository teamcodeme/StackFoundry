# CRUDForge CLI integration

Status: accepted direction; Phase 0 implements only provider selection/delegation contract and tests. No CLI execution, installation, schema translation or source generation is implemented.

## Provider selection
Angular fullstack can choose native or crudforge. React/Next.js use native; API-only has no provider. Omitted provider means native for backward compatibility; interactive builder should explicitly show both Angular choices and recommend CRUDForge. One provider owns the web tree. Never run both against the same target. Keep both products independently versioned and installable.

## Proposed StackFoundry commands
```sh
stackfoundry create bloom --preset fullstack --frontend angular --frontend-generator crudforge --schema ./bloom.gdl
stackfoundry init bloom --preset fullstack --frontend angular --frontend-generator crudforge
stackfoundry generate gdl/bloom.gdl
stackfoundry doctor
```
create is the proposed one-command orchestration entrypoint for a new project and an existing schema outside the target directory. init/generate is the alternative iterative workflow. These are not executable in Phase 0.

```yaml
project:
  name: bloom
  mode: fullstack
  frontend: angular
  frontendGenerator: crudforge
  layout: feature-based-v1
backend:
  framework: nestjs
  database: postgresql
integrations:
  crudforge:
    package: "@crudforge/cli"
    version: "<verified exact version>"
    config: config/crudforge.config.yml
    output: apps/web
```
This is the proposed StackFoundry config, not the CRUDForge config schema. Persist exact validated CLI package version, schema format/capabilities, integration adapter version and frontend ownership in manifest/lock. Never auto-upgrade, install globally or use latest implicitly. If unavailable, report install instructions and require explicit consent for fetching the pinned package; allow approved local executable/package override with version verification. No registry release until owner approval.

## Adapter responsibilities and staging
Reserve packages/integrations/crudforge for a standalone provider adapter; use the future plugin-sdk interface (detect/version/capabilities, prepare, validate, plan, render, verify). Keep the CLI runner separate and inject it for tests. Resolve executable from trusted project-local tooling, pass argument arrays without shell interpolation, set cwd to isolated staging directory, use bounded timeouts, capture diagnostics, and disallow unexpected writes outside staged output. Do not pass secrets into argv, config or reports.
Compile once in StackFoundry; emit backend and OpenAPI contracts plus a compatible JDL/GDL projection for CRUDForge. Verify every entity/type/relation/validation mapping and fail for unsupported semantics, no silent drops. Original source remains unchanged. Existing CRUDForge documentation describes @crudforge/cli, crudforge generate, config/crudforge.config.yml, input.file/input.type, output.directory/output.overwritePolicy, --dry-run and --overwrite-policy fail. The current published version and exact compatible config/flags could not be independently verified; require versioned CLI help/source/README and integration tests before enabling execution. Avoid assuming an unverified OpenAPI import or entity-only flag. Generate compatible API services using verified API settings or a tested adapter, not guessed runtime URLs.
Stage api and web, run CRUDForge with reviewed compatible config in a controlled environment, validate outputs, check imports/routes, build backend and frontend, inspect file hashes/ownership and commit through safe writer. On provider failure, leave destination unchanged and preserve diagnostics. No duplicate nested Angular project. CRUDForge owns actual apps/web files and reports their paths; the native path planner must not invent or rename its files. StackFoundry owns apps/api, contracts and root infrastructure; shared changes require explicit coordination. Regeneration is same provider/version with manifest-backed custom preservation; switching providers is an explicit migration with reviewed diff, never overwrite silently.

## Proposed output
```text
bloom/
  config/stackfoundry.config.yaml
  config/crudforge.config.yml
  gdl/bloom.gdl
  apps/api/                    # StackFoundry backend
  apps/web/                    # CRUDForge Angular output in place
  packages/contracts/          # shared API contracts
  infrastructure/
  .stackfoundry/                  # orchestration, ownership, hashes, versions
  package.json
```
CRUDForge config's output directory and relative input paths must resolve correctly from the actual invocation cwd. The root config shown is user-facing; adapter may create staging config with resolved paths. Respect CRUDForge's native entity/module structure and filename conventions; no post-render renaming without a validated migration. Optional Fuse templates only if licensed.

## Acceptance before release
Test pinned CLI availability and config version; verify noninteractive fresh project from each dialect, equivalent backend contracts, no native Angular files from StackFoundry in delegated mode, no nested project, generated Angular build and CRUD E2E with NestJS/PostgreSQL, authorization, numeric/date serialization, pagination/filter/sort, route wiring, regeneration with custom edits, rollback on provider failure, and plugin absence on API/React/Next.js. Use fake runner for unit tests and a real pinned CLI in integration CI. Phase 0 tests only delegation selection, output root and ownership.
