# StackFoundry CLI

```text
stackfoundry init     [dir] [--name name] [--frontend angular|react|nextjs] [--auth jwt|keycloak|oidc]
                      [--tenancy single|shared|schema|database]
stackfoundry validate [schema...] [--config file | --no-config] [--format human|json]
stackfoundry inspect  [schema...] [--config file | --no-config] [--format json|human] [--canonical]
stackfoundry convert  <schema...> --to jdl|gdl [--out file] [--allow-loss]
stackfoundry generate [schema...] [--config file] [--out dir] [--dry-run] [--force] [--format human|json]
                      [--rename Old=New | Entity.old=new]... [--approve id|kind|destructive|breaking-api]... [--diff]
stackfoundry plan     [same options as generate] [--save plan.json]
stackfoundry apply    [same options as generate] [--plan plan.json]
stackfoundry reset    <file|folder/>... [--config file] [--dry-run] [--approve ...] [--diff]
stackfoundry --help | --version
```

Exit codes: **0** success (warnings allowed), **1** the schema or config has errors (or `generate` found conflicts),
**2** usage error.

## init

Starts a project in a new or empty folder (a `.git` folder, `README.md` and `LICENSE` may already be there). It writes
`config/stackfoundry.config.yaml` and `schema/model.jdl` with one sample entity, so `stackfoundry plan` and `apply`
work right away. The config has the high-security defaults and a standard disaster recovery tier. The project name
defaults to the folder name and must be kebab-case. Without `--frontend` the project is API only. `init` never
overwrites: a folder that already has a config, or has other files, is refused with exit code 1.

## generate

Writes a NestJS, Go or Java API project ([how it works](../architecture/nest-generator.md), [the Go backend](../adr/0078-native-go-backend.md), [the Java backend](../adr/0100-native-java-backend.md)). Needs a project config; the project
root is the folder above `config/` when the config lives there, otherwise the config's folder, or `--out dir`.
Generation runs only when every capability the schema and config need is supported (see `validate`).

- `*.generated.*` files and `tests/generated/` are rewritten; your files are created once and never touched;
  shared files keep their `stackfoundry-custom-start/end <id>` zones; `package.json` keeps keys you add.
- If you edited a generated file (or a shared file outside its zones), nothing is written and the files are listed.
  Move the change into a custom file or zone, or pass `--force` (your own files are still never touched).
- `--dry-run` prints the plan without writing; `--format json` prints every planned write and conflict.
- Regenerating an unchanged schema writes nothing ("Nothing changed.").

## plan and apply (P3)

Regeneration is planned ([smart regeneration](../architecture/regeneration.md)). `plan` shows what `generate`
would do: file writes (shared files 3-way merged with your edits), the database migration planned from the schema
diff with each step's safety class, API contract changes and security/DR changes, and what blocks the plan.
`plan --save plan.json` keeps it; `apply --plan plan.json` applies it only if nothing changed since.

- `--approve <id>` (or a kind such as `drop-column`, or `destructive` / `breaking-api` for a whole group) is needed
  for destructive migration steps and breaking API changes. Approvals go to `.stackfoundry/changelog/`.
- `--rename Old=New`, `--rename Entity.old=new` declare renames, so data is kept (`ALTER … RENAME`).
- A change that weakens security or disaster recovery is refused unless the config sets
  `security.acceptReducedSecurity: true`.
- `--diff` shows the conflicting lines of shared files.
- `plan` exits 1 when conflicts or errors block it (missing approvals alone exit 0); `apply` exits 1 whenever the
  plan is blocked or stale.
- New migrations are immutable files in `apps/api/src/database/migrations/`; apply them with
  `disaster-recovery/migrations/safe-migrate.generated.sh` (verified backup first).
