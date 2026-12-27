# ADR 0065: Rate limits shared by all replicas

- Status: Accepted (Diya asked for the features in the go-duck summary to be covered, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0015](0015-phase-2-nest-generator.md), [ADR 0026](0026-response-cache.md)

## Problem

Each replica of an API counted requests in its own memory. With six replicas a client could make up to six times
`RATE_LIMIT_PER_MINUTE` requests, and try six times as many passwords.

## Decision

1. **With `integrations.cache`, the replicas count together** in that Redis or Valkey. No new setting is needed.
2. **A sliding window over two buckets**, in one script on the server's clock. It takes one small hash per client and route,
   which expires after two windows. A fixed window would allow twice the limit around the turn of the minute; a list of
   times would need memory in proportion to the traffic.
3. **When the cache is unset, unreachable or slower than 250 ms, each replica counts in memory**, as before. The limit
   gets looser, but is never lifted, and an outage of the cache does not stop the API.
   - Considered: refusing requests during an outage. It would make the cache a hard dependency, which ADR 0026 rules out.
4. **Without a cache, limits stay per replica.** Set `RATE_LIMIT_PER_MINUTE` to the wanted limit divided by the number of
   replicas, or add the cache. The gateway's client plans (ADR 0061) are counted over all replicas in either case.

## Security

- Keys are a hash of the client address and route, below `CACHE_KEY_PREFIX`, and hold only counts.
- The cache may evict counts when it is full. The client then starts a new window; it never gets more than one new budget
  for each eviction, and counts are used often, so the least-recently-used policy removes them last.
- A refused request is not counted, so a client that keeps trying is not locked out longer.

## Disaster recovery

Counts live for two minutes and are not backed up. After the cache is lost, windows start again.
