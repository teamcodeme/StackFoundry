# ADR 0059: Managed gateway (APIs, copies and clients at runtime)

- Status: Accepted (Diya asked for one dynamic gateway, 2026-12-27); core done, plans, versions, analytics and the admin
  screen follow
- Date: 2026-12-27
- Phase: P5 (go-duck parity; WSO2 API Manager is the reference for concepts)
- Extends: [ADR 0046](0046-service-grpc-and-composition-gateway.md) (composer), [ADR 0028](0028-gateway-topology.md)

## Context

The composer serves composed APIs from files: every new API is a commit, a generation and a deployment, and its clients
exist only in the realm import. The gateway should also be managed while it runs: make a custom API, make an open or a
closed copy of an existing one (a warehouse API without its internal fields), and give a partner a client id and a
secret for chosen APIs.

## Decision

`gateway.management: true` (default false; topologies with `auth.mode: keycloak` only) adds this to the composer:

1. **One gateway.** nginx stays the only entry. It sends `/api/compose/`, `/open/` and `/api/gateway/` to the composer
   and everything else to the owning service. Composition files keep working next to APIs made at runtime.
2. **Definitions are data, never code.** A definition is a `composition` (the ADR 0046 format) or a `copy` of one
   resource with a field allowlist. It is checked against a catalog written by the build, which leaves out
   `gateway.exclude`, owner-scoped entities and fields with a read policy. A definition can name only services, resources
   and fields of the catalog; there is no way to give a URL. A test holds the CLI's and the runtime's checks together.
3. **Copies only read.** They call the service with the composer's own account (`service:<entity>:read`), so a copy can
   never do more than list and get.
4. **Lifecycle** as in WSO2: draft, published, blocked, deprecated (with a `Deprecation` header), retired. Every saved
   change is a revision; bringing one back makes a new revision.
5. **Store.** A PostgreSQL database of its own, reached only by the composer. A change, its audit entry and the new
   state revision commit together. Every replica polls the revision and swaps a complete snapshot, so a published API
   needs no restart. When the store is down, the APIs keep being served as they were and management answers 503.
6. **Clients.** The composer makes a confidential client in Keycloak with the client-credentials grant only, and returns
   its secret once; neither the store nor a log has it. An assigned API is a client role `api:<name>` of `composer-api`,
   given by a hardcoded-role mapper. The gateway also checks the assignment in its own store on every call, so taking an
   API away works at once and not when a token expires.
7. **Block list.** A client, a user or an address range can be refused for all these APIs, with a reason and an optional
   end.

## Security (STRIDE)

| Threat | Control |
|---|---|
| Spoofing | Management needs a verified token for `composer-api` with the realm role `gateway:admin`, which no client gets from the realm import. Client addresses come from the trusted proxy hops only. |
| Tampering | Strict bodies with known keys; optimistic revisions; the app's database role owns no table and may not change the audit log or past revisions. |
| Repudiation | Every change has an audit entry with actor, action, target and request id in the same transaction. Previews and refused calls are logged. |
| Information disclosure | Field allowlist checked against the catalog; secrets are returned once, `no-store`, and never logged or stored. |
| Denial of service | Edge limits; an open API needs its own rate limit; caps on APIs, clients, blocks, body size, steps and time; store and Keycloak calls time out. |
| Elevation of privilege | The composer cannot give roles of services or of the realm through its API: it only touches clients it made (attribute `stackfoundry.managed`) and only roles `api:<name>`. |

**Remaining risk.** Keycloak has no finer right for making clients than `manage-clients`. Whoever steals
`COMPOSER_ADMIN_CLIENT_SECRET` could use it outside the composer to make clients with other roles. Treat it like an
administrator's password: keep it in the secret store, rotate it, and allow Keycloak's admin API from the composer only.

## Disaster recovery

`disaster-recovery/gateway/` has encrypted backups, a restore script, a runbook and a drill for the store, with the
project's RPO and RTO. Client secrets are in Keycloak, whose database is backed up with Keycloak.

## Consequences

- The composer is no longer stateless when managed. Without `gateway.management` nothing changes.
- The store is a separate database to run and back up.
- `TRUST_PROXY` as a number of hops did not work in the composer: all callers behind the gateway shared one address and
  one rate limit. This is fixed here for every topology.
- Not included yet: client plans and quotas shared by replicas, versions side by side, analytics, request checking, the
  admin screen, and copies that write.

## Verified

- Generated tests on PostgreSQL 17 with two replicas and a stub identity provider.
- End to end with Keycloak 26.4, the catalog service and the composer: make a copy, publish it, make a client, call the
  API with it, take the API away, block, and roll back.
- The generated Compose store, migration, composer and nginx images: routes, database rights and network isolation.
- The restore drill of the gateway store.
