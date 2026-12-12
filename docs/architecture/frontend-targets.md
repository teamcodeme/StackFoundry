# StackFoundry frontend targets

Status: accepted direction; typed selection and entity path contracts implemented. No frontend is generated or installed in Phase 0.

## Targets
- api: NestJS only; omit frontend.
- fullstack + angular: Angular CLI, standalone components, Angular Router, Reactive Forms, HttpClient, Angular Material as initial template pack, RxJS/Signals.
- fullstack + react: React SPA, Vite, React Router, React Hook Form/Zod, typed API client and TanStack Query, Tailwind/shadcn UI as initial pack.
- fullstack + nextjs: Next.js App Router, React Hook Form/Zod, typed client, server-side fetching and optional TanStack Query, Tailwind/shadcn UI as initial pack.
Specific dependency versions, accessibility, template licensing and build matrices must be validated when each generator is implemented. Fuse is optional only with appropriate licensing; no Fuse sources are bundled.

## Proposed CLI and config (not executable yet)
```sh
stackfoundry init bloom --preset api
stackfoundry init bloom --preset fullstack --frontend angular
stackfoundry init bloom --preset fullstack --frontend react
stackfoundry init bloom --preset fullstack --frontend nextjs
```
```yaml
project:
  name: bloom
  mode: fullstack
  frontend: angular
  layout: feature-based-v1
backend:
  framework: nestjs
  database: postgresql
```
API-only omits frontend; fullstack requires an explicit valid frontend. One frontend per generated project in the first release. Multiple frontends against a common backend may be introduced later. Persist selection and version in the project manifest; changing target is an explicit migration, never silent regeneration into a different framework.

## Structure
All targets keep apps/api and packages/contracts identical. Frontend application root is apps/web. Angular uses src/app/features; React and Next.js use src/features. Each entity preserves components/presentation/{list,detail,card}, components/forms/{form,form-page}, components/interaction/{actions,filter}, models, services, validators, mappers, constants, routing, testing and custom. Angular uses component TS/HTML/SCSS triples and form services. React and Next.js use TSX components and hooks. Angular Router and React Router use feature route definitions; Next.js uses thin App Router pages with route metadata in the feature. Project-level app scaffolding and route wrappers are planned, not implemented by the Phase 0 path planner.

## Generator extension
packages/generator-angular, packages/generator-react and packages/generator-next implement separate frontend targets over one canonical IR and typed API contracts. Do not embed framework conditionals in the DSL parser. A later registry selects the appropriate target and capability validation. Do not duplicate backend logic in any UI. Use server-side enforcement and avoid relying on client route guards for security.

## Acceptance
For each target, build generated apps, test CRUD list/detail/create/edit, routing, validation, permissions, API-only isolation and safe regeneration. Prove JDL/GDL produce equivalent frontend and backend outputs for equivalent schemas. Phase 0 tests only path contracts and selection validation; actual source rendering, route registration, compile and browser E2E are future milestones.

## Angular provider amendment
Angular may use native or CRUDForge CLI via ADR 0005. See [integration contract](crudforge-integration.md). Delegated mode excludes native Angular paths; CRUDForge reports its own generated files. Fullstack orchestration is planned.

## Polyglot backend amendment
Frontend choices are independent of backend language; the common API profile is required. See [backend targets](backend-targets.md). Native/external provider compatibility must be tested before generation.
