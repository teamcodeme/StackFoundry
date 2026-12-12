# StackFoundry generated source layout — feature-based-v1

Status: accepted layout direction; pure entity path planner implemented in Phase 0. No files are generated yet. This supersedes the output tree in the historical generator-rebuild proposal. The generator repository monorepo is unchanged.

## Reference
CRUDForge's existing Fuse generator groups model, service, form, form-page, detail, card, filter, actions, list and routes under entities/<entity>. Reference: https://github.com/MS-Official/CRUDForge-AI/blob/main/src/utils/fuseGenerator.ts. Its prior feature-based design groups components into presentation/forms/interaction and uses services/models/routing/validators/mappers/constants/testing. Adapt these responsibilities to NestJS, Angular, React and Next.js; do not copy source code or Angular templates. The latest standalone CRUDForge CLI source was not located in the accessible repositories, so this is a compatible design adaptation, not a byte-identical copy.

## Project root
```text
my-app/
  config/stackfoundry.config.yaml
  jdl/
  gdl/
  apps/api/
  apps/web/                         # only fullstack
  packages/contracts/
  infrastructure/
  docs/
  tests/
  .stackfoundry/
  .github/workflows/
  .env.example
  package.json
  README.md
```
Init creates one project directory. Configuration, JDL/GDL inputs and generation output are project-relative. Regeneration targets that existing root, never creates a duplicate nested project. Separate input directories are optional if unused. Detect dialect from extension unless explicitly overridden. Mixing dialect files in one application requires deterministic linking and conflict detection in Phase 1+; do not silently duplicate entities.

## Backend (default feature-based layout)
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

## Next.js frontend example (fullstack only)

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

## Ownership and compatibility
Generated artifacts use *.generated.ts/tsx and manifest ownership. Never overwrite developer-owned files, and never assume suffix alone proves ownership. Regeneration will compare hashes and prior bases, require reviewed merges for edits, and never apply destructive DB migrations implicitly. Generated layout version pinned in project config/manifest; layout change requires reviewed move/import plan. Support API-only and fullstack with exactly the same backend structure. The pure planEntityLayout(domain, entity, selection) contract validates safe portable normalized segments and produces deterministic path/ownership entries. The writer must additionally enforce root containment, symlink protections, cross-entity collision checks and atomic/recoverable writes. Future options: simple-entity, layer-based, domain-module, custom template packs; not implemented in Phase 0.

## Verification
Tests cover API-only exclusion, fullstack groups, identical backend paths, deterministic output, uniqueness within one entity, custom ownership and unsafe names. Future generation tests must verify actual rendered files, imports, Nest module wiring, Angular/React/Next routes and preservation across regeneration.

## Multi-framework amendment
Fullstack requires an explicit angular, react or nextjs selection; API-only forbids frontend. Generated backend paths and contracts are invariant. Angular component templates and styles use .generated.html and .generated.scss as well as .generated.ts. See ADR 0004.

## Polyglot backend amendment
The NestJS example is the first native layout only. Other backend adapters preserve framework-native structures under apps/api; see [backend targets](backend-targets.md). Phase 0 never emits NestJS paths for a non-Node backend.
