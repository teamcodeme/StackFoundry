# ADR 0115: Offline clients in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0077](0077-offline-clients.md), [0092](0092-go-offline-clients.md), [0100](0100-native-java-backend.md)

## Context

With `offline.entities`, a device keeps records and sends its changes later. NestJS and Go services have this; Java services refused
the setting. The client is part of the SDK and knows only the REST API, so a Java service that keeps the contract needs no other client.

## Decision

1. **The contract is that of ADR 0077**: `GET /api/sync`, the permission `sync:pull`, `Idempotency-Key`, `If-Match`, 410 and 412, and
   `SYNC_RETENTION_DAYS`.
2. **The database part is the same.** Triggers and tables come from the migrations that all languages share. A generator test compares
   the copy that the tests of the runtime use with them, including the body of the trigger function.
3. **`offline` reads records through the package `record`.** `Records.synced` returns the entities that a device may keep, and shows them
   with the code of a list. Tenants, owners, field policies and access rules hold without a second copy.
4. **A write and its terms are one transaction.** `Terms` reads the two headers and `Repeats` applies them. The revision that the client
   expects is compared after the row is locked, and the key becomes the id or the revision in the same transaction. Two sends of one
   create at the same time give one record: the second waits for the first.
5. **Only writes of one record have terms.** Bulk changes, record tools and your own code go through the same `Writer`, without them.
6. **A cursor has the same form in every language** (ADR 0092). A device goes on, or gets 410, when its service is replaced by one in
   another language.

## Security (STRIDE)

The tables of ADR 0077 and 0092 hold:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody asks for changes without a token | `GET /api/sync` needs a token and `sync:pull`, also where an entity is public |
| Tampering | A cursor is changed by hand | It is read strictly: size, members, types and the form of each value. It only says where to go on |
| Tampering | A write slips in between check and change | The row is locked before its revision is compared |
| Repudiation | A repeated write is counted twice | It has no second effect, and no second entry in the audit log |
| Information disclosure | An id of another tenant is sent as key of a new record | 409, without anything of that record |
| Information disclosure | Rights change between two requests | The cursor holds a fingerprint of tenant, rights and fields; another one gives 410 |
| Denial of service | Large pages, or old deletions that fill the table | At most 100 records per answer; deletions go after `SYNC_RETENTION_DAYS` and one day |
| Elevation of privilege | A device asks for a resource that its user may not read | 403 by name; without names, the answer holds only what the caller may read |

## Disaster recovery

As in ADR 0077: the rows of `sync_change` and `sync_state` are left out of backups, by the script that all languages share. After a
restore, devices get 410 and start again; changes that wait on them are sent then. Runbook:
`disaster-recovery/runbooks/offline-clients.md`.

## Not covered

- The limits of ADR 0077: tenancy `single` and `shared` only.
- MongoDB records, which Java services do not have yet.

## Testing

The runtime tests the walk, late transactions, repeated writes, restored databases, rights, retention and the form of cursors against
PostgreSQL. The `offline` suite runs in CI on `java-store` and `java-tenant-store`.
