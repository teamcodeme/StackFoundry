# ADR 0106: MessagePack and access rules in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0072](0072-access-rules-at-runtime.md), [0075](0075-messagepack.md),
  [0082](0082-go-messagepack-and-access-rules.md), [0100](0100-native-java-backend.md)

## Context

`api.messagepack` and `security.accessRules` exist for NestJS and Go services, each with a conformance suite. Java services
refused both settings.

## Decision

1. **Behaviour, tables, routes, limits, settings and the runbook** are those of ADR 0072, 0075 and 0082.
2. **MessagePack is JSON in another form.** `Call` turns a body into the same values that a JSON body gives, and the server turns an
   answer into MessagePack after the handler is done. No handler, rule or check knows the format. Problems are always JSON.
3. **The codec is our own** (package `msgpack`). It reads only what JSON can say. A library would accept binary data, extension types
   and numbers that a JavaScript client rounds, and they would have to be refused again.
4. **The policies decide with the rules**, in `Policies`. REST, gRPC, included records, live events and the simulation all ask there.
5. **Rules are read when a request needs them**, not by a timer. Requests that arrive together share one read, which has a thread of
   its own and is given up after 5 seconds. Reads follow one another, so an old answer never replaces a newer one. How old the rules
   are is measured with a clock that never goes back, not with the time of day.

## Security (STRIDE)

The controls of ADR 0072 and 0075 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A message with a key such as `__proto__` harms a JavaScript client that gets the record later | Refused, as in NestJS and Go |
| Tampering | Bytes that are not UTF-8 become other text | Refused; the decoder replaces nothing |
| Repudiation | Nobody knows who changed a rule | Every change needs a reason, names its author and is in the audit log |
| Denial of service | A message claims 4 billion items, or nests without end | No room is made for a claim; at most 100 levels; the body limit applies first |
| Denial of service | The database is slow, and every request waits for its own read of the rules | One shared read, given up after 5 seconds |
| Elevation of privilege | The rules cannot be read, so a denied person gets in | The last known rules hold for 5 minutes, then the answer is 503 |
| Elevation of privilege | An old read finishes late and brings back a rule that was deleted | Reads follow one another |
| Elevation of privilege | Somebody opens the permission to manage rules, or locks the administrators out | No rule applies to it, to public permissions or to those of the platform |

## Disaster recovery

`access_rule` is in the backup and the restore check of every backend. `disaster-recovery/runbooks/access-rules.md` is generated for
Java projects too: a restore can give access back to somebody who was denied since.

## Testing

The suites `messagepack` and `rules` run in CI on `java-store` and `java-tenant-store`. The runtime tests the codec against bytes from
the specification and with random changes to them, and the rules on PostgreSQL: two replicas, conflicts, tenants, a table that cannot be
read, and many requests at once. A generator test checks that a project without these settings has nothing of them.
