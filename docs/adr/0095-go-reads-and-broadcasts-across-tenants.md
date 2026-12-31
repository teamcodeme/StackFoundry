# ADR 0095: Reads and broadcasts across tenants in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0053](0053-federated-reads.md), [0073](0073-broadcasts.md), [0094](0094-go-tenant-databases.md)

## Context

With `tenancy.federation: true`, a platform administrator of a NestJS service can read the records of many tenants in one list, and save
one record in many tenants. Go services refused both.

## Decision

1. **The rules, routes, tables and settings are those of ADR 0053 and 0073.** A project can change between a NestJS and a Go service.
   Broadcasts that wait when it changes are delivered by the other one, because both name the record that is meant in the same way.
2. **A read across tenants is a transaction of its own kind** (`database.Across`): read-only, with the tenants that were asked for. The
   policies in PostgreSQL open the rows of these tenants in `@Federated` tables, and nothing else. The setting ends with the transaction.
3. **The service answers only for tenants in shared tables.** `/federated` is there with `tenancy.mode: shared`. In the other modes the
   records of a tenant are in another schema or database, and an entity can be broadcast only.
4. **A broadcast is saved like any other write** (`record.Service.Put`): validation, field rules, quotas, audit, events, cache and search
   of the tenant hold. The database of the tenant is found as for a request, so a tenant that was moved gets the record where it is now.
5. **Every replica delivers**, `BROADCAST_CONCURRENCY` tenants at a time. One statement claims a delivery, and it takes none for which a
   newer one waits or another one runs. When a service stops, deliveries that have begun may finish.
6. **An entity says only what it is**: `Federated` in its description, and `Broadcasts` with its unique fields and the references that a
   broadcast may not have. Everything else is in the runtime.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | An administrator of one tenant reads or writes others | `platform:federated` and `platform:broadcast` come only with the platform role of the token |
| Tampering | A read across tenants changes something | PostgreSQL refuses every write in its transaction |
| Tampering | A field name reaches the SQL | `match` is one of a list in the code, and values are bound |
| Repudiation | Nobody knows who read or sent | `federated.read` and `broadcast.requested` are in the audit log, and the tenant's own entry names the sender |
| Information disclosure | A list has records of a tenant that was not asked for | The policy in PostgreSQL compares every row with the tenants of the transaction |
| Information disclosure | Later requests on the same connection see other tenants | The setting is local to the transaction |
| Information disclosure | A list stays in the cache | Lists across tenants are never kept |
| Denial of service | A list over thousands of tenants, or as many deliveries at once | At most 1000 tenants in a list; `BROADCAST_CONCURRENCY` in each process |
| Elevation of privilege | A broadcast sets a field that the sender may not write | The field rules of the platform role hold, and the request is refused |

## Disaster recovery

Broadcasts and their results are in the shared database and in its backups. After a restore, deliveries that were open run again and give
the same records. The runbook `disaster-recovery/runbooks/broadcasts.md` is the one of NestJS services.

## Not covered

- Reads across tenants that have a schema or a database of their own, as in NestJS.

## Testing

The runtime tests both against PostgreSQL: which tenants a list has, that nothing can be written in it, order, retries, crashes, newer
versions, and a tenant with a database of its own. `go-tenant-store` and `go-hybrid-store` now have a `@Federated` entity and pass the
conformance suites of both features in the CI job `generated-go`.
