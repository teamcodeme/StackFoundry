# ADR 0099: Go services on AWS Lambda

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0054](0054-serverless-aws-lambda.md), [0063](0063-backend-conformance.md), [0078](0078-native-go-backend.md)

## Context

ADR 0054 runs NestJS services on AWS Lambda behind an HTTP API of API Gateway. It was the last thing that Go services refused.

## Decision

1. **The same template, packaging script name and runbook for every language.** The runtime, what it starts and how the bundle is built
   come from the `Stack` of the language. For Go that is `provided.al2023` on arm64 and one program called `bootstrap`.
2. **The program finds out itself that Lambda started it**, from the address of the runtime API that only Lambda sets. Then it takes events
   in place of a port. The same program still serves the API in Docker, and migrates.
3. **An event becomes an ordinary request for the same handler**, with the official library `aws-lambda-go`. Limits, access rules, headers
   and errors are therefore the same. Only HTTP APIs and function URLs (payload 2.0) are taken; other events are an error.
4. **Bytes stay bytes.** An answer that is not valid UTF-8 is sent as base64, whatever its content type says.
5. **Settings from one secret** of AWS Secrets Manager, read when an instance starts, as in ADR 0054. A setting of the function wins.
6. **Spans are sent before each answer leaves**, because Lambda freezes the instance afterwards. This costs time in each traced request.
7. **What needs work between requests stays refused**, by the same rules as for NestJS services.
8. **Only a project for Lambda has this code in its program.**

## Security (STRIDE)

The threats and controls of ADR 0054 hold. What is new or different:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller invents an address with `X-Forwarded-For` | `TRUST_PROXY=1`: only the entry that API Gateway wrote counts |
| Tampering | A path with an escaped `?` adds a query | The path and the query of the event are never joined and read again |
| Information disclosure | A secret that cannot be read ends up in the log | Errors name the setting and never repeat the text |
| Information disclosure | A certificate check is turned off because Amazon RDS has its own authorities | The bundle can carry their certificates (`OwnAuthority=true`), so the check can stay on |
| Elevation of privilege | The function can reach other buckets | Its role has rights to the one bucket of the parameter `StorageBucket` |

## Disaster recovery

The function keeps no state. The runbook `serverless-recovery.md` covers a bad deploy, the loss of a region and a leaked secret, and the
drills of the database run as for every service.

## Changes for every language

- With file fields, the template has the parameter `StorageBucket` and gives the function its rights. Before, they had to be added by hand.
- The template turns off the metrics port, which nothing could read there.
- The parameter `OwnAuthority`, and `infrastructure/serverless/certificates/authority.pem`, which the packaging script copies.

## Not covered

- Nothing was deployed to an AWS account.
- Answers of more than 6 MB, which Lambda cannot carry. Large exports have to be asked for in parts.
- REST APIs of API Gateway (payload 1.0), which NestJS services accept.

## Testing

`go-lambda-store` has tenants, files, GraphQL, MessagePack, offline clients, access rules and traces. Its generated test starts the program
with the settings of the template and stand-ins for the runtime API of Lambda and Secrets Manager. The conformance suites run through the
same stand-in, so every request is an event, except the suite that reads the metrics port. `cfn-lint` checks the template.
