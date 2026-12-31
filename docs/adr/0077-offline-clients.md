# ADR 0077: Offline clients

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0019](0019-react-and-typed-sdk.md), [ADR 0056](0056-ionic-angular-sdk.md), [ADR 0063](0063-backend-conformance.md)

## Context

go-duck describes offline sync in a design document: changes read from the PostgreSQL write-ahead log go to devices over a
WebSocket, devices write through REST, and with two changes of one record the server wins. Reading the log needs a
replication role and a process that must never stop, it knows nothing of permissions, and "the server wins" throws away work
without telling the person who did it.

## Decision

1. **`offline.entities` names what a device may keep** (`all`, or a list). It adds `GET /api/sync`, two headers on single
   writes, and `OfflineClient` in the SDK.
2. **The database records what changed.** Triggers keep one row per record in `sync_change`, in the transaction of the change,
   so bulk changes, jobs and SQL by hand count too. A row says that a record changed, not how.
3. **`GET /api/sync` reads the records through the services, as the caller.** A device holds exactly what the API would show
   its user. Without a cursor it gives every record, then only changes. A record that is deleted or no longer visible comes as
   `record: null`.
4. **No change is passed by.** Changes are ordered by transaction id, and only those older than every running transaction are
   given out. Ordering by time or by a sequence would lose a transaction that commits late.
5. **410 means: start again.** It comes when the database was restored, when the caller's permissions, tenant or fields
   changed, or when the device was away longer than `SYNC_RETENTION_DAYS` (90).
6. **Devices write through the normal routes**, so validation, permissions, audit and events stay as they are.
   `Idempotency-Key` makes it safe to send a write twice: it becomes the id of a new record, and the revision of a changed one.
   `If-Match` refuses a change (412) when somebody else changed the record first.
7. **A conflict is never decided silently.** The change stays on the device, marked, until the application chooses `server` or
   `device`, or its `onConflict` does. A change that the API refuses stays too, with the reason.
8. **The client has no dependencies.** It keeps records in IndexedDB (browsers, installed web apps, Ionic). `OfflineStore` has
   three methods, so SQLite in a desktop application takes one table. Tabs of one browser take turns.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A device asks as somebody else | The same token as every route; it is never stored by the client |
| Tampering | A changed cursor opens other records | A cursor only says where to go on. Records are read with the permissions of the caller, changes with the tenant of the request |
| Repudiation | Changes made offline appear without an author | They are normal writes in the audit log, one entry also when sent twice |
| Information disclosure | A role is taken away, but the device keeps the records | The next sync answers 410, and the client removes what does not come again |
| Information disclosure | A lost or shared device | The copy is as safe as the device: IndexedDB is not encrypted. `clear()` at sign-out, a store name per person, and `offline.entities` without sensitive entities |
| Denial of service | Devices fetch everything again and again | Pages of at most 100 records, the rate limit of the API, one index scan for "nothing new" |
| Elevation of privilege | An idempotency key names a foreign record | The record is read as the caller, with its row owner and tenant: 404, or 409 for a record of another tenant |

## Disaster recovery

`sync_change` and `sync_state` describe one database. Backups leave out their rows, so a restored database has a new name and
devices start again. After point-in-time recovery or a failover the PostgreSQL timeline does the same. Changes that wait on
devices are sent after the restore. Runbook: `disaster-recovery/runbooks/offline-clients.md`.

## Limits

- Tenancy `single` and `shared`, one API. Not yet: schema, database and hybrid tenancy, gateway topologies, MongoDB records.
- A label of a referenced record is as of the last change of the record that shows it. Keep the referenced entity too.
- A long write transaction holds back later changes, for as long as it runs.
- Files in object storage are not kept on the device. Lists on the device are not filtered or sorted by the client.
- A browser may clear IndexedDB when space runs out, iOS also after weeks without a visit. `navigator.storage.persist()` asks
  it not to. Changes that were not sent are lost then.
- The application itself (its pages) needs a service worker to start without a connection. That is not generated yet.

## Testing

Since [ADR 0092](0092-go-offline-clients.md) the `offline` suite holds every language to this contract, and Go services have the feature.

Every deployment that turns it on gets tests against PostgreSQL: paging, changes during the first fetch, a transaction that
commits late, repeated and simultaneous writes, stale revisions, another tenant, missing permissions, a restored database, and
the SDK client with lost answers and conflicts. The IndexedDB store is tested with `fake-indexeddb`. By hand: two tabs of real
Chromium against a running API, 10,000 records on the device, and a backup restored into an empty database.
