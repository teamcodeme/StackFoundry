# @teamcodeme/stackfoundry-generator-nest

Native NestJS reference backend (Phase 2). Pure: `generateNest(ir, config, { generatorVersion })` returns the files of
a `stackfoundry-project-v1` project with their ownership; the CLI's writer decides what reaches the disk.

| Folder | Job |
|---|---|
| `src/model/` | IR + config -> view model: names, field types, relationships, examples, security and DR settings |
| `src/render/` | view model -> files via `@teamcodeme/stackfoundry-templates`; every path is checked against the layout planners |
| `src/dependencies/` | `package.json` dependencies derived from what the rendered code imports, pinned by the version catalog |

Generated stack: NestJS 12 (ESM) + Fastify 5, TypeORM 1.1, PostgreSQL 17, `jose` for JWT/Keycloak/OIDC verification,
`node:test` for generated tests. Security baseline and disaster recovery plan are always generated (ADR 0013).
Design: [ADR 0015](../../../docs/adr/0015-phase-2-nest-generator.md).
