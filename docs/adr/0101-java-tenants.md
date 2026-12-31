# ADR 0101: Tenants in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0022](0022-schema-per-tenant.md), [0079](0079-go-shared-tenancy.md), [0093](0093-go-schema-per-tenant.md), [0100](0100-native-java-backend.md)

## Context

The first part of the Java backend had one owner of all data. NestJS and Go services can keep many tenants apart: in shared
tables with row-level security (`tenancy.mode: shared`), or in a PostgreSQL schema for each tenant (`tenancy.mode: schema`).

## Decision

1. **The database, the contract and the platform API are those of ADR 0079 and ADR 0022**: the same tables, policies, names of
   schemas and function `provision_tenant_schema`. A database can move between a NestJS, a Go and a Java service.
2. **Both modes come in one part.** `Tenancy` names the mode, and only the package `database` knows what it means. The rest of the
   runtime asks whether there are tenants. In Go the second mode came later, and showed that this is where the line belongs.
3. **Every piece of work says what it reaches**: `Reach.TENANT`, `Reach.SHARED` or `Reach.PLATFORM`. Work for a tenant without a
   selected tenant is refused before a statement runs, and the database would refuse it too.
4. **The tenant is selected for a transaction, never for a connection.** It ends with the transaction, so a connection that goes back
   to the pool carries nothing of it.
5. **A route says how it needs a tenant.** The default is one tenant. A route for global records takes any tenant or none, and the
   platform API takes none. A forgotten mark makes a route stricter, never more open.
6. **A tenant that does not exist, is suspended, or is not the caller's gets the same answer.**
7. **The service does not start with a role that can pass row-level security** (shared tables only), as in ADR 0079.
8. **The suites start any program.** They ran the Go program directly; they now use the launcher of the language (`java -jar`).
   What they write for Go did not change.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller names another tenant in the header | The header selects, the register and the membership decide |
| Tampering | A record is written into another tenant | The column takes the tenant of the transaction, and the policy checks each new row |
| Tampering | A header becomes the name of a schema | The name comes from an id that was found in the register, and is quoted |
| Repudiation | Nobody knows who made or suspended a tenant | The platform API writes the audit log; each entry has its tenant |
| Information disclosure | A connection keeps the tenant of the request before | The setting ends with the transaction. A test looks at it |
| Information disclosure | An answer shows that a tenant exists | Unknown, suspended and foreign tenants look the same |
| Denial of service | One tenant fills the database | The quota of the register is checked when a record is made |
| Elevation of privilege | An administrator of a tenant changes global records or tenants | These permissions belong to the platform role only, and roles of a membership never give them |
| Elevation of privilege | The service runs as owner or superuser | It refuses to start (shared tables). In schema mode its role owns nothing and has no `CREATE` |

With a schema for each tenant, one role of the service can reach every schema, as ADR 0022 says. Whoever needs the database itself to
refuse uses shared tables, or a database for each tenant once Java has it.

## Disaster recovery

No new store. The scripts of ADR 0022 and ADR 0079 restore and export one tenant, and the tests of a Java project run both. A migration
reaches every tenant or none, and can be taken back for all of them.

## Not covered

A database for each tenant, hybrid tenancy, and reads and broadcasts across tenants. The generator refuses them by name.

## Testing

The runtime tests two tenants in both modes, memberships, quotas and a role that is too strong, against PostgreSQL. The CI job
`generated-java` runs `java-tenant-store` and `java-schema-store` through the conformance suites, the checks in PostgreSQL, the
recovery drills, and a schema change. In the second, that change must reach a tenant that was there before.
