# ADR 0054: Serverless deployment on AWS Lambda

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap)

## Context

go-duck can deploy a generated API as serverless functions. StackFoundry generates a long-running NestJS server on
Fastify for Docker Compose (ADR 0011) and Kubernetes (ADR 0029). Some teams want a pay-per-request deployment
without a cluster. The serverless output must keep every security default of the HTTP server and must not invent a
second code path for requests.

## Decision

`deployment.serverless: aws-lambda` adds an AWS Lambda deployment next to Docker Compose. Without the setting,
nothing changes.

- **One app.** `apps/api/src/serverless/lambda.generated.ts` builds the app with the same `createApp` as the HTTP
  server (helmet headers, CORS allow-list, validation, problem+json, request ids, trusted-proxy hops, body limit),
  calls `app.init()` and wraps the Fastify instance with `@fastify/aws-lambda` 6.4.2. The started app is cached per
  Lambda instance. A failed cold start is not cached, so the next invocation tries again. `shutdown()` closes it
  for tests.
- **Secrets.** `APP_SECRETS_ARN` names one Secrets Manager secret holding a JSON object of environment variables
  (`DATABASE_URL`, `JWT_SECRET` and the rest of `.env.example`). The handler reads it once, at cold start, with the
  function role. Keys must be upper-case names with string values. A variable that is already set wins, so the
  secret cannot override the deployment settings (`NODE_ENV`, `TRUST_PROXY`, `CORS_ORIGINS`). No secret is ever in
  the function configuration or the template.
- **Template.** `infrastructure/serverless/template.generated.yaml` is an AWS SAM template: Node.js 22 on arm64,
  an HTTP API with throttling (burst 200, 100 requests per second) and access logs, the function in private subnets
  (parameters), reserved concurrency (default 20) so the instances cannot exhaust the database connection limit,
  `TRUST_PROXY=1` (API Gateway is the one proxy), API docs off, X-Ray tracing, 90-day log retention, and a policy
  that only reads the one secret.
- **Packaging.** `infrastructure/serverless/package.generated.sh` builds the API and copies `dist` with production
  dependencies only (`npm install --omit=dev --ignore-scripts`) into `infrastructure/serverless/.build`.
- **Migrations** never run from Lambda. They run before each deploy with the existing safe-migrate script.
- **Test.** `tests/generated/serverless/lambda.test.ts` invokes the handler with API Gateway HTTP API (payload 2.0)
  events and a local stand-in for Secrets Manager. It checks the readiness route, the security headers,
  problem+json, a 401 without a token, that the secret is read once, and that it does not override a set variable.
- **Disaster recovery.** The function keeps no state, so the database runbooks still set the RPO and RTO.
  `disaster-recovery/runbooks/serverless-recovery.md` adds a bad-deploy rollback, region loss (deploy the same
  template in the recovery region with the replicated secret), and secret rotation.

### Refused for now

The generator refuses these combinations with a message:

- `mode: fullstack` (the web apps need a static host), `deployment.kubernetes` together with serverless, and gateway
  topologies (one API per deployment).
- `integrations.messaging` and `integrations.search`: the outbox relay, event consumers and the search indexer need a
  long-running process. `integrations.cache` and `persistence.document` are not wired yet.
- `api.grpc`: API Gateway does not carry a gRPC listener to Lambda.
- `tenancy.mode: database`: one connection pool per tenant database does not fit short-lived instances.
- `security.level: high` with `security.secrets.provider: env`: high security on Lambda needs
  `aws-secrets-manager`. Serverless is also the one deployment where `aws-secrets-manager` is allowed without
  Kubernetes.

## Security (STRIDE)

| Threat | Risk | Control |
| --- | --- | --- |
| Spoofing | Forged client address in `X-Forwarded-For` | `TRUST_PROXY=1`: only the entry API Gateway wrote is trusted (trusted hop count, PR 104) |
| Spoofing | Calls without a token | Same guards as the HTTP server; the generated test checks the 401 |
| Tampering | Changed code or dependencies | Exact versions from the catalog, `--ignore-scripts`, bundle built from a tagged commit |
| Repudiation | Unlogged requests | HTTP API access logs (request id, source IP, status), the app's audit log, 90-day retention |
| Information disclosure | Secrets in function configuration or logs | Secrets only in Secrets Manager, read with a policy for one secret; keys validated; never logged |
| Information disclosure | API docs exposed | `API_DOCS_ENABLED=false` in the template |
| Denial of service | Request floods, database connection exhaustion | HTTP API throttling, reserved concurrency, body limit, per-client rate limit in the app |
| Elevation of privilege | Secret overriding deployment settings | Set variables win; only upper-case string keys are accepted |

## Consequences

- Teams can deploy the API to Lambda with `sam deploy` and keep the same tests and security defaults.
- Per-instance connection pools still count against the database limit; reserved concurrency or RDS Proxy is
  needed at scale (the runbook says so).
- Other providers (Google Cloud Functions, Azure Functions) and the refused integrations can follow the same
  pattern later.

## Later

[ADR 0099](0099-go-aws-lambda.md) adds Go services, the rights to the bucket of file fields, and the authority of the database certificate.
