# ADR 0090: Go services on Google Cloud Run

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0067](0067-google-cloud-run.md), [0078](0078-native-go-backend.md)

## Context

ADR 0067 runs the container image that a project already has, so that every language can use the same files.

## Decision

1. **The same files for every language**: the service, the migration job, the deploy script, the test and the runbook. The command
   of the job (`/app/api migrate`) and the setting for a certificate authority of your own (`SSL_CERT_FILE`) come from the
   `Stack` of the language.
2. **Log lines carry `severity`**, next to `level`, because Google Cloud Logging reads that name. The generated definition of the
   service turns it on, as in NestJS services; elsewhere the logs do not change.
3. **The test starts the built program** with exactly the settings that the deploy script fills in, on a database of its own and as
   a role that owns nothing. With tenants, the service refuses any other role.
4. **AWS Lambda is still refused for Go**, now by its own name. It needs an adapter for each language.

## Security (STRIDE)

The threats and controls are those of ADR 0067. What differs for Go:

| Threat | Risk | Control |
|---|---|---|
| Information disclosure | Secrets in log lines, which now go to Google | `severity` is one of four fixed words; credentials in messages are removed as before |
| Elevation of privilege | The service signs in as the owner of the schema | The owner's address is a secret of the migration job only; with tenants the service does not start as such a role |

## Disaster recovery

`disaster-recovery/runbooks/serverless-recovery.md` covers a bad deploy, the loss of a region and a leaked secret. The deploy
script refuses to migrate without a backup.

## Not covered

- Nothing was deployed to a Google project: that needs an account (ADR 0067).
- gRPC, which the configuration refuses on Cloud Run for every language, because it opens one port.

## Testing

`tests/cli/serverless.test.mjs` checks the files of the fixture `go-run-store` (tenants, Keycloak, events, cache, files and jobs).
The CI job `generated-go-serverless` builds the service and runs the generated test.
