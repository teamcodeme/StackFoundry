# ADR 0022 — Schema-per-tenant placement (Phase 4, part 5)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0013, 0016 and 0017. Database-per-tenant follows separately.

## Context
`tenancy.mode: shared` keeps every tenant in the same tables, isolated by row-level security (ADR 0016). Some
customers want each tenant's data in its own PostgreSQL schema: separate tables per tenant, a tenant can be dumped,
restored or dropped as a unit, and a slip in an application query cannot mix rows of two tenants in one table. The
registry, membership, tenant guard, platform API and frontends of shared mode stay the same; only the placement of
tenant-owned tables changes.

## Decision
1. **Placement.** `tenancy.mode: schema` puts every tenant-owned table (entities and their join tables) in a schema
   per tenant, named `t_` + the 32 hex digits of the tenant's opaque id. The registry stores it as a generated column
   (`tenant.schema_name`), so a caller never chooses a schema name, and it never appears in API responses, logs or
   metrics. `@tenancy(global)` reference data, the registry, membership, identity and the audit log stay in `public`;
   tenant tables may reference global rows, never the reverse (as in shared mode). No `tenant_id` column, no RLS.
2. **Request path.** The unit of work sets the transaction-local `search_path` to `"t_…", public` on the same
   connection as the queries. Without a tenant the default path applies, where no tenant table exists, so tenant
   queries fail closed. The schema name is derived only from an id the tenant guard resolved against the registry.
3. **Provisioning.** Migrations create `provision_tenant_schema(uuid)`, a `SECURITY DEFINER` function (owned by the
   migration role, `search_path` pinned) that creates a registered tenant's schema with the tenant tables at the
   current version, and does nothing if it exists. Every migration that changes a tenant table replaces it, so it
   always matches the migrations. The platform API creates the registry row and calls it in one transaction: a
   failure leaves neither, so a retry is safe. The API role owns nothing and cannot create schemas; it gets data
   rights on new schemas through default privileges (`postgres-init` sets them for `app`).
4. **Migrations.** Steps on tenant tables are marked `[tenant]` in the plan and run through `inTenantSchemas()` in
   every provisioned schema, in the migration's transaction and under the same advisory lock as provisioning: either
   every tenant changes or none does. Enum types are shared in `public`; rebuilding one converts tenant columns in
   every schema between the shared steps. Moving an entity between `public` and the tenant schemas (changing
   `@tenancy`) is a reviewed data migration and blocks the plan, like a tenancy mode change.
5. **Disaster recovery.** `restore-tenant.generated.sh` restores the backup into a scratch database, renames the
   tenant's schema there to a staging name, copies it to the target and swaps it in for the current one in one
   transaction, with the registry row and members; other tenants and `public` are untouched. The restore drill
   checks that every registered tenant has its schema.
6. **Tests.** The generated suites run unchanged against schema tenancy (tenant isolation over REST, platform API,
   policies, tenant restore); `tenant-schemas.test.ts` replaces the RLS checks: each tenant has exactly the tenant
   tables, none in `public`, the API role owns nothing and cannot create schemas, provisioning only for registered
   tenants, fail closed without a tenant, transaction-local `search_path`, no schema names in responses. CI fixture
   `schema-store` migrates a schema change across every tenant schema the first test run created.

## Consequences
- One API role can reach every tenant schema; isolation inside the database rests on the transaction search_path
  and the guard, not on per-role grants. Shared mode keeps RLS as a database-enforced boundary; database-per-tenant
  (next) separates credentials too. Per-tenant roles with `SET LOCAL ROLE` are a possible hardening later.
- Migration time grows with the number of tenants, in one transaction. Batched or canary tenant migrations are a
  later step for large fleets.
- Offboarding (dropping a schema) remains a reviewed procedure, as in shared mode.
