# ADR 0050: Blob fields in object storage (S3-compatible)

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap)

## Context

`Blob`, `ImageBlob` and `AnyBlob` fields are stored as `bytea` and sent as base64 inside the JSON record.
That is fine for small files, but large files make every row, response, cache entry, backup and restore
heavier. go-duck can keep files in object storage. StackFoundry needs the same thing without new schema
syntax and without weakening its security defaults.

## Decision

`integrations.storage: s3` stores every binary field (`Blob`, `ImageBlob`, `AnyBlob`; not `TextBlob`) in an
S3-compatible bucket: AWS S3, SeaweedFS, Ceph, Garage, or Google Cloud Storage through its XML API. Without the
setting, nothing changes. For now it needs `mode: api`, tenancy `single` or `shared`, and Docker Compose
deployment; the generator refuses the other combinations with a message.

- **Database.** The field's column is `jsonb` holding `{ key, contentType, size, sha256 }`, never the bytes.
  File fields are always nullable (a record exists before its file). The record's JSON shows
  `image: { contentType, size, sha256 }` or `null`; the key is never shown. File fields leave the create and
  update DTOs, filters, GraphQL and gRPC.
- **Upload goes through the API.** `PUT /api/<resource>/{id}/<field>` takes the raw body. A content-type parser
  accepts raw bodies on these routes only; every other route still answers 415 for anything but JSON. The API
  checks `maxbytes` (413), refuses empty bodies (400), checks magic bytes for `ImageBlob` (PNG, JPEG, GIF, WebP;
  never SVG) and that `Content-Type` matches them (415), computes SHA-256, writes the object with
  `ChecksumSHA256` so the bucket verifies it, and only then points the row at it. If the row change fails, the
  new object is deleted. It needs the update permission and row scope, honours field write policies, and is
  audited as an update. Creating and updating a record never takes file bytes.
- **Download goes straight to the bucket.** `GET /api/<resource>/{id}/<field>` checks the read permission, row
  scope and field read policy, then answers 302 with a presigned GET URL. The URL lives
  `STORAGE_URL_TTL_SECONDS` (60 by default, at most 900), forces the stored content type and `no-store`, and
  uses `Content-Disposition: attachment` for anything that is not an image.
- **Delete.** `DELETE /api/<resource>/{id}/<field>` clears the field, then deletes the object. Deleting a record
  deletes its objects after the commit. A soft-deleted record keeps them, so a restore brings them back.
- **Keys** are `<resource>/<id>/<field>/<random uuid>`, under `t/<tenant id>/` (or `global/`) in multi-tenant
  projects. Every upload gets a new key; the replaced object is deleted after the commit. A failed delete is
  logged and leaves an orphan, which the recovery check lists.
- **Configuration** (env): `STORAGE_BUCKET` (required), `STORAGE_ENDPOINT` (empty = AWS), `STORAGE_REGION`,
  `STORAGE_ACCESS_KEY_ID` and `STORAGE_SECRET_ACCESS_KEY` (both or neither; neither = the platform role),
  `STORAGE_FORCE_PATH_STYLE`, `STORAGE_PUBLIC_ENDPOINT` (the host in presigned URLs),
  `STORAGE_URL_TTL_SECONDS`, `STORAGE_SERVER_SIDE_ENCRYPTION` (`AES256` by default on AWS, `aws:kms`, `none`).
  In production both endpoints must be https (or `STORAGE_TLS_EXEMPT_PRIVATE_NETWORK=true`), and endpoint URLs
  may not carry credentials. The API refuses to start otherwise.
- **Local and Compose.** SeaweedFS 3.97 (Apache-2.0) serves the S3 API. MinIO was the first choice, but its
  community edition no longer ships images on Docker Hub. The credentials file is written to tmpfs at start, a
  one-shot `storage-bucket` service creates the bucket, the container is read-only with all capabilities
  dropped, and the S3 port is published on the host loopback only, so presigned URLs work from a local browser.
- **Tests.** `tests/generated/storage/object-storage.test.ts` runs against a real S3 server in
  `TEST_STORAGE_URL` (CI starts SeaweedFS; it fails instead of skipping there). It covers checked uploads,
  downloads through the presigned URL, tenant keys, 400/403/404/413/415 cases, raw bodies refused elsewhere,
  replace, delete and record delete, and the recovery check below.

### Disaster recovery

- `disaster-recovery/storage/check-objects.generated.mjs` checks that every file a row names exists with the
  recorded size (exit 1 otherwise), and `--orphans` lists objects that no row names. Run it after any database
  or bucket restore, before traffic returns.
- `disaster-recovery/runbooks/object-storage-recovery.md`: bucket versioning, replication to a second region or
  account, noncurrent-version expiry no shorter than the database PITR window, Block Public Access, a least
  privilege key, and the restore order (database to T, bucket to T, then the check).
- Backups of the bucket itself are the provider's (versioning plus replication), not a generated script.

### STRIDE

| Threat | Control |
| --- | --- |
| Spoofing | Same JWT/OIDC checks as every request. Presigned URLs are signed by the server and expire quickly. |
| Tampering | Only the API writes. Keys are random and never chosen by clients. The bucket verifies SHA-256 on upload; the row keeps it. |
| Repudiation | Every upload and delete is in the audit log as an update of the record. |
| Information disclosure | The bucket is private. Downloads go through the read checks, URLs are short-lived, and keys are never shown. Non-images download as attachments with a fixed content type, and SVG is never accepted as an image, so no stored XSS. |
| Denial of service | `maxbytes` per field and the global body limit, plus the existing rate limits. Raw bodies are accepted on upload routes only. |
| Elevation of privilege | The bucket key needs only Put, Get and Delete on its bucket. Field write policies apply to uploads. |

## Not covered (later)

- Helm/Kubernetes wiring, full-stack UIs, and schema or database tenancy.
- A generic files API (attachments not tied to a field), direct browser uploads with presigned POST, malware
  scanning hooks, and binary fields on MongoDB documents.

## Consequences

Large files stop growing PostgreSQL, backups and responses. Generated apps gain one more store, and with it
one more backup, restore and drill step. Clients upload a file with one extra call after creating the record.

## Update: contract and SDK

The OpenAPI contract lists the file routes and a `StoredFile` schema. `GET /api/<resource>/{id}/<field>/url`
returns the same presigned URL as JSON, because a browser app cannot read a cross-origin redirect's `Location`
and an `<img>` cannot send the bearer token. The typed SDK gains `put<Field>(id, data, contentType)`,
`<field>Url(id)` and `remove<Field>(id)` per file field; uploads send the raw body with its own media type.

## Update: headers, and the check after a restore

SeaweedFS ignores the headers that a presigned link asks for, so `Content-Disposition` and `Cache-Control` are stored with the
object as well. `check-objects` refuses a database role that row-level security binds, because it would see no rows and report
success. Both are part of [ADR 0086](0086-go-file-storage.md).
