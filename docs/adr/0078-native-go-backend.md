# ADR 0078: The native Go backend, part 1

- Status: Accepted (Diya chose "NestJS, Go, Java, Python", 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0060](0060-v1-backend-languages.md), [ADR 0063](0063-backend-conformance.md)

## Context

Go is the second backend language of v1.0. A Go service must do what the NestJS service does: the same API contract, tables,
settings, security and recovery. The NestJS generator writes most behaviour into every project as code for each entity.
Doing that again for each language would give four copies of every rule, which then drift apart.

## Decision

1. **`backend: { language: golang, framework: gin, provider: native }` generates a Go service.** The contract, SDK, Postman
   collection, conformance suites, SQL, backups, runbooks and pipelines come from the same templates as for NestJS.
2. **One generator core, one `Backend` for each language.** `generateWith(backend, …)` builds the model, plans migrations
   and renders the shared files. A backend adds its commands, its own files and the form of a migration file. Java and Python
   will be two more backends, not two more generators.
3. **A runtime plus descriptions, instead of code for each entity.** `packages/generators/go/runtime` is a normal Go module
   with tests. It is copied into each project as `apps/api/internal/platform/`, so the project depends on nothing of ours and
   its owner can read all of it. For each entity only a type and a description are generated.
4. **Your own rules are typed Go.** `<entity>.go` is written once and is yours: `BeforeSave`, `BeforeDelete` and
   `AfterCommit` get the generated type. Your own routes and policies have files too, which regeneration never overwrites.
5. **Few, known libraries:** Gin for routes, pgx for PostgreSQL, golang-jwt with keyfunc for tokens, the Prometheus client.
   No ORM: the statements are few, fixed in form, and always have bound values.
6. **A migration is one `.sql` file** with an `-- up` and a `-- down` part, built into the program. The table of applied
   migrations is that of the NestJS backend. `api migrate`, `--status` and `--revert n` replace the TypeORM commands.
7. **What Go cannot do yet is refused by name.** Part 1 has REST with every record tool and report, one tenant, sign-in with
   a shared secret, Keycloak or OIDC, access policies, metrics, logs, status, and recovery. Tenancy, messaging, search, file
   storage, cache, GraphQL, gRPC, jobs, metering, tracing, runtime access rules, Kubernetes, Cloud Run, MongoDB, questions,
   offline clients, MessagePack, topologies and full-stack projects stop the generator with a message until they are built.
8. **Patterns of the schema are JavaScript.** They are translated for Go's engine with the same meaning, and refused when
   that is impossible (look-around, back-references). Go's engine takes linear time, so no pattern can stall the service.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A token with algorithm `none`, or signed with the public key as a shared secret | The algorithms are fixed by the settings; issuer, audience, expiry and subject are required |
| Spoofing | A caller writes its own `X-Forwarded-For` | Only the addresses added by the trusted number of proxies count |
| Tampering | SQL in a value or a name | Values are bound; names come only from the schema and are quoted; filters and sorting use an allow-list |
| Tampering | A body sets the owner, version or id | Unknown properties are refused, names are compared exactly |
| Repudiation | A change without a trace | Changes and refused access go to `audit_log`, also when the caller has gone |
| Information disclosure | Errors, logs or exports show too much | A 5xx has a title only; tokens and passwords are removed from logs; hidden fields are left out of exports and look unknown in filters |
| Information disclosure | A formula in an export runs in a spreadsheet | Such text gets a leading apostrophe in CSV, and is inline text in XLSX |
| Denial of service | Large bodies, slow callers, long statements | Limits on body, headers, page and list sizes; read and write deadlines; statement timeout; a request limit for each client and route; at most 4 exports at once |
| Elevation of privilege | A route without a check | A route needs a token unless it is marked open, and an extension cannot open a permission to everyone |

The image is distroless, has no shell, runs as user 65532 and works with a read-only file system.

## Disaster recovery

No new store. The scripts, runbooks and drills are the shared ones. The rollback test runs `api migrate --revert`, and every
migration goes through a backup that was verified by a restore.

## Consequences

- Moving the generator core changed nothing in NestJS projects except one fix: the contract offered the display text of an
  enum value in `bulk-transition`, which the service refuses. It now names the value itself.
- Node is still needed in a Go project to run the contract checks and the test suites, not to run the service.
- A project cannot change its backend language in place: the migrations have another form. The generator says so.

## Testing

The CI job `generated-go` generates `go-store`, the schema of `demo-store`, and runs formatting, vet, staticcheck, the unit
tests with the race detector, `govulncheck`, the conformance suites as a role that owns nothing, the container image, the
recovery drills, and a schema change with its migration. The same contract and the same suites as for NestJS are used,
which a test compares file by file.
