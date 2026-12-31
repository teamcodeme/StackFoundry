# ADR 0053: Federated reads (@Federated)

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: @Federated, `?federated=true`)

## Context

go-duck's `@Federated` lets a caller read an entity across tenants (`?federated=true` fans out over the tenant
databases). ADR 0006 and `docs/architecture/multi-tenancy.md` set the rules for StackFoundry: federation is an
explicit opt-in per entity and per project, never a default, authorized per request, with deterministic paging.
The compiler already parsed `@Federated` and `tenancy.federation`; the generator refused both.

## Decision

With `tenancy.mode: shared` and `tenancy.federation: true`, every `@Federated` entity gets:

```
GET /api/<resource>/federated?tenants=<id>,<id>&page=&size=&sort=&<filters>
-> { items: [{ tenantId, record }], page, size, total }
```

- **Platform role only.** The new permission `platform:federated` is granted only by the platform role in the
  token (`ROLE_PLATFORM_ADMIN`), like the platform API. Tenant roles and policy extensions cannot grant it.
  No tenant header is used.
- **Tenant selection.** `tenants` names up to 1000 tenants, each of which must exist and be active (else 400).
  Without it, every active tenant is read, and more than 1000 active tenants is a 400. Suspended tenants are
  never read.
- **Enforced by PostgreSQL.** Each `@Federated` table, and the tenant tables its response joins (owner-side
  references and join tables), gets a second, `FOR SELECT` policy that matches only when the transaction has
  `app.federated = 'on'`, and only rows whose `tenant_id` is in `app.federated_tenants`. Only
  `UnitOfWork.runFederated` sets these, transaction-locally, in a `READ ONLY` transaction, so nothing can be
  written through it and nothing leaks to the next transaction on the connection. Every other table stays
  closed.
- **Same read rules otherwise.** The usual filters, sorting and paging (one query, ordered, so pages are
  deterministic), drafts hidden, field policies for the caller's roles. Never cached. Each call is written to the
  audit log (`federated.read`, resource, number of tenants and records).
- **Migrations.** The policy is created, renamed or dropped when the annotation or the table changes, with a
  matching `down()`.
- **Refused with a reason:** schema and database tenancy (they need a fan-out across schemas or databases),
  `rows: owner` entities (a cross-tenant read would ignore row owners), shared reference data
  (`@tenancy(global|system)`), document entities, and `@Federated` without `tenancy.federation: true`.

## Consequences

- Platform operators can list, filter and page a resource across tenants without switching tenant or
  impersonating anyone.
- Broadcasts to many tenants came with [ADR 0073](0073-broadcasts.md).
- Not covered: schema/database tenancy fan-out, GraphQL/gRPC federated reads,
  and a per-tenant consent flag (any active tenant can be read by the platform role).

## Security (STRIDE)

| Threat | Control |
| --- | --- |
| Spoofing | Platform role from the verified token only; tenant membership and extensions cannot grant it |
| Tampering | `READ ONLY` transaction; the extra policy is `FOR SELECT` only |
| Repudiation | Every federated read is audited with the resource and tenant count |
| Information disclosure | Opt-in per entity and per project; tenants limited by the database to the selected active ones; field policies apply; other tables stay closed; not cached |
| Denial of service | At most 1000 tenants per call; usual page size limit and rate limits |
| Elevation of privilege | No tenant context is created; the settings are transaction-local and set only by the unit of work |

## Disaster recovery

No new store. The policies are part of the schema, so backups, restores, tenant exports and the migration
rollback drill cover them.
