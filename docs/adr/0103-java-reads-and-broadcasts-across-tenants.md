# ADR 0103: Reads and broadcasts across tenants in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0053](0053-federated-reads.md), [0073](0073-broadcasts.md), [0095](0095-go-reads-and-broadcasts-across-tenants.md), [0102](0102-java-tenant-databases.md)

## Context

With `tenancy.federation: true`, a platform administrator of a NestJS or Go service can read the records of many tenants in one list, and
save one record in many tenants. Java services refused both. Broadcasts are also the first work that a Java service does beside its
requests, and scheduled jobs, events and search will need the same.

## Decision

1. **The rules, routes, tables and settings are those of ADR 0053 and 0073.** A project can change its language. Broadcasts that wait
   then are delivered by the other service, because all of them name the record that is meant in the same way.
2. **A read across tenants is a transaction of its own kind** (`Database.across`): read-only, with the tenants that were asked for. The
   policies in PostgreSQL open the rows of these tenants in `@Federated` tables, and nothing else. The setting ends with the transaction.
3. **The service answers only for tenants in shared tables.** `/federated` is there with `tenancy.mode: shared`. In the other modes an
   entity can be broadcast only.
4. **A broadcast is saved like any other write** (`RecordService.put`), as a request of its own with the tenant and the sender in it:
   validation, field rules, rules of the project, quotas and audit hold, and the database of the tenant is found as for a caller.
5. **Work beside the requests is a `Loop`.** It works, waits, and works again, or at once when it is woken. A failure is logged and
   does not end it. When the service stops, work that has begun may go on for 20 seconds, at the same time as the last requests, and
   nothing new begins. The service interrupts work only after that, because an interrupt closes a connection in the middle of a statement.
6. **Each tenant has a virtual thread of its own**, `BROADCAST_CONCURRENCY` at a time. The rule of ADR 0095 for claims holds.
7. **Errors of the database no longer name values.** PostgreSQL adds the values of the record to some errors, such as those of a unique
   field. The service logs errors, and a broadcast keeps them, so the driver now leaves this part out.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | An administrator of one tenant reads or writes others | `platform:federated` and `platform:broadcast` come only with the platform role of the token |
| Tampering | A read across tenants changes something | PostgreSQL refuses every write in its transaction |
| Tampering | A field name reaches the SQL | `match` is one of a list in the code, and values are bound |
| Repudiation | Nobody knows who read or sent | `federated.read` and `broadcast.requested` are in the audit log, and the tenant's own entry names the sender |
| Information disclosure | A list has records of a tenant that was not asked for | The policy in PostgreSQL compares every row with the tenants of the transaction |
| Information disclosure | Later requests on the same connection see other tenants | The setting is local to the transaction |
| Information disclosure | Personal data is in the log or in the result of a delivery | Errors of the database come without the values of the record |
| Denial of service | A list over thousands of tenants, or as many deliveries at once | At most 1000 tenants in a list; `BROADCAST_CONCURRENCY` in each process |
| Denial of service | A mistake in a rule of the project ends the sender | The error is the result of that one delivery |
| Elevation of privilege | A broadcast sets a field that the sender may not write | The field rules of the platform role hold, and the request is refused |

## Disaster recovery

Broadcasts and their results are in the shared database and in its backups. After a restore, deliveries that were open run again and give
the same records. The runbook `disaster-recovery/runbooks/broadcasts.md` is the one of the other languages.

## Not covered

- Reads across tenants that have a schema or a database of their own, as in the other languages.

## Testing

The runtime tests both against PostgreSQL: which tenants a list has, that nothing can be written in it, order, retries, crashes, newer
versions, and a tenant with a database of its own. `java-tenant-store` and `java-hybrid-store` now have a `@Federated` entity and pass the
conformance suites of both features in the CI job `generated-java`.
