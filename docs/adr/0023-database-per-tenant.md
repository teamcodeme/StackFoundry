# ADR 0023 — Database-per-tenant placement (Phase 4, part 6)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0013, 0016, 0017 and 0022.

## Context
Schema tenancy (ADR 0022) gives each tenant its own tables, but every tenant is still in one database: one set of
backups, one connection pool, one `pg_hba`. Some customers need a stronger unit: a database per tenant that can be
backed up, restored, moved to another server or dropped on its own, with no SQL path from one tenant's connection to
another tenant's tables. The registry, membership, tenant guard, platform API and frontends stay as in the other
multi-tenant modes; placement and the operational tooling change.

## Decision
1. **Placement.** `tenancy.mode: database` keeps a *control database* (`DATABASE_URL`) with the tenant registry,
   membership, identity, the audit log and `@tenancy(global)` entities. Every tenant-owned table lives in the
   tenant's own database `t_` + the 32 hex digits of its id (a generated column of the registry,
   `tenant.database_name`, never shown to callers). No foreign key can cross databases, so the model refuses
   relationships between tenant-owned and global entities and enums used on both sides.
2. **Request path.** The unit of work runs tenant-scoped work in a transaction on the tenant's own database, global
   work on the control database. Tenant connections come from a bounded LRU cache of small pools
   (`TENANT_DATABASE_CACHE`, `TENANT_DATABASE_POOL_SIZE`); the server and login role come from
   `TENANT_DATABASE_URL` (default `DATABASE_URL`). A database name is derived only from an id the tenant guard
   resolved, and no tenant work runs without one (fail closed).
3. **Migrations.** Every migration is planned as before; in database mode its `[tenant]` steps go into static
   `tenantUp`/`tenantDown` arrays and its `up()`/`down()` hold only the control statements. The tenant migrator
   (`database/tenant-migrator.generated.ts`, owner credentials, under an advisory lock) applies them to each tenant
   database in order, one transaction per migration and database, and records them there
   (`stackfoundry_tenant_migrations`). The registry keeps each tenant's version (`tenant.schema_version`); the tenant
   guard serves a tenant only when it equals the number of migrations the API was built with, and answers 503
   otherwise. `migrate.generated.js` runs the control migrations and then the tenant migrator, and `--revert` reverts
   the same migrations in the tenant databases first, so `safe-migrate` and `rollback-migration` work unchanged.
4. **Provisioning.** The platform API creates a tenant as `provisioning`; it never holds CREATEDB or DDL rights. The
   tenant provisioner (`tenants.generated.js watch`, a compose service with the owner role) creates the database,
   revokes CONNECT from PUBLIC, grants CONNECT and data rights to the API role (`TENANT_APP_ROLE`, default `app`)
   through default privileges, applies every migration and activates the tenant. A failure marks the tenant `failed`;
   `npm run tenants:provision -- <id>` continues where it stopped. A tenant cannot be activated before it is
   provisioned. In development (`DATABASE_MIGRATIONS_RUN=true`) the API provisions and migrates in-process.
5. **Disaster recovery.** A logical backup is one encrypted archive with the control database and every provisioned
   tenant database. `restore-database` restores all of them; `RESTORE_TENANT_PREFIX` is required, empty to replace
   the tenant databases on that server, a prefix for a copy next to them (the drill and `safe-migrate`'s backup
   check use one and drop the copies). `restore-tenant` restores one tenant's dump into a staging database, holds the
   tenant (503), swaps the databases and records the restored version; other tenants and the control database are
   untouched. The drill checks that every tenant in service has its database, tables and migration history.
6. **Tests.** The generated suites run against database tenancy (isolation over REST, platform API, policies, tenant
   restore, migration rollback); `tenant-databases.test.ts` checks placement against PostgreSQL itself: exactly the
   tenant tables in each tenant database and none in the control database, an API role that owns no database and
   cannot create one, no CONNECT for PUBLIC, the version gate (503, then served again after migrating), no
   activation before provisioning, and no database names in responses. CI fixture `db-store` migrates a schema change
   across every tenant database the first test run created.

## Consequences
- One API role can connect to every tenant database; per-tenant credentials (one role per tenant, from a secrets
  store) are a later hardening, as is moving tenants to other servers.
- Migration time grows with the number of tenants, and tenant databases are migrated one by one, not in one
  transaction: during a deployment a tenant whose database is not migrated yet answers 503 instead of running on a
  mismatched schema. Batched or canary tenant migrations are a later step for large fleets.
- Each tenant database costs a PostgreSQL database (catalog, connections). The cache bounds open pools per API
  instance; size `max_connections` for `instances × cache × pool size`.
- Offboarding (dropping a tenant database) remains a reviewed procedure, as in the other modes.
