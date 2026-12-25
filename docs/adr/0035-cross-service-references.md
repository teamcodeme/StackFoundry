# ADR 0035: References between microservices

- Status: accepted
- Date: 2026-12-25
- Phase: P5 (part of #39)

## Context
ADR 0027 refused every relationship between entities of different services (`NK3019`), so a gateway topology could
only hold plain uuid fields such as `OrderLine.productId`, with nothing checking them. JHipster leaves this to the
developer. Each service has its own database, so a foreign key or a join across services is impossible, and copying
the other service's records would create a second, stale system of record.

## Decision
1. **Allowed shape.** A one-way `ManyToOne` or `OneToOne` from the entity that stores the reference to an entity of
   another service: `relationship ManyToOne { OrderLine{product required} to Product }`. Inverse fields, display
   fields, `ManyToMany` and `OneToMany` (whose JDL form always has a collection side) still fail with `NK3019`, with
   the reason in the message.
2. **Storage.** The owning service gets a uuid field `<field>Id` (`productId`) with no foreign key. Requests and
   responses use it as for any uuid field, with the same filters.
3. **Checked on every write, with the caller's token.** Create, replace and update that set the reference call
   `GET <service>/api/<resource>/<id>` **before** the transaction starts, forwarding the caller's bearer token, the
   request id and the trace context. The other service applies its own roles, row owners and soft deletes, so a
   caller can only point at records they may read. 2xx accepts; 404 refuses with 400 (unknown record); 403 refuses
   with 400 (may not read); 401 refuses with 400 and says the token needs the `<service>-api` audience; anything
   else, a timeout (`REFERENCES_TIMEOUT_MS`, 3 s) or a network error answers 503. Redirects are not followed, and
   the response body is never read. Nothing is cached.
4. **Credentials.** The raw token is kept in the request context only in services that hold references, only to
   forward it, and is never logged or stored. Services never call each other with their own credentials.
5. **Transport.** `REFERENCE_<SERVICE>_URL` defaults to `http://<service>-api:3000` on the edge network; it must be a
   plain base URL, and https in production unless `REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK=true`. Compose and the
   Helm chart set the exemption: in Kubernetes the NetworkPolicies let a service reach only the APIs it references
   (egress), and let only those services in (ingress).
6. **No cascades.** The referenced service does not know who points at its records. Deleting a referenced record
   leaves the id in place (an order line still says which product it was).
7. **Disaster recovery.** `disaster-recovery/federation/check-references.generated.sh` (read-only, audited, exit 2
   when something dangles) lists references that no longer resolve, through the gateway with a token that may read
   the targets. Runbook `cross-service-references.md` covers restores of either side, deletes and outages, and
   recommends backing up services on the same schedule.
8. **Tests.** Generated `tests/generated/federation/references.test.ts` runs against a local stub of the other
   service (`t.remote` in the test app): token forwarding, unknown and unreadable records, outages, PATCH and
   anonymous requests, each checking that nothing was stored when refused.

## Consequences
A write that sets a reference costs one extra HTTP round trip and fails while the other service is down; writes that
don't set one are unaffected. Tokens must carry the audiences of every service they reach (Keycloak adds a client to
`aud` when the user holds its roles). Expanding referenced records in responses, batch checks, and references from
the gateway's own entities are follow-ups.
