# ADR 0086: Files of records in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0050](0050-object-storage.md), [0078](0078-native-go-backend.md)

## Context

With `integrations.storage: s3`, `Blob` and `ImageBlob` fields are files in a private S3-compatible bucket. NestJS services have
this; Go services need the same routes, settings, limits and keys, so that either can take over the bucket of the other.

## Decision

1. **The contract is that of ADR 0050**: `PUT`, `GET` (302), `GET .../url` and `DELETE /api/<resource>/{id}/<field>`, the
   `STORAGE_*` settings, and keys that hold the tenant, the resource, the record and the field.
2. **One file, one place.** `record/files.go` checks and stores; the rules of the record (tenant, owner, permission, fields)
   are the ones every other change uses. An upload is one change of the record: versions, audit, events and cache follow.
3. **Objects are deleted after the transaction**, never before. If that fails, an object is left that no row names; the reverse,
   a row without its object, cannot come from the API.
4. **What a browser may do with a file is stored with the object**, not only in the link. Links can override
   `Content-Disposition`, but SeaweedFS, the server of our Compose file, ignores that. An uploaded HTML page would have opened
   under the address of the bucket. NestJS services had this fault and are fixed too.
5. **`api files [--orphans]`** compares rows and bucket after a restore, and ends with an error when a file is missing. It asks
   tenant by tenant, so it also works with a role that row-level security binds. The Node.js tool reads all tenants at once;
   with such a role it used to find no rows and report success. Now it refuses.
6. **A `files` suite for every language**, with an S3 server of its own choice (`TEST_STORAGE_URL`) and a bucket for each run.
7. **The client is in a package of its own** (`storage/s3`), which is part of the program only when a project keeps files.
8. **Turning storage on in an existing project** changes the column from `bytea` to `jsonb`, which PostgreSQL cannot convert. The
   migration now makes the column again. It is marked destructive and needs approval: copy the files out first.

Library: `github.com/aws/aws-sdk-go-v2`, the S3 client only.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody reads the bucket directly | The bucket is private; links are signed and end after `STORAGE_URL_TTL_SECONDS` (60) |
| Tampering | A file pretends to be an image | The first bytes decide, not the header; SVG is refused |
| Tampering | A caller chooses the key | Keys are made by the service; a file cannot be set in a JSON body |
| Repudiation | Nobody knows who replaced a file | Uploads and removals are in the audit log like any change |
| Information disclosure | A tenant or role sees the file of another one | The record is read with all its rules before a link is made; answers never show the key |
| Information disclosure | A stranger's page runs in a browser | Everything but images is saved, not opened, and nothing is kept in caches |
| Denial of service | Large uploads | `maxbytes` of the field (10 MiB without one) is enforced while reading |
| Elevation of privilege | The keys of the service open other buckets | It needs Put, Get and Delete on its bucket, and List only for `--orphans` |

## Disaster recovery

`disaster-recovery/runbooks/object-storage-recovery.md`: versioning and replication of the bucket, restoring both stores to one
moment, and `api files` as the check. The suite removes an object behind the back of the service and expects the check to name it.

## Not covered

- When a deleted record takes dependent records with it in the database, their files stay behind. `--orphans` lists them.
- Moving existing `bytea` values into the bucket; uploads that go straight to the bucket; scanning for malware.

## Testing

The runtime tests the rules with a store in memory and the client on a real server. The `files` suite runs in CI on
`go-tenant-store` and on `tenant-store` (NestJS), both with SeaweedFS. It has not run against AWS S3 itself.
