# ADR 0117: Several Java services behind the gateway

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0035](0035-cross-service-references.md), [0046](0046-service-grpc-and-composition-gateway.md),
  [0097](0097-go-several-services.md), [0100](0100-native-java-backend.md)

## Context

The gateway, the composer, the realm, the Compose files and the Helm chart do not depend on the language of a service (ADR 0097). The check
of a record that another service owns does, and Java services could not make it. So a topology with Java services was refused.

## Decision

1. **Java services take the place of Go or NestJS services**, with the same names, routes, settings, answers and messages. The rules are
   those of ADR 0097: the token of the caller, before the transaction, each id once per request, over gRPC with `api.grpc` and over REST without it.
2. **The same pause for a service that is away**: 5 failures within 30 seconds, then one trial every 10 seconds, for gRPC and for REST.
3. **A gRPC connection is tried again at once.** The Java client of gRPC waits up to 2 minutes between its attempts to connect. Without
   a change, writes would answer 503 for that long after the owner is back. Each check resets that wait, and decision 2 limits the attempts.
4. **Work without a caller uses the account of the service** only inside `Request.current().asService().run(...)`.
5. **A project contains only what it needs.** A service without references has no client for them, no settings for them, and does
   not keep the token of the caller.
6. **The services can be mixed.** Java services were run against Go and NestJS services, as the asking and as the answering side. One
   configuration still gives all its services one language.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Something else answers as the owner | TLS in production, or an explicit exemption for a private network. Network rules let a service reach only the services that it points at |
| Tampering | A caller sends the question somewhere else | The address comes from the settings only, and the id is a checked uuid. Redirects are not followed |
| Repudiation | A write cannot be connected to its check | The request id and the trace go along |
| Information disclosure | A caller finds out about records that they may not read | The owner decides with the token of the caller. The answer says no more than a direct read would, and the record itself is not read |
| Information disclosure | The token or the secret gets into a log | The token is kept for one request, only in services with references. Neither is in an error or in the printed form of the settings |
| Denial of service | A slow owner holds up writes | One time limit for a check with its retries, no open transaction while waiting, and the pause of decision 2 |
| Denial of service | The identity provider sends an endless answer | At most 64 KB of it are read, within the same time limit |
| Elevation of privilege | A service uses its own rights for a caller | A check for a caller uses only the caller's token |

## Disaster recovery

No store is added. Backups, drills, `check-references.generated.sh` and the runbook `cross-service-references.md` are those of ADR 0097.

## Changes for every language

- `docs/topology.generated.md` and `.env.example` name the call for the service's own account in the language of the service. They named the
  one of NestJS in Go projects too.

## Not covered

- Topologies whose services have different languages, from one configuration.
- As in the other languages: deletes do not reach records of other services, and answers do not contain those records.

## Testing

The conformance suite `references` runs for both services. `tests/integration/service-references.test.mjs` starts two real services and
stops and starts the owner. The new fixture `java-micro-store` has the schema of `micro-store`. In CI it runs behind the real gateway, with
the composer, Keycloak and the admin screen, and on Kubernetes with the cluster-loss drill.
