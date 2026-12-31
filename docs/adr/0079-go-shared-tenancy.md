# ADR 0079: Shared tenancy in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0016](0016-shared-tenancy-pitr-keycloak.md), [ADR 0078](0078-native-go-backend.md)

## Context

Part 1 of the Go backend serves one tenant. A Go service with tenants must behave like the NestJS service: the same header,
platform API, roles, quotas, tables and recovery scripts. The records of all tenants are in the same tables, so one missing
condition in one statement would show a customer the records of another.

## Decision

1. **PostgreSQL keeps tenants apart, not the statements.** The migrations are those of NestJS: row-level security is enabled
   and forced on every table with records of tenants.
2. **The tenant belongs to a transaction, never to a connection.** Statements about records go through `database.InTx` or
   `database.Read`, which set `app.tenant_id` for that transaction only. A connection that returns to the pool, or to a
   pooler such as PgBouncer, carries no tenant to the next request. Without a selected tenant the work does not start.
3. **The service refuses a database role that gets around row-level security.** PostgreSQL ignores its policies for
   superusers and roles with `BYPASSRLS`, without any sign. A wrong `DATABASE_URL` would open every tenant to every other.
   The service checks its role when it starts, in its readiness, and before the first statement of a tenant.
4. **Every route says which tenant it needs:** one (the default), any or none (shared reference data), or never one (platform
   API, health). A new route that says nothing needs one.
5. **Token, then tenant, then permission.** A tenant that does not exist, is suspended, or is not the caller's gives the same
   answer. The roles come from the membership. Of the token only the platform role counts, and platform permissions are
   granted by nothing else, whatever `policy-extensions.go` says.
6. **The tests start the real service.** `tests/generated/support/tenant-service.ts` makes a database and a login role that
   owns nothing, and starts the built program there. The conformance suites, the checks of row-level security, and the
   restore and export of one tenant all use it. It knows nothing about Go, so Java and Python can use it too.
7. **Not yet:** schema, database and hybrid tenancy, and `tenancy.federation`. They are refused by name.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller names a tenant of somebody else | The header only selects; the membership of the token's subject decides |
| Spoofing | Two headers, of which a proxy checks one and the service uses the other | Exactly one header with one UUID is accepted |
| Tampering | A record is written into, or moved to, another tenant | The policies check written rows too; references to records of other tenants look unknown |
| Repudiation | A change without its tenant in the trail | `audit_log` holds the tenant; administrators read the entries of their tenant only; `tenant.denied` is recorded |
| Information disclosure | A pooled connection keeps the last tenant | The tenant is local to a transaction; a test shows that it is gone afterwards |
| Information disclosure | The service runs as a superuser | It does not start, and no statement about records runs |
| Information disclosure | Ids of tenants are found out by trying | One answer for unknown, suspended and foreign tenants |
| Denial of service | One tenant fills the database | Quotas for each resource, counted under a lock in the transaction that adds the record |
| Elevation of privilege | A tenant administrator gives themselves the platform role | It does not count in a membership; platform permissions ignore memberships and extensions |

## Disaster recovery

No new store. `restore-tenant.generated.sh` and `export-tenant.generated.sh` are the shared scripts, because the tables are the
same. Two generated drills run them against the Go service: one tenant goes back to a backup while the other keeps its later
changes, and an export holds the rows of one tenant only.

## Consequences

- `npm test` of a Go project with tenants needs a role with `CREATEDB` and `CREATEROLE` in `DATABASE_URL`, because it makes
  the role of the service itself.
- NestJS did not have the check of decision 3 when this was written. It has it since the next change, in shared and
  hybrid tenancy: the service checks its role once, before it listens and before background work begins.
- The start of a service moved from the runner of the conformance suites into `lib/service.generated.mjs`, for all languages.

## Testing

Unit tests cover the policies, the header, the bodies of the platform API, the order of the checks and the refused role. The
CI job `generated-go` runs `go-tenant-store`, the schema of `tenant-store`, through the conformance suites with their tenancy
suite, the checks in PostgreSQL, the recovery drills, and a schema change that renames tables and adds one with row-level
security.
