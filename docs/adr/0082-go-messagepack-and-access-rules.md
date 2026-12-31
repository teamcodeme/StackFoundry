# ADR 0082: MessagePack and access rules in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0072](0072-access-rules-at-runtime.md), [0075](0075-messagepack.md), [0078](0078-native-go-backend.md)

## Context

`api.messagepack` and `security.accessRules` exist for NestJS services, each with a conformance suite. Both touch every
request, so in Go they belong in the runtime that all services share.

## Decision

### MessagePack

1. **It is JSON in another form.** A body is turned into JSON before a handler sees it, and an answer into MessagePack after
   the handler is done. Validation, permissions, hidden fields and errors cannot differ, because no other code knows the
   format. The price is one more conversion, only for callers who ask for MessagePack.
2. **The codec is our own**, about 300 lines, as in NestJS. It reads only what JSON can say: no binary data, no extension
   types, no number that a JavaScript client would round. A library would accept these, and they would have to be refused again.
3. **The SDK's codec** (`packages/contracts/src/sdk/messagepack.generated.ts`) is now generated for every backend.

### Access rules

4. **The policies decide with the rules**, in `policy.Policies`. REST, gRPC, included records and live events all ask there, and
   so does the simulation. The code of a service sees no difference.
5. **Rules are read when a request needs them**, not by a timer, as in ADR 0072. Requests that arrive together share one read.
   Reads follow one another, so an old answer never replaces a newer one. A caller who goes away does not end the read for the
   others.
6. **The table, routes, limits, settings and the runbook** are those of ADR 0072.

## Security (STRIDE)

The controls of ADR 0072 and 0075 hold. What is special to Go:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A message with a key such as `__proto__` harms a JavaScript client that gets the record later | Refused, as in NestJS |
| Denial of service | A message claims 4 billion items, or nests without end | No room is made for a claim; at most 100 levels; the body limit applies first |
| Denial of service | The database is slow, and every request waits for its own read of the rules | One shared read, given up after 5 seconds |
| Elevation of privilege | The rules cannot be read, so a denied person gets in | The last known rules hold for 5 minutes, then the answer is 503 |
| Elevation of privilege | An old read finishes late and brings back a rule that was deleted | Reads follow one another |

## Disaster recovery

`access_rule` is in the backup and the restore check of every backend. `disaster-recovery/runbooks/access-rules.md` is now
generated for Go projects too: a restore can give access back to somebody who was denied since.

## Testing

The suites `messagepack` and `rules` run in CI on `go-store` and `go-tenant-store`. The runtime tests the codec against bytes
from the specification and with random input, and the rules on PostgreSQL: two replicas, conflicts, tenants, a database that
is gone, and many requests at once.
