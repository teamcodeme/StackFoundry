# ADR 0073: Broadcasts to many tenants

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0053](0053-federated-reads.md), [ADR 0058](0058-hybrid-tenancy.md), [ADR 0063](0063-backend-conformance.md)

## Context

Some records are the same for every tenant: a price list, a tax code, a standard category. With tenants in separate schemas or
databases there is no shared row to point to, so somebody has to write the record in each tenant. go-duck's `@Federated` does
this with `POST /<entity>/broadcast`, an outbox and a worker. ADR 0053 built the reading half and left the writing open.

## Decision

With `tenancy.federation: true`, a `@Federated` entity gets `POST /api/<resource>/broadcast` in every multi-tenant mode:

```
{ "match": "sku", "record": { ...the whole record... }, "tenants": ["<id>", ...] }   -> 202
```

1. **`match` names a unique field.** Ids differ between tenants, so a unique value says which record is meant. A tenant that has
   it gets it replaced (as with PUT), the others get it created. An entity without a unique field cannot be broadcast.
2. **The request stores, the replicas deliver.** `broadcast` keeps the record, `broadcast_delivery` one row for each tenant.
   Without `tenants` it goes to every tenant that is active now; tenants that come later do not get it.
3. **Each tenant has its own result**: `succeeded`, `failed` with the reason, `skipped` (not active any more) or `superseded`.
   One tenant never stops the others. There is no "all or nothing" over separate databases, and the API does not pretend so.
4. **The newest version wins.** A delivery is not started when a newer one for the same record and tenant exists, and two never
   run at the same time. This is one condition in the query that claims work, so retries and crashes cannot break it.
5. **At least once.** A delivery holds a lease and is tried again after a crash. Saving the same record twice gives the same
   record. Temporary errors are tried up to eight times, later each time; an answer such as 400 fails at once.
6. **The entity service saves.** Validation, quotas, audit, events, search and cache work as for a normal write. The audit log
   of the tenant names the person who sent the broadcast.
7. **Nothing is dropped silently.** The request is refused when the record is not valid, names a record of one tenant (a
   reference), or sets a field that the platform role may not write.
8. **Following it**: `GET /api/platform/broadcasts`, `/{id}`, `/{id}/deliveries`, and `POST /{id}/retry` for the tenants that
   failed or were skipped.

`@Federated` is now allowed in schema, database and hybrid tenancy, for broadcasts. Reading across tenants still needs shared
tenancy. There, an entity that could do neither is refused with the reason.

### Compared with go-duck

go-duck copies the raw row to every database a person's roles name, and marks requests to stop loops. Here only a platform
administrator can broadcast, the tenant's own rules apply, and deliveries do not cause new broadcasts, so there is no loop.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A tenant administrator writes to other tenants | `platform:broadcast` is a platform permission: only the platform role of the token grants it |
| Tampering | A field name reaches the SQL | `match` comes from a list in the code, values are bound |
| Repudiation | Nobody knows who changed a tenant's record | `broadcast.requested` in the audit log, and the sender in the audit log of the change |
| Information disclosure | The stored record is read by a tenant | The tables have no tenant API; platform role only; removed after BROADCAST_RETENTION_DAYS |
| Information disclosure | One tenant sees data of another | Each delivery runs with one tenant selected, with row-level security as in a request |
| Denial of service | Thousands of tenants use up the connections | BROADCAST_CONCURRENCY for each process |
| Elevation of privilege | A broadcast sets fields nobody may set | Field policies of the platform role apply and are reported |

## Disaster recovery

Both tables are in the backup of the control database and in the restore check. After a restore, waiting deliveries go out
again. When one tenant is restored to an older time, broadcast its records again with `tenants`. The runbook is
`disaster-recovery/runbooks/broadcasts.md`.

## Regeneration

Removing the last `@Federated` drops both tables, so the plan asks for `--approve drop-table:broadcast_delivery` and
`--approve drop-table:broadcast`.

## Limits

- Not for entities with drafts, owner rows or a required reference to a tenant's record, not for MongoDB documents, and not on
  AWS Lambda, which does no work between requests.
- Records cannot be deleted by a broadcast. That would remove data in every tenant with one call.
- A process that stops for more than five minutes in the middle of a delivery and then goes on can still write an old version.
- What a tenant changed in the record itself is overwritten by the next broadcast.

## Testing

Generated and run on PostgreSQL in shared, schema, database and hybrid tenancy (one tenant of the pool, one with its own
database): create and replace, two replicas, order, a dead process, giving up, a suspended tenant, a reached quota, refused
requests, permissions and audit.