Diagnostics go to stderr as `file:line:col severity CODE: message`; results go to stdout. Codes are listed in
[ir.md](../language/ir.md#diagnostics).

## reset (P5)

`stackfoundry reset <file|folder/>...` puts the named files back exactly as the generator writes them now, like
go-duck's `--reset`:

- generated and shared files lose your edits, merge zones included;
- your own (scaffolded) files go back to their scaffold;
- your versions are saved under `.stackfoundry/backups/<n>/` first, and the changelog lists them.

Everything else regenerates as usual, so an edit elsewhere still blocks it and pending migrations or approvals are
not skipped. Migrations (immutable) and `.stackfoundry/` are never reset. A path that StackFoundry does not generate,
or that is outside the project, is a usage error (exit 2). `--dry-run` shows the plan without writing.

## Schemas

Arguments are `.jdl`/`.gdl` files or directories (searched recursively, hidden folders and `node_modules` skipped,
sorted by path). Files may mix dialects and reference each other. Without arguments, the `schema` list from the
project config is used, relative to the config file.

## Project config

The CLI looks for `stackfoundry.config.yaml`, `stackfoundry.config.yml` or `stackfoundry.config.json` in the current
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
  language: golang               # nodejs | golang | java | python
  framework: gin-kratos          # nestjs | gin-kratos | gin | spring-boot | fastapi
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
  search: elasticsearch          # @Searchable entities: queue-table indexing + GET /<resource>/search (ADR 0034)
  cache: redis
  messaging: nats                # nats (outbox + JetStream + SSE, ADR 0031; tenancy single/shared) | mqtt | kafka
api: { rest: true, graphql: false, grpc: false, messagepack: false }   # graphql: read-only POST /api/graphql (ADR 0036); grpc: read-only listener (ADR 0037); messagepack: next to JSON (ADR 0075)
ai: { provider: anthropic }      # off by default; anthropic | openai-compatible: questions in plain language, POST /api/ask (ADR 0076)
offline: { entities: all }       # off by default; all | [Customer, ...]: clients that work without a connection, GET /api/sync (ADR 0077); tenancy single/shared
observability: { metrics: true, tracing: false } # metrics (default true): Prometheus on METRICS_PORT + alerts (ADR 0032);
                                                 # tracing (default false): OpenTelemetry over OTLP/HTTP (ADR 0033)
deployment: { docker: true, kubernetes: false }
gateway:                         # topologies only
  management: true               # default false; APIs, copies, clients and blocks at runtime (ADR 0059); needs auth.mode keycloak
  exclude: [PurchaseOrder]       # entities no API made at runtime may read
security:                        # high security is the default for every generated app
  level: high                    # high (default) | standard (needs acceptReducedSecurity: true)
  encryptionAtRest: true         # default true; false only with standard + acceptance
  auditLog: true                 # default true
  rateLimiting: true             # default true
  secrets: { provider: vault }   # env (default) | kubernetes | vault | aws-secrets-manager | gcp-secret-manager | azure-key-vault
  cors: { origins: [https://app.example.com] }   # explicit http(s) origins, no wildcard
disasterRecovery:                # always on; cannot be disabled
  tier: standard                 # critical (RPO 5m/RTO 30m) | standard (1h/4h, default) | basic (24h/24h)
  rpo: 30m                       # optional; may only tighten the tier
  backups: { retentionDays: 30, pointInTimeRecovery: true, offsite: true, immutable: true }  # always encrypted
  restoreDrill: monthly          # weekly | monthly (default) | quarterly
  standby: none                  # none | warm | hot; critical needs warm or hot
```

Security and DR rules (`NK5002`): under `level: high` no control may be turned off, Kubernetes deployments may not
use `env` secrets, and backups must be offsite and immutable. Lowering anything needs `level: standard` plus
`acceptReducedSecurity: true`. RPO/RTO overrides cannot be looser than the tier, and the critical tier needs a
standby and point-in-time recovery. `inspect` prints the effective security level and recovery targets. Details:
[security and disaster recovery](../architecture/security-and-disaster-recovery.md).

## Capability checks

Every capability the schema and config need (field types, entity features, relationship kinds, auth and tenancy
modes, integrations, API styles) is looked up in the registry for the selected backend and frontend provider and
version:

- `unsupported`: the provider cannot do it (for example JHipster has no JSON fields or multi-tenancy; go-duck only
  isolates tenants by database and does not issue its own JWTs). Error `NK5101`.
- `not-applicable`: the setting means nothing for that provider (for example `dto` on NestJS). Warning `NK5104`.
- `planned`: StackFoundry will provide it, in the roadmap phase shown by `inspect --format human`.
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
even with StackFoundry extensions, are errors `NK6001` and nothing is written; `--allow-loss` turns them into warnings
and leaves them out. Constructs written with a StackFoundry extension (for example `@Audited` in JDL) produce one
`NK6002` warning each, because JHipster or go-duck will not read them. `--out` refuses to overwrite an input file.
Converting the equivalence fixtures in either direction gives back the same canonical IR (tested).
