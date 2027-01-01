# ADR 0109: Response cache and shared rate limits in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0026](0026-response-cache.md), [0065](0065-shared-rate-limits.md), [0085](0085-go-cache-and-shared-rate-limits.md),
  [0100](0100-native-java-backend.md)

## Context

`integrations.cache: redis | valkey` keeps the answers of reads for a short time and lets all replicas count one rate limit.
NestJS and Go services have both; Java services refused the setting.

## Decision

1. **What is kept, for whom and for how long** is decided as in ADR 0085: pages and single records, after the token, the tenant and
   the permission were checked; callers who would get the same answer share it; random versions; sealed values that belong to their key.
2. **A change counts after its commit.** `Scope.inTx` tells the cache once the transaction is over, in the one place through which
   every change of records goes. A transaction that is taken back tells it nothing.
3. **No annotations.** Spring's `@Cacheable` caches what a method returns, and its key knows neither the tenant nor the fields that a
   caller may not see. Here `Records` and the routes ask one class, `Cache`, with a question that holds both.
4. **The time limit is ours, not the client's.** Jedis waits for a connection and for an answer separately. Each call runs in a virtual
   thread, and the request stops waiting after 250 ms, whatever the client is doing. After a failure the server is left alone for a second.
   Meanwhile answers come from the database, and each replica counts for itself.
5. **The name in the certificate is checked.** Java does not do that by itself for `rediss://`; the client is told to.
6. **The client is in a package of its own** (`platform.cache.redis`). A project without a cache has neither it nor its library.

Your own code that changes a table itself calls `changed()` on the `RecordService` of the entity afterwards.

Library: `redis.clients:jedis`, in the version that Spring Boot manages.

## Security (STRIDE)

The controls of ADR 0085 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Another server with a valid certificate for another name answers as the cache | The certificate must be for the host in `CACHE_URL` |
| Tampering | A kept value makes Java objects of a type that somebody chose | Values are JSON, read into the fields of the entity; nothing is deserialised by class name |
| Information disclosure | The configuration is printed, with the password in the address or the key | Neither is part of the text of the settings; errors name the setting only |
| Denial of service | Requests queue for a connection while the server is slow | The time limit covers waiting for a connection too |

## Disaster recovery

As in ADR 0085: the cache holds copies only and is not backed up. The restore runbooks flush it, because a restore does not pass the
API. If a change cannot be told to the cache, answers may be old for `CACHE_TTL_SECONDS` at most (60 by default).

## Testing

The runtime tests keys, versions, sealing and outages in memory, runs all tests of records a second time with a cache, and tests the
client on a real server. The `cache` and `limits` suites run in CI on `java-store` (Redis) and `java-tenant-store` (Valkey). CI uses a
server without TLS; the check of the certificate was tried by hand with a right and a wrong certificate.
