# ADR 0102: Databases for tenants in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0023](0023-database-per-tenant.md), [0058](0058-hybrid-tenancy.md), [0094](0094-go-tenant-databases.md), [0101](0101-java-tenants.md)

## Context

NestJS and Go services can give every tenant a PostgreSQL database (`tenancy.mode: database`), or keep most tenants in shared tables and
give only some a database (`hybrid`). Java services had shared tables and a schema for each tenant.

## Decision

1. **The databases are those of ADR 0023 and 0058**: the same names, register, table of migrations, lock and rights. A database can move
   between a NestJS, a Go and a Java service. All of them also hold the same lock while they change databases of tenants.
2. **`Reach` decides where work goes.** Work that reaches a tenant runs in the database where its records are. Work for shared records and for
   the platform stays in the shared database. No code outside the package `database` asks for a place.
3. **Connections to databases of tenants are few and counted.** Each has a small pool (`TENANT_DATABASE_POOL_SIZE`), and the least used
   one closes when there are more than `TENANT_DATABASE_CACHE`. A pool that a request uses is never closed under it.
4. **A connection to the database of a tenant is checked before each use.** The server ends these connections whenever a tenant is restored,
   and a pool does not look at one that was busy a moment ago. This costs one short exchange with the server for a request. CI found the
   fault in the Go service, which now does the same.
5. **One program does it all.** `api.jar migrate` changes the shared database and then every tenant. `api.jar tenants` has `status`,
   `migrate`, `provision`, `watch` and `move`, with the answers of the Go program. The service runs as a role that can make nothing.
6. **A command prints its answer and nothing else.** Logs of libraries go to the error output, so scripts can read the answer as JSON.
7. **A command that is stopped cleans up.** Java ends a program without unwinding its work, so the program interrupts the work and waits up
   to 20 seconds. A tenant that was being moved is then back where it was. After a crash, the same command finishes the move, and a
   move to the old place calls it off, as in ADR 0058.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller names another tenant | The register and the membership decide, as in ADR 0101 |
| Tampering | A header becomes the name of a database | The name comes from an id that was found in the register |
| Tampering | A write lands behind the copy of a move | The tenant is held first, and open transactions end before the copy |
| Tampering | A table name of the schema becomes a statement | `COPY` takes no parameters, so the names come from the generated definition and are quoted |
| Repudiation | Nobody knows who moved a tenant | The audit log has the start, the result, a failure, and a move that was called off |
| Information disclosure | Another role connects to the database of a tenant | `CONNECT` is taken from everybody and given to the role of the service |
| Information disclosure | A dedicated tenant's rows are read without a tenant | In hybrid mode row-level security is forced there too |
| Denial of service | Many tenants use up the connections of the server | The pools are small and limited, and idle connections close |
| Elevation of privilege | The service makes or drops databases | Its role has no `CREATEDB` and owns nothing |

As in ADR 0023, one role of the service can reach the database of every tenant.

## Disaster recovery

The backup, restore and export scripts are those of ADR 0023 and 0058. A backup holds the shared database and the database of every
tenant. One tenant is restored to the place where it is today. `migrate --status` counts databases that are behind as pending, so the safe
migration script takes a backup before it brings them up to date.

## Not covered

- Reads and broadcasts across tenants (`tenancy.federation`).
- Kubernetes, and with it the job that moves a tenant in a cluster.

## Testing

The runtime tests its pools, provisioning, migrations, moves, interruptions and refusals against PostgreSQL. The CI job `generated-java`
runs `java-db-store` and `java-hybrid-store` through the conformance suites, the checks in PostgreSQL, the recovery drills, and a schema
change that must reach the database of a tenant that was there before.
