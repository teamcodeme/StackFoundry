# ADR 0058: Hybrid tenancy (shared pool plus dedicated databases)

- Status: Accepted (Diya chose to build it in Phase 5, 2026-12-26); builds 1 to 3 done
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
| Repudiation | Start, result, failure and cancellation of every move are in the audit log. |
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
  per-tenant restore handled shared tenants only until build 2.
- Refused with hybrid for now: messaging, serverless, search, GraphQL, gRPC, documents, object storage, federation.
- `hybrid-store` fixture (golden, regeneration fixture, CI matrix) and a generated `tenant-placement` suite.

## Build 2: move tool and restore (done)

`npm run tenants:move -w apps/api -- <tenant-id> dedicated|shared`, with the owner's `DATABASE_URL`:

1. **Hold.** Under the tenant-databases advisory lock the tenant is marked `moving` (the API answers 503) and
   `tenant.move.start` with the direction goes to the audit log, in one transaction.
2. **Drain.** A request that read the registry just before the hold may still open a transaction, so the tool waits
   `TENANT_MOVE_GRACE_MS` (5 seconds) and then until every client transaction open in the source database is done, by its
   virtual transaction id, as `CREATE INDEX CONCURRENTLY` does. After 60 seconds it gives up and nothing has changed.
3. **Copy.** One transaction on the target deletes what an earlier attempt left, then copies the rows from a read-only
   snapshot of the source, parents first, 500 rows per page. The count of every table must be equal on both sides.
4. **Switch.** The new placement, the audit entry with the row counts and the change in the pool are one transaction.

The source keeps every row until the switch, so a failed step puts the tenant back, and an interrupted move can be
finished (same command) or called off (name the old placement). The audit log says in which direction it was. Before, a
call in the other direction took the empty target for the source and deleted the rows.

A dedicated database emptied by a move back to `shared` is kept (dropping a database stays a reviewed step).
Schemas whose tenant tables have cyclic foreign keys are refused by the move tool for now.

`restore-tenant.generated.sh` restores one tenant in either placement. The rows come from where they were in the backup
(`control.dump`, or the tenant's own dump) and go to where the tenant is now; placement never changes. It holds the lock of
the migrator, so no move can run meanwhile. With a dedicated target the rows and the registry are two transactions in two
databases; if the second fails, the script can be run again. A backup taken while the tenant was moving is refused for this
tenant, and still holds its rows for a full restore.

The recovery test takes one backup, moves one tenant out of the pool and another into it, and restores both, plus a tenant
that never moved. The placement suite covers a transaction that writes during a move, interrupted moves and failed moves.

## Build 3: Kubernetes (done)

- The migration Job of the chart brings the pool and every dedicated database to the same version. No provisioner is
  needed: only a move creates a database.
- A suspended CronJob `<api>-tenant-move` is the template of the move Jobs: same image, hardening, network rules and owner
  Secret as the migration Job. `deploy/kubernetes/move-tenant.generated.sh <tenant-id> dedicated|shared` makes a Job of it
  and waits. A failed Job is not tried again by itself.
- CI deploys `hybrid-store` to kind, moves a tenant there and back, and runs the cluster-loss drill with tenant databases.

## Decisions taken

- Hybrid is built in Phase 5 (Diya, 2026-12-26).
- New tenants start `shared`; only the move tool (build 2) dedicates a tenant.
