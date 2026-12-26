# ADR 0037: A read-only gRPC API

- Status: accepted
- Date: 2026-12-25
- Phase: P5 (part of #37)

## Context
`api.grpc` was planned since P1. Internal consumers (other services, data jobs) prefer a typed binary contract.
Like GraphQL (ADR 0036) it is a second way in and must not bypass any REST rule. gRPC adds two problems of its own:
it runs outside the HTTP stack (no Nest guards, no rate limiter, no helmet), and protobuf field numbers are the wire
contract, so they must never change once published.

## Decision
1. **Contract.** `packages/contracts/proto/api.generated.proto`: package `<project>.v1`, service
   `<Title>ReadService` with `Get<Entity>(id)` and `List<Entities>(page, size, sort)` per readable entity, messages
   with the scalar fields (binary, JSON and list fields stay on REST) and `Reference { id, label }`. Read-only.
2. **Stable field numbers.** `id` is 1; every other field's number is an FNV-1a hash of its name in 16..100015,
   skipping the reserved 19000-19999 range. Adding, removing or reordering fields never renumbers the others. Two
   names that hash to the same number fail generation with a rename hint.
3. **The same rules as REST, applied by hand.** Each call, in order: fixed one-minute rate limit per peer
   (`RATE_LIMIT_PER_MINUTE`), `authorization: Bearer` metadata verified by the REST `TokenVerifier` (missing or invalid
   tokens are audited), `<entity>:read` (public reads allowed to any authenticated caller), then the entity service's
   `findOne`/`findAll` inside `runWithContext`, so row owners, drafts, soft deletes and field redaction apply. Lists
   use `parseListQuery`, so page sizes and sort fields are validated as on REST; ids must be UUIDs.
4. **Errors.** HTTP exceptions map to gRPC codes (`NOT_FOUND`, `INVALID_ARGUMENT`, `PERMISSION_DENIED`,
   `UNAUTHENTICATED`, `RESOURCE_EXHAUSTED`, `UNAVAILABLE`); anything else is `INTERNAL` "Internal error." and logged.
5. **Transport.** Off unless `GRPC_ENABLED=true`. Production needs `GRPC_TLS_CERT_FILE` and `GRPC_TLS_KEY_FILE` unless
   `GRPC_TLS_EXEMPT_PRIVATE_NETWORK=true` (behind a TLS-terminating proxy). Requests are capped at 64 KiB and 100
   concurrent streams. Compose publishes 50051 on the host loopback only. The server loads the same contract from an
   embedded JSON descriptor, so no `.proto` file has to ship next to the build.
6. **Tenancy.** Single and shared. In shared tenancy the `x-tenant-id` metadata selects the tenant with the same
   rules as the REST `TenantGuard` (active tenant, membership unless the read is public, roles from the membership;
   optional for global entities), and RLS applies through the service. Schema and database tenancy are refused;
   Kubernetes (no Service port or NetworkPolicy yet) and gateway topologies (the gateway routes HTTP only) are refused.
7. **Tests.** Generated `tests/generated/grpc/grpc.test.ts` runs a real gRPC client against the listener: same
   record as REST, 401/403 equivalents with missing, foreign and under-privileged tokens, NOT_FOUND, bad ids and page
   sizes, a field behind a read policy left out, and (shared tenancy) tenant selection and isolation.

## Consequences
gRPC clients get a stable typed read API with the REST rules. Writes, streaming of change events (ADR 0031), the
gRPC reflection service, schema and database tenancy and gateway routing are follow-ups.

Update (Helm): with `deployment.kubernetes`, API components get a `grpc` container and Service port (50051,
`appProtocol: grpc`) and `GRPC_ENABLED=true`. The NetworkPolicy admits that port only from
`networkPolicy.grpcClients` peers, by default pods in the namespace labelled `stackfoundry.io/grpc-client: "true"`.
Calls inside the namespace are plaintext (`GRPC_TLS_EXEMPT_PRIVATE_NETWORK`) but every call still needs a bearer
token; set GRPC_TLS_CERT_FILE/GRPC_TLS_KEY_FILE for TLS, or use a service mesh with mTLS.

Update (health, ADR 0046 build 1): every listener also serves the standard `grpc.health.v1.Health/Check` without a
token (rate limited like other calls), answering SERVING from start-up until shutdown begins, for `""` or this
service's name; other names answer NOT_FOUND. `Watch` answers UNIMPLEMENTED. Generated clients and probes use it.
