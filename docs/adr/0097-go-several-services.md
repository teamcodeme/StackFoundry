# ADR 0097: Several Go services behind the gateway

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0027](0027-service-assignment.md), [0035](0035-cross-service-references.md), [0046](0046-service-grpc-and-composition-gateway.md),
  [0059](0059-managed-gateway.md), [0078](0078-native-go-backend.md)

## Context

A gateway topology has a gateway, a composer, and a project for each service. The gateway and the composer talk to services over REST,
so the language of a service does not matter to them. One part of a service does depend on it: a record may point at a record of another
service (`OrderLine.productId`), and each write asks the owner whether the caller may read that record. Go services could not do this, so
a topology with Go services was refused.

## Decision

1. **The gateway, composer, managed gateway, realm, Compose files and Helm chart are the same for every language.** Go services take the
   place of NestJS services in them. A service can change its language and keep its name, routes, settings and database.
2. **References are checked as in ADR 0035 and 0046**: with the token of the caller, before the transaction, over gRPC with `api.grpc`
   and over REST without it. The answers, messages and `REFERENCE*` and `SERVICE_*` settings are those of NestJS services.
3. **Each id is asked about once per request**, also in a bulk write.
4. **A service that is away is left alone for a while.** After 5 failures within 30 seconds, writes answer 503 at once, and one trial goes through
   every 10 seconds. A caller who gives up does not count as a failure. NestJS services do this for gRPC only.
5. **A project compiles only what it needs.** The gRPC client is in a service that has references and `api.grpc`. A service without
   references has neither the client nor the settings, and does not keep the token of the caller in memory.
6. **The contract names the answer 503** for writes that check a reference. It was missing for every language.
7. **All services of a topology have one language for now**, because the configuration has one `backend`. The services themselves can be
   mixed: a test runs Go and NestJS services against each other in all four combinations.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Something else answers as the owner | TLS in production, or an explicit exemption for a private network. Network rules let a service reach only the services that it points at |
| Tampering | A caller sends the question somewhere else | The address comes from the settings only, and the id is a checked uuid. Redirects are not followed |
| Repudiation | A write cannot be connected to its check | The request id and the trace go along |
| Information disclosure | A caller finds out about records that they may not read | The owner decides with the token of the caller, as for a direct read. The answer says no more than that read would |
| Information disclosure | The token gets into a log or another service | It is kept for one request, only in services with references, and never logged. Addresses may not carry credentials |
| Information disclosure | An error shows an internal address | The caller gets a fixed message with the name of the service |
| Denial of service | A slow owner holds up writes | One time limit for a check with its retries, no open transaction while waiting, and the pause of decision 4 |
| Elevation of privilege | A service uses its own rights for a caller | A check for a caller uses only the caller's token. The account of the service is for work without a caller |

## Disaster recovery

No store is added. Each service has its own backups, drills and tenants, as before. `check-references.generated.sh` lists ids whose record
is gone after one side was restored, and the runbook `cross-service-references.md` says what to do. The cluster-loss drill deletes a
cluster with both Go services and rebuilds it from encrypted backups.

## Changes for every language

- `deploy/kind/up.generated.sh` waits with `kubectl rollout status`. Helm 4 reported a release as failed after 4 seconds, while a pod was
  starting and 6 minutes were allowed.

## Not covered

- Topologies whose services have different languages, from one configuration.
- As in NestJS: deletes do not reach records of other services, and answers do not contain those records.

## Testing

The new conformance suite `references` runs for every language. A stand-in for the other services, over REST or gRPC, notes what it is asked
and gives each possible answer. `tests/integration/service-references.test.mjs` starts two real services: a product is made in one, an order
line in the other, and the owner is stopped and started again. The fixture `go-micro-store` has the schema of `micro-store`. In CI it runs
behind the real gateway, with the composer, Keycloak and the admin screen, and on Kubernetes with the cluster-loss drill.
