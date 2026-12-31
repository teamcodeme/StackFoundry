# @teamcodeme/stackfoundry-templates

Versioned templates per stack. A template is a pure function: a view model in, file text out. No file system
access, no I/O; the generator decides paths and ownership, the writer decides what reaches the disk.

`src/nest/` (NestJS + Fastify + TypeORM + PostgreSQL), grouped by the part of the generated project it renders:

| Folder | Renders |
|---|---|
| `model.ts` | the view model contract built by `@teamcodeme/stackfoundry-generator-nest` |
| `api/` | bootstrap, config, common (errors, query parsing, request context), database, migrations, health, tooling |
| `security/` | guards, token verification, policies, decorators, and the project's `security/` folder |
| `audit/` | append-only audit log |
| `entity/` | per-entity model, DTOs, repository, service, controller, mapper, validator, constants, module, unit spec |
| `contracts/` | OpenAPI and TypeScript contracts in `packages/contracts` |
| `project/` | root files, Docker Compose, docs |
| `disaster-recovery/` | backup, restore and drill scripts, backup policy, DR plan and runbooks |
| `ci/` | generated GitHub workflows |
| `tests/` | generated contract, security and disaster recovery tests |
| `shared/` | formatting helpers and merge-zone markers |

`conformance/` holds the suites that a service in any language must pass
([ADR 0063](../../../docs/adr/0063-backend-conformance.md)): plain Node programs that are copied as they are into
`tests/conformance/` of a generated project. The build embeds them (`embed-conformance.mjs`); `src/conformance/` renders the
model and the contract they read.
