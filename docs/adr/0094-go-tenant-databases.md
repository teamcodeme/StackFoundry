# ADR 0094: Databases for tenants in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0023](0023-database-per-tenant.md), [0058](0058-hybrid-tenancy.md), [0093](0093-go-schema-per-tenant.md)

## Context

NestJS services can give every tenant a PostgreSQL database (`tenancy.mode: database`), or keep most tenants in shared tables and give
only some a database (`hybrid`). Go services had shared tables and a schema for each tenant.

## Decision

1. **The databases are those of ADR 0023 and 0058**: the same names, register, table of migrations, lock and rights. A project can change
   between a NestJS and a Go service without moving data.
2. **`service.Definition.Tenancy` names the mode, and only `database` knows what it means.** A transaction of a tenant begins in the
   database where its records are. Work for all tenants, such as the register, stays in the shared database.
3. **Connections to databases of tenants are few and counted.** Each has a small pool (`TENANT_DATABASE_POOL_SIZE`), and the least used
   pool closes when there are more than `TENANT_DATABASE_CACHE`. A pool that a request uses is never closed under it.
4. **One program does it all.** `api migrate` changes the shared database and then every tenant. `api tenants` has `status`, `migrate`,
   `provision`, `watch` and `move`. The service itself runs as a role that can make nothing; the owner runs these commands.
5. **A migration file says what runs in every database of a tenant**, with the line `-- in every tenant database:`. Each database is
   changed in one transaction of its own. A database that failed is tried again by the same command, and the others go on.
6. **A tenant whose database is not ready is not served**: 503 while it is moved or behind, and it cannot be made active before its
   database is there. The API contract now names this 503, for every language.
7. **A move keeps every record in its old place until the switch**: hold, wait for open transactions, copy, count, switch. It can be
   finished or called off after a crash. A schema whose tables point at each other in a circle cannot move tenants, as in NestJS.
8. **Each language names its own command**, in the recovery scripts, runbooks, Compose, Helm and CI. The chart has it in `values.yaml`
   (`tenantsCommand`), so one chart serves every language.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller names another tenant | The register and the membership decide, as in ADR 0079 |
| Tampering | A header becomes the name of a database | The name comes from an id that was found in the register |
| Tampering | A write lands behind the copy of a move | The tenant is held first, and open transactions end before the copy |
| Repudiation | Nobody knows who moved a tenant | The audit log has the start, the result and a move that was called off |
| Information disclosure | Another role connects to the database of a tenant | `CONNECT` is taken from everybody and given to the role of the service |
| Information disclosure | The platform API shows where a tenant is | Names of databases are never in an answer |
| Information disclosure | A dedicated tenant's rows are read without a tenant | In hybrid mode row-level security is forced there too |
| Denial of service | Many tenants use up the connections of the server | The pools are small and limited, and idle ones close |
| Elevation of privilege | The service makes or drops databases | Its role has no `CREATEDB` and owns nothing |

As in ADR 0023, one role of the service can reach the database of every tenant.

## Disaster recovery

The backup, restore and export scripts are those of ADR 0023 and 0058. A backup holds the shared database and the database of every
tenant. One tenant is restored to the place where it is today, also when it moved after the backup. Taking a schema change back begins
with the databases of tenants. `api migrate --status` counts databases that are behind as pending, so the safe migration script takes a
backup before it brings them up to date.

## Not covered

- What NestJS does not offer in these modes either: search, GraphQL, gRPC, messaging, offline clients and documents.
- Reads and broadcasts across tenants (`tenancy.federation`).
- `tenants revert` as a command of its own: `api migrate --revert n` takes back both.

## Testing

The runtime tests its pools, provisioning, migrations, moves, crashes and refusals against PostgreSQL. The CI job `generated-go` runs
`go-db-store` and `go-hybrid-store` through the conformance suites, the checks in PostgreSQL (`tenant-databases.test.ts`,
`tenant-placement.test.ts`, `row-level-security.test.ts`), the recovery drills, and a schema change that must reach the database of a
tenant that was there before. The Kubernetes job deploys `go-hybrid-store` and moves a tenant both ways in the cluster.
