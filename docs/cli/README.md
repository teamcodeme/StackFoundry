# Stackestra CLI

```text
stackestra validate [schema...] [--config file | --no-config] [--format human|json]
stackestra inspect  [schema...] [--config file | --no-config] [--format json|human] [--canonical]
stackestra convert  <schema...> --to jdl|gdl [--out file] [--allow-loss]
stackestra --help | --version
```

Exit codes: **0** success (warnings allowed), **1** the schema or config has errors, **2** usage error.
Diagnostics go to stderr as `file:line:col severity CODE: message`; results go to stdout. Codes are listed in
[ir.md](../language/ir.md#diagnostics).

## Schemas

Arguments are `.jdl`/`.gdl` files or directories (searched recursively, hidden folders and `node_modules` skipped,
sorted by path). Files may mix dialects and reference each other. Without arguments, the `schema` list from the
project config is used, relative to the config file.

## Project config

The CLI looks for `stackestra.config.yaml`, `stackestra.config.yml` or `stackestra.config.json` in the current
directory (or `--config file`). When a config is present, `validate` and `inspect` also check the schema against the
selected providers. Unknown keys are errors. Secrets never go in this file.

```yaml
configVersion: 1                 # required
project:
  name: dealership               # required, kebab-case
  description: Car dealership platform
schema: [domain]                 # default [domain]
mode: api                        # api (default) | fullstack
backend:                         # default nodejs/nestjs/native
  language: golang               # nodejs | golang | java | python | php
  framework: gin-kratos          # nestjs | gin-kratos | gin | spring-boot | fastapi | laravel
  provider: go-duck              # native | go-duck | jhipster
  version: 2.23.x                # external providers only; must be in the capability registry
frontend:                        # required for fullstack, forbidden for api
  framework: angular             # angular | react | nextjs
  provider: crudforge            # native (default) | crudforge (Angular only)
auth:
  mode: keycloak                 # jwt (default) | keycloak | oidc | local
tenancy:
  mode: database                 # single (default) | shared | schema | database | hybrid
  federation: true               # default false; needs a multi-tenant mode
persistence:
  relational: postgresql         # default
  document: mongodb              # needed by @Document entities
integrations:
  search: elasticsearch          # needed by @Searchable entities
  cache: redis
  messaging: nats                # nats | mqtt | kafka
api: { rest: true, graphql: false, grpc: false }
deployment: { docker: true, kubernetes: false }
```

## Capability checks

Every capability the schema and config need (field types, entity features, relationship kinds, auth and tenancy
modes, integrations, API styles) is looked up in the registry for the selected backend and frontend provider and
version:

- `unsupported`: the provider cannot do it (for example JHipster has no JSON fields or multi-tenancy; go-duck only
  isolates tenants by database and does not issue its own JWTs). Error `NK5101`.
- `not-applicable`: the setting means nothing for that provider (for example `dto` on NestJS). Warning `NK5104`.
- `planned`: Stackestra will provide it, in the roadmap phase shown by `inspect --format human`.
- `supported`: only once a generator for it exists and is tested. Nothing is `supported` in Phase 1, so
  `generationReady` is always `false` for now.

The schema must also match the config: `@Document` needs `persistence.document`, `@Searchable` needs
`integrations.search`, `@Federated` needs `tenancy.federation`, `@tenancy(...)` needs a multi-tenant mode (`NK5103`).

## validate

Human output prints a one-line summary on success. `--format json` prints
`{ ok, files, diagnostics, summary?, generationReady? }` and still exits 1 on errors.

## inspect

Prints `{ ir, capabilities }` as JSON (`capabilities` is `null` without a config). `--canonical` removes spans and
sources (the form used for equivalence tests). `--format human` prints entities, fields, enums, relationships and
each capability with its status and phase.

## convert

Writes the schema in the other (or the same) dialect, to stdout or `--out`. Constructs the target cannot express,
even with Stackestra extensions, are errors `NK6001` and nothing is written; `--allow-loss` turns them into warnings
and leaves them out. Constructs written with a Stackestra extension (for example `@Audited` in JDL) produce one
`NK6002` warning each, because JHipster or go-duck will not read them. `--out` refuses to overwrite an input file.
Converting the equivalence fixtures in either direction gives back the same canonical IR (tested).
