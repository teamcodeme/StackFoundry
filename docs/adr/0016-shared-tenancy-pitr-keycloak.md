# ADR 0016 — Shared tenancy with row-level security, tested recovery and real Keycloak (Phase 2)

Status: proposed, 2026-12-12 (Phase 2, second PR). Builds on ADRs 0006, 0008, 0013, 0014 and 0015.

## Context
ADR 0015 shipped the single-tenant NestJS generator. Three P2 exit criteria were still open: adversarial
tenant-isolation tests for shared-database tenancy, point-in-time restore proven in CI, and Keycloak/OIDC checked
against a real identity provider rather than a fake JWKS. ADR 0006 and `multi-tenancy.md` already fixed the rules
for shared mode: the database enforces isolation, missing context fails closed, the runtime role cannot bypass RLS,
and every relation and unique key is tenant-scoped.

## Decision
1. **Database-enforced isolation.** In `tenancy: { mode: shared }` every tenant-owned table gets
   `tenant_id uuid NOT NULL DEFAULT current_tenant_id()`, `ENABLE` and `FORCE ROW LEVEL SECURITY`, and one policy
   whose `USING` and `WITH CHECK` are both `tenant_id = current_tenant_id()`. `current_tenant_id()` reads the
   transaction-local setting `app.tenant_id` and returns NULL when it is missing, so no context means no rows.
   Uniques become `(tenant_id, …)`; tenant→tenant foreign keys are composite `(tenant_id, col) → (tenant_id, id)`,
   with `ON DELETE SET NULL (col)` for optional ones so the tenant column is never cleared. Join tables owned by a
   tenant entity carry `tenant_id` and a policy. Platform tables `tenant` and `tenant_member` have no RLS and are
   reached only through the platform API and the guard.
2. **Transaction-bound context.** Repositories take an `EntityManager`; services run every operation through
   `UnitOfWork.run(work, scope)`, which opens a transaction and calls `set_config('app.tenant_id', $1, true)` before
   any query on the same connection. A tenant-scoped call without a tenant throws (500), never runs unscoped. The
   unit of work exists in single mode too, so both modes share one code path.
3. **Who may act in a tenant.** `TenantGuard` runs after authentication and before authorization. It requires
   `X-Tenant-ID` (400 when missing or malformed) and loads the tenant and the caller's membership; unknown,
   suspended and non-member tenants all return the same 403 so tenant ids cannot be probed. Business roles come from
   `tenant_member.roles`; only `ROLE_PLATFORM_ADMIN` is taken from the token. `@TenantScope('none' | 'global')`
   marks health, platform and reference-data routes.
4. **Reference data.** `@tenancy(global)` / `@tenancy(system)` entities stay shared: no tenant column, readable by
   signed-in users, writable only by the platform role. A global entity referencing a tenant entity is a model error.
5. **Platform API.** `/api/platform/tenants` lets platform admins create, rename, suspend and list tenants and manage
   members (roles must match `ROLE_*`). Tenants are suspended, never deleted. Every change is audited; audit rows
   carry the tenant.
6. **Tests prove the database, not the app.** The generated test harness migrates as the owner, then runs the API as a
   `NOSUPERUSER NOBYPASSRLS` login role. Generated suites cover forged and missing headers, suspended tenants,
   non-members, per-tenant roles, reads/writes/filters/counts across tenants, cross-tenant references on create,
   per-tenant uniqueness, concurrent requests on a shared pool, public routes per tenant, audit tenant, direct SQL
   with and without context, and the platform API.
7. **Per-tenant restore.** `restore-tenant.generated.sh` restores a logical backup into a scratch database, checks the
   migration history matches, copies the tenant's rows out, and in one transaction on the target deletes the
   tenant's current rows and loads the backed-up ones parents-first (`session_replication_role = replica` only when
   the foreign keys form a cycle). It requires `RESTORE_CONFIRM=<tenant-id>`, audits `dr.tenant_restore`, verifies row
   counts, and leaves other tenants and reference data unchanged.
8. **Point-in-time recovery in CI.** A generated test creates a throwaway cluster with WAL archiving (`PG_BIN`), takes
   an encrypted base backup with the generated backup script, writes rows before and after a target time, rebuilds a
   cluster with `restore-full.generated.sh` to that time, and asserts exactly the earlier rows are back within the
   RTO. Generated CI and the repo's `generated-app` job install the PostgreSQL 17 server tools without a cluster, and
   the repo job fails if any DR test skips.
9. **Real Keycloak.** In `auth.mode: keycloak` a generated integration test creates two throwaway realms through the
   admin API, signs users in with the password grant, and checks realm and client role mapping, wrong audience,
   wrong realm/keys and altered payloads. Generated CI and the repo job start `quay.io/keycloak/keycloak:26.4`
   (`start-dev`). Writing this test found that the Keycloak/OIDC verifier did not compile; it is fixed.
10. **Fixtures.** `tenant-store` (demo-store schemas + `tenancy: shared` + Keycloak, with `Tag` global and `Country`
    system) gets its own golden hashes; `generated-app` runs as a matrix over demo-store and tenant-store.

## Consequences
- Isolation holds even if application code forgets a filter, and the tests would catch a policy regression.
- Every request now runs in a transaction; this costs a round trip for `set_config` but keeps context and queries
  on the same connection under pooling.
- Platform admins manage tenants but cannot read tenant data through business routes without membership.
- `schema`, `database` and `hybrid` tenancy and federation remain P4/P5 and are still refused with clear errors.
- Restoring a tenant replaces its data; the runbook asks for approval and suspension first.
