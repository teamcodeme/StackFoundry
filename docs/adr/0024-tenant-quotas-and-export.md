# ADR 0024 — Tenant quotas and tenant export (Phase 4, part 7)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0016, 0022 and 0023. Completes issue #32.

## Context
The tenancy work so far isolates and restores tenants. Two operational needs remain for every multi-tenant mode
(shared, schema, database): limiting how much one tenant can store, so one tenant cannot exhaust a shared database,
and handing a tenant its own data (data portability, offboarding) without a full backup that holds everyone.

## Decision
1. **Quotas.** The tenant registry gains `quotas jsonb NOT NULL DEFAULT '{}'`: the most records per tenant-owned
   resource (`{"products": 1000}`); a resource left out has no limit. Only the platform role sets them, through
   `GET`/`PUT /api/platform/tenants/{id}/quotas`; unknown resources and limits outside 0–10⁹ are refused, and changes
   are audited. The tenant guard loads them with the tenant. Every create of a tenant-owned entity calls
   `enforceQuota()` in its transaction: a per-tenant, per-resource advisory lock, then a count of the tenant's own
   rows (row-level security, its schema or its database). At the limit it answers 409. Lowering a limit below current
   usage blocks new records; nothing is deleted.
2. **Export.** `disaster-recovery/export/export-tenant.generated.sh <tenant-id> <database-url>` writes one tenant's
   data as JSON Lines: `tenant.json`, `members.jsonl` and one `<table>.jsonl` per tenant table, read with the
   tenant's isolation (RLS session tenant plus `tenant_id`, the tenant schema, or the tenant database). The archive
   is always encrypted to `EXPORT_AGE_RECIPIENT`, has a manifest with row counts and its sha256, goes to the
   git-ignored `disaster-recovery/exports/`, and is recorded as `dr.tenant_export` in the audit log. A runbook
   covers hand-over and offboarding.
3. **Tests.** The platform API suite sets a quota, sees the next create refused with 409 and validation errors, and
   clears it. `tenant-export.test.ts` exports one of two tenants, decrypts the archive and checks that it holds
   exactly that tenant's rows and members, with matching manifest counts and an audit record.

## Consequences
- Quotas count records, not bytes; storage quotas and rate limits per tenant are later work.
- The quota check adds a count per create under a lock; for very large tenants a maintained counter would be cheaper.
- Exports are operator-run, not self-service: a tenant-facing export endpoint needs streaming and its own abuse limits.
