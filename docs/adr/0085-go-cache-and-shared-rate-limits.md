# ADR 0085: Response cache and shared rate limits in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0026](0026-response-cache.md), [0065](0065-shared-rate-limits.md), [0078](0078-native-go-backend.md)

## Context

`integrations.cache: redis | valkey` keeps the answers of reads for a short time and lets all replicas count one rate limit.
NestJS services have both; Go services need the same settings, keys per tenant and guarantees.

## Decision

1. **The same routes are cached**: a page and a single record, over REST, MessagePack and gRPC, which reads through the same
   handlers. They are looked up after the token, the tenant and the permission were checked. What a change returns, exports,
   reports, and `Find` and `Page` for your own code always read the database.
2. **The caller is part of the key by effect, not by role**: whose records they see and which fields they do not. Callers who
   would get the same answer share it, and a changed role counts at once.
3. **Every change through the API replaces the version of its resource**, in the one place where records are written. The
   versions are part of the key, so an answer from before the change is never found again. That includes answers that only show
   the changed record as a reference.
4. **Versions are random, not counted.** A server that is full may drop a version. A count would start again at 1 and could
   find answers from an earlier 1.
5. **A sealed value belongs to its key** (AES-256-GCM with the key as additional data), so a value that somebody copies under
   another key is not accepted.
6. **An outage costs little.** A request waits at most 250 ms for the server, which is then left alone for a second. Meanwhile
   answers come from the database, and each replica counts for itself.
7. **The rate limit is the script of ADR 0065**, with a hash of client and route as the key.
8. **The client is in a package of its own** (`cache/redis`), which is part of the program only when a project has a cache.
9. **A `cache` suite for every language**, which looks at the service from outside and at the keys in the server. It found
   nothing wrong with NestJS.

Your own code that changes a table itself calls `Records.Of("Product").Changed(ctx)` afterwards.

Library: `github.com/redis/go-redis/v9`, version 9.24.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller without a valid token gets a kept answer | The lookup is behind every check; the suite asks with an expired token |
| Tampering | Somebody with access to the server changes or moves values | Sealed values belong to their key; anything else is a miss |
| Information disclosure | A tenant or a role sees the answer of another one | Tenant in the key name, owner and hidden fields in the digest; without a tenant nothing is kept |
| Information disclosure | Records can be read in the server | A key is required with `security.encryptionAtRest`; names hold no ids; production needs a password and TLS |
| Information disclosure | An error shows the password in `CACHE_URL` | Errors name the setting, never its value |
| Denial of service | The server is slow or away | Short waits, a pause after a failure, and the database as the fallback |
| Denial of service | Large answers fill the server | Nothing above 512 KiB is kept, and everything ends by itself |

## Disaster recovery

The cache holds copies only and is not backed up. The restore runbooks flush it, because a restore does not pass the API. If a
change cannot be told to the cache, answers may be old for `CACHE_TTL_SECONDS` at most (60 by default).

## Testing

The runtime tests keys, versions, sealing and outages in memory, and two replicas on a real server. The `cache` and `limits`
suites run in CI on `go-store` (Redis) and `go-tenant-store` (Valkey), and on the NestJS projects that have a cache.
