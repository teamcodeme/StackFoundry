# ADR 0092: Offline clients in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0077](0077-offline-clients.md), [0078](0078-native-go-backend.md)

## Context

With `offline.entities`, a device keeps records and sends its changes later. NestJS services have this. The client is part of the
SDK and knows only the REST API, so a Go service that keeps the contract needs no other client.

## Decision

1. **The contract is that of ADR 0077**: `GET /api/sync`, the permission `sync:pull`, `Idempotency-Key`, `If-Match`, 410 and 412, and
   `SYNC_RETENTION_DAYS`.
2. **The database part is the same.** Triggers and tables come from the migrations that all languages share. The runtime has a copy for
   its tests, and a generator test compares the two, with the body of the trigger function.
3. **`offline` reads records through the package `record`.** `Records.Kept` returns the entities that a device may keep. Tenants, owners,
   field policies and access rules hold without a second copy.
4. **A write and its terms are one transaction.** The revision that the client expects is compared after the row is locked, and the key
   becomes the id or the revision in the same transaction. Two sends of one write at the same time give one change.
5. **A cursor has the same form in every language.** The client starts again only on 410. When a service is replaced by one in
   another language, its devices go on or get 410, never a 400 that they cannot get past.
6. **The SDK client and the runbook are files of the project, not of a language.** Every backend with this feature gets them.

## Security (STRIDE)

The table of ADR 0077 holds. In addition:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A cursor is changed by hand | It is read strictly: size, form and each value. What it can choose is only where to go on |
| Tampering | A write without a check slips in between check and change | The row is locked before its revision is compared |
| Information disclosure | An id of another tenant is sent as key of a new record | 409, without anything of that record |
| Information disclosure | Rights change between two requests | The cursor holds a fingerprint of tenant, rights and fields; another one gives 410 |
| Denial of service | Old deletions fill the table | They are removed after `SYNC_RETENTION_DAYS` and one day |

## Disaster recovery

As in ADR 0077: the rows of `sync_change` and `sync_state` are left out of backups, by the script that all languages share. After a
restore, devices get 410 and start again; changes that wait on them are sent then. Runbook:
`disaster-recovery/runbooks/offline-clients.md`.

## Not covered

- The limits of ADR 0077.
- MongoDB records and the other tenant modes, which Go services do not have yet.

## Testing

The runtime tests the walk, late transactions, restored databases, timelines and retention against PostgreSQL. The `offline` suite
runs in CI on `go-store`, `go-tenant-store`, `demo-store` and `tenant-store`. By hand: two `OfflineClient`s of the SDK against `go-store`,
with lost answers to create, change and delete, and a conflict.
