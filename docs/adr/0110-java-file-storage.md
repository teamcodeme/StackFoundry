# ADR 0110: Files of records in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0050](0050-object-storage.md), [0086](0086-go-file-storage.md), [0100](0100-native-java-backend.md)

## Context

With `integrations.storage: s3`, `Blob` and `ImageBlob` fields are files in a private S3-compatible bucket. NestJS and Go services
have this; Java services refused the setting.

## Decision

1. **The contract is that of ADR 0050 and 0086**: the same routes, `STORAGE_*` settings, keys and rules, so a Java service can take
   over the bucket of a NestJS or Go service, and the other way round.
2. **An upload is a change of the record** like any other (`record/RecordFiles`): tenant, owner, permission, fields, version, audit,
   events and cache follow. Objects are deleted only after the transaction is committed.
3. **No multipart requests.** The body of `PUT` is the file, and it is read only after the caller was checked and up to the limit of
   the field. Spring's `MultipartFile` writes uploads to a folder first, which a read-only container does not have.
4. **Uploads carry a checksum that every server understands**: SHA-256, or MD5 for Google Cloud Storage. The SDK's own default, a
   CRC32 at the end of the body, is refused by several S3-compatible servers, so it is turned off.
5. **The time limit is ours**: 45 seconds for an upload, 15 for anything else, 2 for the health check, retries included.
6. **`java -jar target/api.jar files [--orphans]`** compares rows and bucket tenant by tenant, in each place where a tenant may live
   (shared tables, its schema, its database). It exits with an error when a file is missing.
7. **The client is in a package of its own** (`platform.storage.s3`). A project without storage has neither it nor its libraries.

Libraries: `software.amazon.awssdk:s3`, and `sts` for services whose platform gives them a role (EKS). The asynchronous HTTP client is
left out.

## Security (STRIDE)

The controls of ADR 0086 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | The SDK finds other credentials than the ones meant | With keys in the settings only those are used; without them only the role of the platform |
| Tampering | An upload arrives damaged | The server compares the checksum and refuses it |
| Information disclosure | The configuration is printed, with the keys of the bucket | They are not part of the text of the settings |
| Denial of service | Uploads fill the memory or the disk | Reading stops at the limit of the field; nothing is written to disk |
| Denial of service | The bucket does not answer | Each call ends; the caller gets 503 and the record stays as it was |

## Disaster recovery

As in ADR 0086: `disaster-recovery/runbooks/object-storage-recovery.md` restores database and bucket to one moment, and the `files`
command is the check. The suite removes an object behind the back of the service and expects the check to name it.

## Not covered

- What ADR 0086 does not cover: files of records that the database deletes with another one (`--orphans` lists them), moving existing
  `bytea` values, uploads straight to the bucket, and scanning for malware.

## Testing

The runtime tests the rules with a store in memory and the client on a real server. The `files` suite runs in CI on
`java-tenant-store` with SeaweedFS. It has not run against AWS S3 or Google Cloud Storage itself, nor with the role of a platform.
