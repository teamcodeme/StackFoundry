# ADR 0026 — Redis/Valkey response cache with tenant namespaces (Phase 4, part 9)

Status: proposed, 2026-12-14 (Phase 4). Builds on ADRs 0015, 0016, 0021–0023 and 0025. Closes issue #34.

## Context
The P4 roadmap asks for Redis/Valkey caching with tenant namespaces. go-duck caches list and detail responses in
Redis keyed by path. For StackFoundry the cache must never weaken isolation or access control: a cached response may
only reach a caller who would get the same response from the database, in the same tenant, under the same policies.

## Decision
1. **Opt-in.** `integrations.cache: redis | valkey` in the project config (capabilities `integration.cache.redis` and
   `integration.cache.valkey`, supported by `native-nestjs`). Without it nothing cache-related is generated.
   The client is `@redis/client` (one library for both servers).
2. **What is cached.** Entity list and get-by-id reads, after the guards, tenant guard and policies have run (the
   cache is called from the service, never from a guard). Writes, account, admin, platform and audit endpoints are
   never cached. Entries over 512 KiB are not stored.
3. **Keys and tenant namespaces.** `<prefix>:<ns>:<resource>:d:<sha256>` where `ns` is `t:<tenant id>` (shared,
   schema and database tenancy; the tenant comes from the request context set by the tenant guard, and without one
   nothing is cached), `global` for `@tenancy(global)` data, or `single`. The hash covers the version counters, the
   viewer (the caller's effective roles for the read action and, with `rows: owner`, the caller's subject) and the
   normalised request (id or query). A different tenant, role set or owner therefore can never produce the same key.
   `CACHE_KEY_PREFIX` (default `sf:<project>`) lets several apps share a server.
4. **Invalidation by version.** Each resource has a counter `<prefix>:<ns>:<resource>:v`. Every committed write
   (create, replace, update, delete, and the entity-feature restore, draft and publish) increments its counter; a
   read's key includes the counters of its resource and of the resources its response embeds, so stale entries are
   simply never asked for again and expire on `CACHE_TTL_SECONDS` (default 60, at most 3600).
5. **Encryption.** With `CACHE_ENCRYPTION_KEY` (32 bytes, base64) values are sealed with AES-256-GCM
   (`v1.iv.tag.body`); it is required when `security.encryptionAtRest` is on. A value that fails to open is a miss.
6. **Fail open to the database, never to access.** Unset, unreachable or failing cache: reads go to the database
   (no offline queue, 2 s connect timeout, rate-limited warnings without payloads). The cache never decides access.
7. **Production settings.** `CACHE_URL` must be `redis://` or `rediss://`; in production it needs a password and TLS
   (`rediss://`) unless `CACHE_TLS_EXEMPT_PRIVATE_NETWORK=true` (the compose network case).
8. **Deployment.** Compose adds a `cache` service (`valkey/valkey:8.1-alpine` or `redis:8.2-alpine`) with
   `--requirepass`, no persistence (`--save ""`, no AOF), `maxmemory 256mb` with `allkeys-lru`, read-only root,
   tmpfs `/data`, all capabilities dropped and no published port. The cache holds no state that DR needs: it is not
   backed up or restored.
9. **Tests.** Generated `tests/generated/security/cache.test.ts` against a real server in `TEST_CACHE_URL`: keys sit
   under the request's tenant and are encrypted, a write invalidates, guards run before the cache, and (multi-tenant)
   another tenant never gets the cached entry. Outside CI it skips without `TEST_CACHE_URL`; in CI (`CI=true`) a
   missing server fails the suite. Generated CI and StackFoundry's `generated-app` job start Valkey for it.

## Consequences
- Restores (`restore-database`, `restore-tenant`, PITR) and direct SQL changes bypass the API, so entries may be stale
  for up to the TTL. The DR plan lists the cache in its scope (not backed up), and the full and single-tenant restore
  runbooks flush the project's (or the tenant's) keys before the API or tenant is brought back.
- Per-tenant counters mean one tenant's writes never invalidate another tenant's entries.
- Only the NestJS generator has the cache; microservice and gateway caching come with P5.
