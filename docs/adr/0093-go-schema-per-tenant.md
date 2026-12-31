# ADR 0093: A schema for each tenant in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0022](0022-schema-per-tenant.md), [0079](0079-go-shared-tenancy.md)

## Context

With `tenancy.mode: schema`, every tenant has its tables in a PostgreSQL schema of its own. NestJS services have this. Go services had
one owner, or tenants that share tables.

## Decision

1. **The database is that of ADR 0022**: the same tables, the same names of schemas, and the function `provision_tenant_schema`. A
   database can move between a NestJS and a Go service.
2. **`service.Definition.Tenancy` names the mode.** Only `database` knows what it means: `DB.Select` makes a transaction see one tenant,
   through `app.tenant_id` or through `search_path`. The rest of the runtime asks only whether there are tenants.
3. **The tenant is selected for a transaction, never for a connection.** Without a tenant, its tables are not found.
4. **A tenant and its tables are made in one transaction.** The function belongs to the owner of the database, so the service needs no
   right to make anything.
5. **A migration file says which statements run for every tenant**, with the lines `-- in every tenant schema:` and `-- once:`. All of it is
   one transaction: every tenant changes, or none. New tenants wait for it.
6. **Row-level security is not used in this mode**, so the service does not check its role for it.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller names another tenant | The register and the membership decide, as in ADR 0079 |
| Tampering | A header becomes the name of a schema | The name comes from an id that was found in the register, and is quoted |
| Repudiation | Nobody knows who made a tenant | The platform API writes the audit log, as in ADR 0079 |
| Information disclosure | A connection keeps the tenant of the request before | `search_path` ends with the transaction. A test looks at it |
| Information disclosure | A query runs without a tenant | It fails: the shared schema has no tables of tenants |
| Denial of service | A migration of many tenants holds locks for long | One transaction, as in ADR 0022; run it at a quiet time |
| Elevation of privilege | The service makes or drops schemas | Its role owns nothing and has no `CREATE`; the function makes only schemas of registered tenants |

As in ADR 0022, one role of the service can reach every schema. Whoever needs the database itself to refuse uses shared tables with
row-level security, or a database for each tenant.

## Disaster recovery

The scripts of ADR 0022: one tenant is restored by swapping its schema, and exported from it. The tests of a Go project run both. A
schema change is taken back for every tenant, too.

## Not covered

- What NestJS does not offer in this mode either: search, GraphQL, gRPC and offline clients.
- A database for each tenant, hybrid tenancy and federated reads.

## Testing

The runtime tests two tenants, a tenant whose tables cannot be made, and a migration that fails for the second of two tenants, against
PostgreSQL. The CI job `generated-go` runs `go-schema-store` through the conformance suites, the checks in PostgreSQL
(`tenant-schemas.test.ts`), the recovery drills, and a schema change that must reach a tenant that was there before. By hand: that change
applied, taken back and applied again with 29 tenants.
