# ADR 0067: Google Cloud Run

- Status: Accepted (Diya chose "Add Google Cloud Run only" next to AWS Lambda, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0054](0054-serverless-aws-lambda.md), [ADR 0050](0050-object-storage.md)

## Decision

1. **`deployment.serverless: google-cloud-run` runs the container image that already exists.** There is no handler and no
   extra dependency, so a Go, Java or Python backend gets the same files. Lambda needs an adapter for each language.
2. **Two files and a script** in `infrastructure/serverless/`: the service, the migration job, and a deploy script that
   fills in what differs between environments, makes a backup, runs the job, and replaces the service only when the job
   succeeded. `--render` prints the files and changes nothing.
3. **What was tested is what runs.** The image is named by digest, and each secret by the version that is newest at the
   deploy. A new instance next week cannot start with other code or another password.
4. **Work between requests keeps one instance.** With messaging, search or metering, one instance always runs with its
   processor. Without them the service goes down to zero.
5. **It fits where Lambda does not**: events, search, a cache, documents and the status API work. Refused are gRPC (Cloud
   Run opens one port), a database for each tenant (one pool for each does not fit instances that come and go), web apps
   and Kubernetes in the same project.
6. **Files in Google Cloud Storage** use its S3-compatible interface. `STORAGE_CHECKSUM` says how the store checks an
   upload. For `storage.googleapis.com` the default is `md5`, which that interface documents; elsewhere `sha256`.

## Security

| Threat | Control |
| --- | --- |
| Spoofing: a caller without a Google identity reaches the API | Intended: the API authenticates every request itself. `INGRESS` can close the public address |
| Spoofing: a made-up client address | `TRUST_PROXY` is a number of hops, never `true`. The runbook says how to check it behind a load balancer |
| Tampering: a value breaks out of the YAML | The script checks every value against a list of allowed characters, tested |
| Tampering: a damaged upload | The store compares the checksum and refuses it |
| Repudiation: who deployed what | Google's audit log, with the image digest in the backup description |
| Information disclosure: secrets in files | Only names and versions of Secret Manager entries, tested |
| Elevation: the service changes the schema | The owner's address is a secret of the migration job only, under a second service account |
| Denial of service: more instances than the database can serve | `MAX_INSTANCES` times five connections, and a pool size that is set |

## Recovery

`disaster-recovery/runbooks/serverless-recovery.md` covers a bad deploy, the loss of a region and a leaked secret. The
service stores nothing itself. The deploy script refuses to migrate without a backup.

## What is not proven

The generated test starts the API as its own process with exactly the settings of the service, and checks the rendered
files. Nothing was deployed to a Google project, and no upload went to a real Cloud Storage bucket: both need an account.
