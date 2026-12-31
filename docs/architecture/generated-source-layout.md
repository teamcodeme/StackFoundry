# StackFoundry generated application layout

Status: accepted. Two pure path planners in `packages/core/generator-core` implement it and are tested:
`planProjectLayout(selection)` for the project skeleton (layout `stackfoundry-project-v1`, ADR 0014) and
`planEntityLayout(domain, entity, selection)` for per-entity code (layout `feature-based-v1`, ADR 0003). No files are
written yet; renderers arrive from P2.

## Reference: CRUDForge CLI

The layout follows [CRUDForge CLI](https://github.com/teamcodeme/crudforge-cli) (1.0.4, commit `beb9b39`), adapted to
every StackFoundry stack. StackFoundry adapts its responsibilities and conventions; it does not copy source code or
Angular templates.

| CRUDForge | StackFoundry generated project |
|---|---|
| `config/crudforge.config.yml` + `gdl/` created by `init` | `config/stackfoundry.config.yaml` + `jdl/` and/or `gdl/` |
| App generated into the same folder, no nested project | Same: one project root, regeneration never nests |
| `micro-functions/<service>/entities/<entity>/`, `enum/` per service | `apps/api/src/modules/<domain>/entities/<entity>/`; P5 microservices under `services/<service>/` |
| `entities/<entity>/{service,components/{presentation,forms,interaction}}` | Same responsibility folders in `apps/web/…/entities/<entity>/` (all frontends) |
| `.crudforge/{changelog,baselines,logs}` | `.stackfoundry/{manifest.json,snapshots,baselines,changelog,logs}` |
| `// cforge-custom-code-start` … `-end`, `// cforge-routes-start` … `-end` | `stackfoundry-custom-start` … `-end`, `stackfoundry-routes-start` … `-end` |
| `tests/generated/` vs `tests/custom/` | Same |
| — | `tests/conformance/`: the suites that a service in any language passes ([ADR 0063](../adr/0063-backend-conformance.md)) |
| `--allow-destructive` | Destructive changes need explicit approval (P3) |

## Project layout (`stackfoundry-project-v1`)

```text
my-app/
├── config/
│   ├── stackfoundry.config.yaml          custom    the one blueprint config
│   └── crudforge.config.yml              shared    only for Angular via CRUDForge
├── jdl/  gdl/                            custom    schema inputs (either or both)
├── apps/
│   ├── api/                              backend, framework-native (see per-stack table)
│   └── web/                              frontend, fullstack only
├── services/<service>/                   P5 microservices: each one laid out like apps/api for its stack
├── packages/contracts/
│   ├── openapi/openapi.generated.yaml    generated shared API contract
│   ├── postman/{collection,environment}.generated.json   the same requests for Postman and Newman (ADR 0074)
│   └── src/<domain>/…contract.generated.ts
├── infrastructure/
│   ├── docker/compose.generated.yaml     generated (compose.override.yaml is custom)
│   └── kubernetes/  terraform/           P5
├── security/                             high security by default (ADR 0013)
│   ├── SECURITY.md                       shared    contacts and disclosure in a custom zone
│   ├── baseline.generated.yaml           generated resolved security config: TLS, CORS, headers, rate limits, secrets
│   ├── policies/access-policies.generated.yaml   endpoint/row/field policies from the IR
│   ├── policies/custom/                  custom    policy extensions
│   ├── threat-model.md                   custom    scaffolded once
│   └── runbooks/{key-rotation,incident-response}.md          shared
├── disaster-recovery/                    always present, cannot be disabled (ADR 0013)
│   ├── dr-plan.md                        shared    tier, RPO/RTO, scope generated; owners and contacts custom
│   ├── backup/{backup-policy.generated.yaml,backup.generated.sh}
│   ├── restore/{restore-full,restore-database}.generated.sh  (+ restore-tenant when multi-tenant)
│   ├── drills/restore-drill.generated.sh scheduled restore into an isolated env, measures RPO/RTO
│   ├── migrations/{safe-migrate,rollback-migration}.generated.sh   verified backup before every migration (P3)
│   └── runbooks/{backup-verification,full-restore,region-loss,ransomware-response,incident-communication,migration-rollback}.md
├── docs/{README.md,architecture.generated.md}
├── tests/
│   ├── generated/{contract,security,disaster-recovery}/   rewritten on every run
│   └── custom/                           never touched by the generator
├── .stackfoundry/                        state: manifest.json, snapshots/, baselines/, changelog/ (commit these); backups/, logs/ (git-ignored)
├── .github/workflows/{ci,security,dr-drill}.generated.yml
├── .env.example  .gitignore  README.md   shared
```

`planProjectLayout` returns exactly these entries (plus the stack-specific ones below); `planEntityLayout` adds the
per-entity files. Tests prove the two never collide.

### Ownership conventions

| Ownership | Rule |
|---|---|
| `generated` | Name contains `.generated` (`*.generated.ts`, `Dockerfile.generated`, `*.generated.yml`) or the file is inside a generator-owned tree (`tests/generated/`). Rewritten on every run; edits are reported as conflicts, never silently lost. |
| `custom` | Scaffolded once (`main.ts`, `app.module.ts`, `*.service.ts`, `custom/`, `tests/custom/`), then developer-owned and never overwritten. |
| `shared` | Generated with `stackfoundry-custom-start` / `stackfoundry-custom-end` zones (`README.md`, `dr-plan.md`, runbooks, route registration with `stackfoundry-routes-start` / `-end`, `package.json`). Regeneration rewrites outside the zones and keeps inside them through the 3-way merge (P3). |
| `external-provider` | A delegated tool (CRUDForge, GO-DUCK, JHipster) owns the whole tree; StackFoundry plans no files inside it. |
| `state` | `.stackfoundry/` bookkeeping: manifest, snapshots (IR, schema, API contract, security posture, migration history), 3-way merge baselines, changelog of applied plans ([smart regeneration](regeneration.md)). |

The suffix is a convention, not proof: ownership is recorded per file in `.stackfoundry/manifest.json` with hashes.

### Security and disaster recovery in every project

`security/`, `disaster-recovery/`, `tests/generated/{security,disaster-recovery}/` and the `security` and `dr-drill`
workflows are planned for every selection, including external providers, because StackFoundry wraps their output
with its own hardening and backup layer. A test fails if any selection lacks them. Runbooks live next to what they
operate: security runbooks in `security/runbooks/`, recovery runbooks in `disaster-recovery/runbooks/`.

### Backend per stack

| Profile | `apps/api` layout | Planner today |
|---|---|---|
| NestJS (native) | `src/{main.ts, app.module(.generated).ts, config/, security/, audit/, database/{data-source,migrations}/, health/, common/, modules/<domain>/entities/<entity>/}`, `Dockerfile.generated` | Full project and entity paths |
| Go Gin (native) | `cmd/api/main.go`, `internal/{app,security,contract,enums,database/migrations}/`, `internal/platform/` (the runtime), `internal/modules/<domain>/<entity>/`, `go.mod`, `Dockerfile.generated` | Full project and entity paths ([ADR 0078](../adr/0078-native-go-backend.md)) |
| Java Spring Boot (native) | `src/main/java/<name>/api/{Application.java,app,security,enums,modules/<domain>/<entity>}/`, `src/{main,test}/java/<name>/api/platform/` (the runtime), `src/main/resources/{contract,db/migrations}/`, `pom.xml`, `Dockerfile.generated` | Full project and entity paths ([ADR 0100](../adr/0100-native-java-backend.md)). A Java file must have the name of its class, so its first line, not its name, says whether it is generated |
| Python FastAPI (native) | `app/{main.py,core,security,audit,db,modules/<domain>/<entity>}/`, `migrations/`, `tests/` | Reserved |
| GO-DUCK, JHipster (external) | The provider's native tree | `apps/api/` as one `external-provider` entry |

Every stack keeps the same project root, `packages/contracts`, `security/`, `disaster-recovery/` and `tests/`
around `apps/api`, so moving between stacks never moves the security or DR artifacts.

### Frontend per stack

| Target | App shell planned by `planProjectLayout` |
|---|---|
| Angular (native) | `apps/web/src/app/app.routes.ts` (routes zone), `core/auth/auth.interceptor.generated.ts`, `core/security/csp.generated.ts`, `shared/` |
| React + Vite | `apps/web/src/app/routes.tsx` (routes zone), `core/auth/auth-client.generated.ts`, `core/security/csp.generated.ts`, `shared/` |
| Next.js | `apps/web/src/app/layout.tsx` (custom), `src/middleware.generated.ts` (auth + CSP), `core/auth/`, `shared/` |
| Angular via CRUDForge | `config/crudforge.config.yml` (shared) and `apps/web/` owned by CRUDForge |

All native frontends also get `apps/web/package.json` (shared) and `apps/web/Dockerfile.generated`.

### Microservices (P5)

Each service becomes `services/<service>/`, a complete generated project for its own stack (its own `apps/api`,
contracts, database, security baseline and disaster recovery, since each service owns its database; ADR 0028). The
root holds the gateway (`apps/gateway/`), the edge network compose file, `docs/topology.generated.md` and every
service's workflows (`.github/workflows/<service>-*`). This mirrors CRUDForge's one-folder-per-service
`input.sources[]` model.

### Kubernetes (P5)

With `deployment.kubernetes: true` (ADR 0029) a project gets, at its root (a gateway topology: once, for every
service):

```text
deploy/
  helm/<project>/            generated tree: Chart.yaml, values.yaml, templates/ (keep your values outside it)
  kubernetes/namespace.generated.yaml   Pod Security "restricted", enforced
  kind/                      kind-config, throwaway test databases, up.generated.sh (deploy and check)
.github/workflows/kubernetes.generated.yml
docs/kubernetes.generated.md
```

## Entity layout: NestJS backend (`feature-based-v1`)
```text
apps/api/src/
  modules/
    finance/
      finance.module.ts
      entities/
        invoice/
          models/
          dto/
          repositories/
          services/
          controllers/
          mappers/
          validators/
          constants/
          testing/
          invoice.module.generated.ts
          invoice.module.ts
  common/
  config/
  security/
  database/
  migrations/
  app.module.ts
  main.ts
```
Domain modules own entity-specific code; shared infrastructure lives in common/security/database. Migrations are centralized with deterministic order. DTOs distinct from database entities. Generated files use *.generated.ts; handwritten extension files use normal names and are scaffolded only once. Module wiring must compose extensions and avoid duplicate route registration. Domains default to an explicit domain or 'core'; normalized names are kebab-case, classes PascalCase. Relations across domains reference public contracts/module interfaces, not internal paths. Reject collisions after normalization. No global layer directories for entity-specific code.

## Entity layout: Next.js frontend example (fullstack only)

Angular and React are also selectable targets. See [frontend targets](frontend-targets.md) for their feature roots, component conventions and selection contract.
```text
apps/web/src/
  app/
    (dashboard)/
      finance/
        invoices/
          page.tsx
          new/page.tsx
          [id]/page.tsx
          [id]/edit/page.tsx
  features/
    finance/
      entities/
        invoice/
          components/
            presentation/{list,detail,card}/
            forms/{form,form-page}/
            interaction/{actions,filter}/
          models/
          services/
          hooks/
          validators/
          mappers/
          constants/
          routing/
          testing/
          custom/
  shared/
    components/
    services/
    hooks/
    models/
    utils/
```
Next.js App Router pages are thin route entrypoints, not the business logic location. Feature-level routing metadata is not a substitute for App Router. Keep custom route wrappers developer-owned or scaffold-once; generator integrates generated components through explicit imports. Route slugs require deterministic pluralization and collision validation. The Phase 0 entity path planner intentionally does not assign route wrappers, shared files, migrations or project-level config; those require later project planning. Use typed OpenAPI/client contracts, server-side authorization, and feature-scoped code. Shared infrastructure at root by default; optional per-entity shared placement and alternate layouts require future tests and explicit configuration.

## Rendered NestJS project (Phase 2)

Phase 2 renders this layout for real; see [NestJS generator](nest-generator.md) for the full tree. Differences from the
example above: migrations live in `apps/api/src/database/migrations/`, enums in
`apps/api/src/modules/<domain>/enums/` (planned by `planEnumLayout`), and the Docker ignore file is
`apps/api/Dockerfile.generated.dockerignore` (BuildKit's per-Dockerfile ignore file). The renderer fails if it would
write a path the planners do not plan, or skip one they do.

## Ownership and compatibility
Generated artifacts use *.generated.ts/tsx and manifest ownership. Never overwrite developer-owned files, and never assume suffix alone proves ownership. Regeneration will compare hashes and prior bases, require reviewed merges for edits, and never apply destructive DB migrations implicitly. Generated layout version pinned in project config/manifest; layout change requires reviewed move/import plan. Support API-only and fullstack with exactly the same backend structure. The pure planEntityLayout(domain, entity, selection) contract validates safe portable normalized segments and produces deterministic path/ownership entries. The writer must additionally enforce root containment, symlink protections, cross-entity collision checks and atomic/recoverable writes. Future options: simple-entity, layer-based, domain-module, custom template packs; not implemented in Phase 0.

## Verification
Entity tests (`tests/core/layout.test.mjs`) cover API-only exclusion, fullstack groups, identical backend paths, deterministic output, uniqueness within one entity, custom ownership and unsafe names. Future generation tests must verify actual rendered files, imports, Nest module wiring, Angular/React/Next routes and preservation across regeneration.
Project tests (`tests/core/project-layout.test.mjs`) prove that every selection gets the security and DR artifacts, that paths are portable, unique and deterministic, that ownership follows the conventions above, that external providers own their whole tree, and that project and entity paths never collide.

## Multi-framework amendment
Fullstack requires an explicit angular, react or nextjs selection; API-only forbids frontend. Generated backend paths and contracts are invariant. Angular component templates and styles use .generated.html and .generated.scss as well as .generated.ts. See ADR 0004.

## Polyglot backend amendment
The NestJS example is the first native layout only. Other backend adapters preserve framework-native structures under apps/api; see [backend targets](backend-targets.md). Phase 0 never emits NestJS paths for a non-Node backend.
