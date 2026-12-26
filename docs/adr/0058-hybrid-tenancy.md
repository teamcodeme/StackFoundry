# ADR 0058: Hybrid tenancy (shared pool plus dedicated databases)

- Status: Accepted (Diya chose to build it in Phase 5, 2026-12-26); build 1 done, build 2 move tool done
- Date: 2026-12-26
- Phase: P5 (multi-tenancy contract: `hybrid`; go-duck parity)

## Context

`shared` (ADR 0016) is cheap and simple; `database` (ADR 0023) isolates every tenant but costs one database per
tenant. SaaS products usually want both: most tenants in a shared pool, and a few (large, regulated, or paying for
it) in their own database. The tenancy contract (`docs/architecture/multi-tenancy.md`) reserves `hybrid` for this:
"registry assigns placement per tenant; supports controlled moves and no silent downgrade".

## Decision

`tenancy.mode: hybrid` keeps one code path and one schema, and moves only the *placement*.

1. **Placement in the registry.** `tenant.placement` is `shared` or `dedicated` (default `shared`), changed only by
   the move tool below, never by the platform API. Dedicated tenants use the ADR 0023 naming (`t_` + 32 hex digits,
   a generated column, never shown to callers).
2. **Same tables everywhere.** Tenant-owned tables keep `tenant_id` and the shared-mode RLS policies in the pool
   *and* in every dedicated database. A dedicated database therefore holds one tenant's rows behind the same policies
   (defence in depth), and one migration set, one repository layer and one test suite cover both placements.
3. **Request path.** The tenant guard resolves the tenant and its placement from the registry. The unit of work
   opens the transaction on the pool (`DATABASE_URL`) for `shared`, or on the tenant's database from the ADR 0023
   bounded pool cache for `dedicated`, and sets `app.tenant_id` in both cases. Unknown or `moving` placement fails
   closed (503 with Retry-After for `moving`).
4. **Migrations.** Control and pool migrations run as in shared mode; the ADR 0023 tenant migrator then applies the
   same tenant steps to every dedicated database, with the same version gate per tenant.
5. **Controlled moves.** `npm run tenants:move -- <id> --to dedicated` (owner role, audited, idempotent state machine):
   `moving` (writes refused) → provision the database and migrate → copy the tenant's rows with the ADR 0024 export
   format → verify row counts and per-table checksums → flip `placement` → keep the pool rows for a retention hold,
   then purge them with a second explicit command. Any failed step returns the tenant to its old placement.
   `--to shared` is a downgrade: it needs `--allow-downgrade` and a reason, and is recorded as such. There is no
   automatic placement.
6. **Federation and global data.** `@tenancy(global)` entities stay in the control/pool database, so (as in ADR
   0023) relationships between tenant-owned and global entities are refused. Federated reads (ADR 0053) cover the
   pool only; a dedicated tenant is reported as skipped, never silently merged.
7. **Disaster recovery.** Backups cover the pool plus every dedicated database in one encrypted archive (ADR 0023
   layout). `restore-tenant` works for both placements; the drill checks that each tenant's rows are only where its
   placement says, and a move is drilled (move, verify, restore the pre-move backup).

## Security (STRIDE)

| Threat | Control |
|---|---|
| Spoofing | Placement comes only from the registry row the guard resolved from a verified membership; `X-Tenant-ID` stays a selector. |
| Tampering | Same RLS `USING`/`WITH CHECK` in every database; the API role owns nothing and cannot create databases. |
| Repudiation | Every move step and downgrade is in the audit log with actor and reason. |
| Information disclosure | No database names in responses; rows checked to exist in exactly one placement after a move. |
| Denial of service | Bounded per-tenant pool cache; a move holds writes for one tenant only. |
| Elevation of privilege | The move tool runs with the owner role outside the API; the platform API cannot change placement. |

## Build plan (after acceptance)

1. Placement column, routing in the unit of work, migrations across pool and dedicated databases, `hybrid-store`
   fixture and CI job (isolation suites run once per placement).
2. Move tool with verification, audit and drill; restore for both placements.
3. Helm/Kubernetes wiring (provisioner job, secrets) and docs.

## Build 1 (done)

- `tenant.placement` (`shared` | `dedicated` | `moving`, check constraint, default `shared`); new tenants start shared
  and active, with no database of their own.
- Tenant guard reads placement: `moving` and a dedicated database behind this build's migrations give 503
  (fail closed). The unit of work runs shared tenants and global data on the pool, dedicated tenants on the ADR 0023
  bounded pool cache; `app.tenant_id` is set in both, so row-level security applies inside dedicated databases too.
- Migrations: `up()` is the full shared-mode schema for the pool; `tenantUp`/`tenantDown` carry the tenant tables,
  their row-level security and `current_tenant_id()` for dedicated databases. The tenant migrator touches dedicated
  tenants only.
- Backups bundle the pool (`control.dump`) and every dedicated database; the restore drill checks both. The
  per-tenant restore handles shared tenants and refuses others until build 2.
- Refused with hybrid for now: messaging, serverless, search, GraphQL, gRPC, documents, object storage, federation.
- `hybrid-store` fixture (golden, regeneration fixture, CI matrix) and a generated `tenant-placement` suite.

## Build 2, part 1: move tool (done)

`npm run tenants:move -w apps/api -- <tenant-id> dedicated|shared`, with the owner's `DATABASE_URL`:

1. Takes the tenant-databases advisory lock and marks the tenant `moving` (the API answers 503 from then on).
2. Moving to `dedicated` provisions the tenant database first (ADR 0023 provisioning, CONNECT only for the API role).
3. In one transaction on the target: deletes any rows a failed earlier attempt left, then copies the tenant's rows
   from a read-only source transaction, parents first, 500 rows per page; every table's count must equal the
   source's and the number copied, or the transaction rolls back.
4. Switches `placement`, deletes the source rows, and writes a `tenant.move` audit entry with the row counts.

An interrupted move leaves the tenant `moving` with its source intact; running the same command again finishes it.
A dedicated database emptied by a move back to `shared` is kept (dropping a database stays a reviewed step).
Schemas whose tenant tables have cyclic foreign keys are refused by the move tool for now.

Still to come in build 2: per-tenant restore for dedicated tenants and a recorded move drill.

## Decisions taken

- Hybrid is built in Phase 5 (Diya, 2026-12-26).
- New tenants start `shared`; only the move tool (build 2) dedicates a tenant.
