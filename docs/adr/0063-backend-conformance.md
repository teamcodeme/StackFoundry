# ADR 0063: One feature contract for every backend language

- Status: Accepted
- Date: 2026-12-27
- Phase: P5
- Builds on: [ADR 0060](0060-v1-backend-languages.md)

## Context

Every feature has to work the same in NestJS, Go, Java and Python. The generated tests of today start the NestJS app
inside the test process and reach into its data source, so they cannot test a service written in another language.
Rewriting them for each language would give four suites that drift apart.

## Decision

1. **The contract is what a client, a broker or an operator can see**, not how the code does it: HTTP, GraphQL and gRPC
   answers, event envelopes, database tables and policies, metric names, log fields, environment variables, health
   routes, exit codes of the recovery scripts. [backend-conformance.md](../architecture/backend-conformance.md) lists
   the features and is the only list of them.
2. **One black-box suite.** `tests/conformance` in the generated project gets the address of a running service, its
   database and its broker from the environment. It imports nothing of the service. Every backend runs the same files,
   generated from the same IR.
3. **NestJS goes first.** The suite is made from the HTTP parts of today's suites and must pass on NestJS before the Go
   generator starts. White-box tests that need the inside of a language stay with that language.
4. **What does not depend on the language is generated once**: PostgreSQL migrations with their policies and triggers,
   the OpenAPI, AsyncAPI and protobuf files, the gateway, the realm, Compose, Helm, backup, restore and runbooks.
   Another backend uses these files; it does not make its own.
5. **No silent gaps.** A backend declares its features in the capability registry. The compiler refuses a config that
   asks for a feature the chosen language does not have yet, and names it. A language is supported when it passes the
   suite for every feature marked "required".

## The suite (2026-12-31)

`tests/conformance` holds plain Node programs without dependencies. `npm run test:conformance` starts the service with the
command in `model.generated.json`, or with `CONFORMANCE_COMMAND`, and talks to it over HTTP only.

- **The contract is the judge.** Every answer that any test gets must be one that the OpenAPI document names: status,
  content type and body, without unknown fields.
- **The model says what to test**: entities, policies, features and valid values, taken from the same IR as the service.
- **The database is only an address.** The suites make tenants, members and records through the API. The one exception:
  with a database for each tenant, the owner's provisioning command runs, because the API must not be able to do it.
- **The service signs in as in production**, with a role that owns nothing.

| Suite | Covers |
|---|---|
| access, rules | tokens, roles, owner rows, field rules, rules changed at runtime |
| records, lifecycle | create to delete, filters, sorting, references, versions, soft delete, drafts, archive, history |
| tools, reports | export, clone, impact, timeline, anonymize, aggregates, trends, pivot, bulk changes |
| tenancy | isolation in every mode, membership, suspended tenants, broadcasts |
| events | live events over SSE and WebSocket: order, resume, tenants, roles, limits; needs a broker ([ADR 0080](0080-go-events-between-services.md)) |
| grpc | gRPC and gRPC-Web: the same records and rules as REST, health, tenants, broken and large requests ([ADR 0081](0081-go-grpc.md)) |
| http, limits | headers, problem+json, CORS, body size, health, rate limits |
| cache | answers that show every change at once, belong to one tenant and caller, and are encrypted in the server |
| files | what may be uploaded, who may read it and through which links, and that nothing is left behind or missing |
| search | that a record is found soon after a change, never by those who may not see it, and again after the index is lost |
| graphql | the read API: the records and rules of REST, references, fragments, variables, and what one question may cost |
| ask | questions in plain language, with a stand-in for the provider: what it is told, what a plan may do, and what one question may cost ([ADR 0091](0091-go-questions-in-plain-language.md)) |
| offline | sync and safe writes: every change once, nothing of others, repeated writes, stale revisions ([ADR 0092](0092-go-offline-clients.md)) |
| messagepack, operations | the second format, metrics, jobs, status, usage |

**Not in it yet:** event consumers and sagas, and services that refer to another service. Their tests still start NestJS in process. Each moves here before the
first other backend claims the feature. That a job runs once over several replicas cannot be seen from outside with one
service; each backend tests it itself.

To see that the suite notices faults, five were put into built copies: no audience check, wrong sort direction, wrong
content type of errors, no membership check, `If-Match` ignored. It missed the membership check, because the roles stopped
the caller later with the same status. A test that a stranger gets the same answer for a real and an unknown tenant now
finds it. On its first run the suite found a real fault: MongoDB records ignored `sort=id,desc`.

| Threat | Control |
|---|---|
| Spoofing: the test key is accepted elsewhere | a new key for each run, published on 127.0.0.1 only and never written to disk |
| Tampering: the suites change real data | nothing runs without a named database; the runner says it must be one to throw away |
| Information disclosure: secrets in the log | tokens and keys go to the tests through the environment, never on a command line |
| Elevation: a too powerful role hides a fault | CI runs the service as a role without ownership and without `BYPASSRLS` |

## Consequences

- A new feature needs its contract tests in the shared suite in the same change.
- A mixed topology is safe, because services meet only through the contract.
- The suite needs real services in CI for each language, so CI time grows with each one.
