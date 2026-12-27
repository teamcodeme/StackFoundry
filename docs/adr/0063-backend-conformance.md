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

## Consequences

- A new feature needs its contract tests in the shared suite in the same change.
- A mixed topology is safe, because services meet only through the contract.
- The suite needs real services in CI for each language, so CI time grows with each one.
