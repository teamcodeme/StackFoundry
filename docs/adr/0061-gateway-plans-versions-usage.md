# ADR 0061: Gateway plans, versions, usage and declared requests

- Status: Accepted (Diya asked for the WSO2 API Manager features a gateway needs, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0059](0059-managed-gateway.md)

## Decision

1. **Plans.** A plan limits a client's calls per minute, day and month over all its APIs, in UTC. A client made at runtime
   has at most one. Over the limit, the gateway answers 429 with the seconds until the period ends; a refused call is not
   counted.
2. **Counting without another store.** Every replica counts in memory and exchanges its counts through the gateway's
   PostgreSQL store every second, in one statement. A call never waits for the store.
   - Considered: Redis counters. They are exact, but add a network call to every request and a store to run, secure and
     back up, for a limit that does not have to be exact.
   - Cost: a client can go over a limit by what the other replicas served since the last exchange. While the store is
     down, replicas go on with their own counts and save them later. A replica that is killed loses at most one second.
3. **Rate limits.** The default limit of an API (60 calls a minute per address) does not apply to a client on a plan. A
   `rateLimit` written in a definition always does, and open APIs always have one.
4. **Versions.** The next version of `orders` is the API `orders-v2` below `/v2/`, with its own role, clients, revisions and
   lifecycle, so both can be served as long as needed. Publishing one can deprecate the earlier ones in the same step.
   A deprecated API answers with `Deprecation` (RFC 9745) and a `successor-version` link.
5. **Usage.** Calls, outcomes, average and longest time per API, client and hour, kept 90 days by default. There are no
   addresses, users, paths or bodies in it.
6. **Declared requests.** `request` in a composition names the path and query values callers may send: text (with allowed
   values or a length), UUID, integer (with a range), boolean or date. A call that does not fit is refused before any
   service is called. There are no patterns, because a pattern someone writes can be made to run very long. It works the
   same in composition files; a test holds the CLI and the runtime to the same rules.

## Security

- Limits cannot be avoided by using more addresses or replicas, because they follow the client id in the verified token.
- Values read with `{query.<name>}` are checked first and encoded into the service's query, never into its path or host.
- Usage rows are bounded: one per API, client, outcome and hour. A replica keeps at most 20,000 unsaved ones.

## Disaster recovery

The new tables are in the store's backup, restore and drill. After a restore, the counts of the current day and month are
those of the backup, so a client can use what it had used since then once more.
