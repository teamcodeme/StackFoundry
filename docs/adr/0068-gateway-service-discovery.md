# ADR 0068: The gateway finds services in Kubernetes

- Status: Accepted (Diya asked for one gateway that every microservice can connect to, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0059](0059-managed-gateway.md), [ADR 0062](0062-gateway-admin-screen.md)

## Context

The managed gateway knows the services it was generated with. A company has more than one project, and each one is
generated and deployed on its own. To offer the data of another project, someone had to regenerate the gateway.

## Decision

1. **Both sides say yes.** `gateway.discover: [namespaces]` on the project with the gateway, and
   `gateway.discoverableBy: [namespaces]` on the project with the services. Both are empty by default.
2. **The Service is the registry.** The Helm chart puts the label `stackfoundry.io/gateway-catalog=v1`, the environment
   and an annotation with the names of resources and fields on each API's Service. The composer lists these Services every
   30 seconds. It reads names, never data.
   - Considered: Consul or Eureka. One more store to run, secure and back up, for what Kubernetes already knows.
   - Considered: services register themselves at the gateway. Every backend language would need a client, and the gateway
     would have to trust what a caller says about its own address.
   - Considered: a custom resource. It needs rights over the whole cluster to install. A label needs none.
3. **Found is not connected.** A person with `gateway:admin` connects a service. That stores its catalog; only then can an
   API use it, under the name `<service>.<namespace>`. Nothing is published by connecting.
4. **What was connected stays until a person changes it.** If the other project adds, removes or changes a field, the page
   shows the difference. Taking it over is refused while an API needs something that is gone.
5. **A token for each service.** The composer uses the client `composer-discovery` and asks for the client scope
   `<service>.<namespace>`. The token names one service as audience and holds the read roles of that service only.
6. **The other project gives the right to read.** `infrastructure/keycloak/allow-gateway.generated.sh` makes the scope and
   gives the roles. `--revoke` removes them. Both projects use the same realm.

It works with backends of any language: the label and the read roles are the whole contract.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A service pretends to be another one to collect the gateway's token | A token is valid at one service only, so a stolen one opens nothing else; the address is built from the Service's name, an ExternalName or a headless Service is refused, a person connects it |
| Tampering | Another team writes odd things into the annotation | Names, operators and sizes are checked, everything unknown is dropped, and the stored copy is used, not the live one |
| Repudiation | Nobody knows who connected a service | Connect, update and disconnect are in the audit log |
| Information disclosure | The gateway reads more than it should; the catalog tells too much | Read roles per entity; `gateway.exclude`, owner-scoped records and fields with a read policy are not offered; the annotation holds names only |
| Denial of service | A huge annotation or a slow API of the cluster | Limits on size, pages and time; the search runs beside the traffic, and a failed one changes nothing |
| Elevation of privilege | The composer's Kubernetes token is misused | It may only list Services, in the named namespaces, through a Role and not a ClusterRole; it lasts an hour; NetworkPolicies on both sides |

Listing Services shows all Services of the namespace, also those that are not offered. It shows no Secrets or ConfigMaps.

## Disaster recovery

`gateway_service` is in the store's backup, restore and drill. After a restore, connected services work without a new
search. If a service moved to another namespace, connect it there and change the APIs that use it.

## Limits

- One cluster and one realm. Services in another cluster or realm are not found.
- Reading only, like all APIs made at runtime (ADR 0059).
- The catalogs of one service may take 200,000 bytes, because Kubernetes limits annotations. Use `gateway.exclude`.

## Testing

Generated tests cover finding, connecting, changing and losing a service, and odd annotations. CI runs the Keycloak script
and connects a real service in Chromium with a stand-in for the Kubernetes API. The kind job checks that the composer finds
the services with its own token, Role and NetworkPolicy.
