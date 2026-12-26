# ADR 0046: Service-to-service gRPC and the composition gateway

- Status: accepted (2026-12-26, Diya); build 1a (#98) and 1b done
- Date: 2026-12-26
- Phase: P5 (part of #39, follows ADR 0028, 0035, 0037 and 0043)

## Context
Diya asked (2026-12-26) for three things, with go-duck as the reference:

1. Services of a topology talk to each other over **gRPC**, and those calls must be stable. A stack that can't serve
   gRPC well (PHP, for example) needs an equivalent.
2. The gateway is a **normal gateway plus a composition gateway**. Someone picks two or more APIs (REST, GraphQL or
   gRPC), maps and joins their fields, and publishes the result as a new API. Example: owners come from an identity
   service and warehouses and stock from a warehouse service; together they make one "owner overview" API.
3. A composed API can be **open** at the gateway while the services behind it stay closed. The gateway then calls
   them with its own credentials. **Keycloak** holds a role per API, and clients get those roles.

Today:
- Each service has a read-only gRPC API (ADR 0037) that is now reachable in Kubernetes (PR 95).
- Services check each other's records over REST, with the caller's token (ADR 0035).
- The gateway is nginx (ADR 0028, 0043). It routes and authenticates but can't join responses.

Diya agreed to these choices on 2026-12-26:
- Compositions are defined in files now. The visual composer comes in Studio (P6).
- nginx stays at the edge, with a generated Node composition gateway behind it.
- Open APIs are opt-in, one by one, and always have rate limits, a field allowlist and audit logs.
- Keycloak roles and clients are generated into the realm import at build time. The console manages them later.
- The open MongoDB PRs are finished first.

## Decision

### A. Calls between services
1. **Contracts.** Each service keeps publishing `packages/contracts/proto/api.generated.proto`. When one service
   calls another, the topology build generates a typed client from the target's contract:
   `apps/api/src/clients/<target>.client.generated.ts`. Each read method returns plain objects.
2. **One call API, two transports.** Each backend declares a capability, `rpc: grpc | rest`. NestJS and Go serve gRPC.
   PHP/Laravel serves REST with the proto3 JSON mapping of the same messages. The generated client picks the
   transport from the target's capability, so call sites don't change if a service moves to another stack.
3. **Credentials.** There are two modes, chosen per call site:
   - `caller`: forward the caller's token. This is the ADR 0035 behaviour and stays the default for reference checks.
   - `service`: use the calling service's own Keycloak service account (client credentials). The token is cached
     until 30 s before it expires. This mode is for work no user is waiting on, such as event consumers, sagas and the
     composition gateway. Each service account gets only the `<entity>:read` roles its call sites need. The build
     works these out and writes them into the realm import.
4. **Stability.** Every client gets:
   - A deadline on every call (`RPC_TIMEOUT_MS`, default 3 s).
   - Retries only for reads and only on `UNAVAILABLE`, at most 2, with exponential backoff and jitter.
   - A circuit breaker per target. It opens after 5 failures in 30 s and tries one call again after 10 s.
   - One long-lived channel per target, with keepalive.
   - Request id and `traceparent` sent as metadata.
   - Metrics per target and method: latency, codes and breaker state.
   Each server also adds the standard `grpc.health.v1` service, and Kubernetes probes and the client both use it.
5. **References over gRPC.** The ADR 0035 reference check calls `Get<Entity>` when the target serves gRPC and
   falls back to REST otherwise. The status mapping stays the same.
6. **Security in transit.** Inside a namespace, traffic is plaintext but restricted: NetworkPolicy plus a token on
   every call (PR 95). `security.serviceTls: mtls` adds cert-manager certificates and makes TLS on the listener
   mandatory. Compose uses the private edge network.
7. **Scope.** Calls between services stay reads. Writes go through REST or events and sagas (ADR 0031, 0042).

### B. Composition gateway
1. **Placement.** A new generated Node (Fastify) service, `composer`, runs behind nginx. nginx routes
   `/api/compose/*` (callers must sign in) and `/open/*` (open APIs) to it. Everything else is unchanged.
2. **Definitions.** Each composed API lives in `compositions/<name>.composition.yaml`. The config lists the folder
   under `gateway.compositions`. Example:
   ```yaml
   name: owner-overview
   method: GET
   path: /owners/{ownerId}/overview
   exposure: authenticated        # or open
   roles: [api:owner-overview]    # generated into Keycloak; clients are granted it below
   rateLimit: { perMinute: 60 }
   steps:
     owner:      { service: identity,  call: GetOwner,       with: { id: "{path.ownerId}" } }
     warehouses: { service: warehouse, call: ListWarehouses, with: { ownerId: "{owner.id}", size: 100 } }
     stock:      { service: warehouse, call: ListStockItems, forEach: "{warehouses.items}", with: { warehouseId: "{item.id}" } }
   response:
     owner: { id: "{owner.id}", name: "{owner.name}" }
     warehouseCount: "{count(warehouses.items)}"
     warehouses:
       forEach: "{warehouses.items}"
       fields: { id: "{item.id}", name: "{item.name}", stockCount: "{count(stock[item.id].items)}" }
   clients:
     - { clientId: partner-portal, grant: client_credentials }
   ```
   A step's `call` names a gRPC method, a REST operation (`GET /api/warehouses`) or a GraphQL query of a service in
   the topology.
3. **Checked at generate time.** Services, operations and fields must exist in the contracts. Expressions must point
   at earlier steps. There can be no cycles. Every `forEach` has a bound (at most 100 items, 10 calls at once).
   Types must match. An open API can't select tenants freely: in shared tenancy it must name a fixed tenant, or it is
   refused. Errors use new `NK31xx` codes that point at the line.
4. **Runtime.**
   - Steps that don't depend on each other run in parallel.
   - Every step has a deadline. The whole request has a budget (default 5 s).
   - Each source is either `required` (the API answers 503 problem+json with `Retry-After`, as in ADR 0043) or
     `optional` (the value is `null` and a `Composition-Partial` header is set).
   - Only the fields mapped in `response` leave the gateway. That mapping is the field allowlist.
   - Caching per API (Redis TTL) is off by default.
5. **Authentication.**
   - `authenticated` APIs check the caller's Keycloak token and require the API's role (`api:<name>`). Steps then
     forward the caller's token (`as: caller`, the default) or use the composer's service account (`as: service`).
   - `open` APIs take no token. They always use the composer's service account, and the build refuses them without
     `rateLimit`. They audit every call: client address, API, outcome and latency, never response bodies.
6. **Keycloak.** The realm import gains:
   - A role `api:<name>` for each composition.
   - The clients listed under `clients`, with those roles.
   - A `composer` service-account client that has only the read roles its steps need.
   The console manages these later.
7. **Contract and tests.**
   - The composer publishes an OpenAPI document for every composition.
   - Generated tests run each composition against stub services: happy path, a missing role, open-API rate limits,
     an optional source down, a required source down, and fields left out of the mapping that must not leak.
   - CI runs micro-store with one composition end to end.
8. **Disaster recovery.** The composer is stateless, and its definitions are in git. The runbook covers rotating the
   service-account secret and running with the composer down: nginx answers 503 for `/api/compose` and `/open`, and
   the services stay reachable.

### C. Order of work (one PR each)
1. gRPC health service, generated clients with deadline, retry and breaker, and reference checks over gRPC.
2. Service accounts (client credentials) and the roles the build works out in the realm import.
3. Composer service: file format, validation, runtime, authenticated APIs.
4. Open APIs, Keycloak API roles and clients.
5. Compose, Helm and kind wiring, plus a micro-store composition in CI.
6. P6: the visual composer in Studio writes the same composition files.

## Consequences
- Services get typed, bounded and observable calls with a REST fallback for stacks without gRPC.
- New APIs can be built from existing ones without changing any service, and opening one is an explicit,
  rate-limited, audited choice.
- The composer is one more service to run, but it holds no state.
- Writes through compositions, GraphQL output from the composer, and the console's Keycloak management are
  follow-ups.

## Build 1b (2026-12-26)
With `api.grpc` in a gateway topology, the reference checks of ADR 0035 call `Get<Target>` on the other service's
gRPC listener (`REFERENCE_<SERVICE>_GRPC_ADDR`, default `<service>-api:50051`), with the caller's token, request id
and trace context as metadata. The client is generated with a minimal descriptor (only the `id` field; protobuf
skips the rest). Each check has a deadline (`REFERENCES_TIMEOUT_MS`), UNAVAILABLE is retried twice with backoff
and jitter, and a breaker per service fails fast for 10 s after 5 failures within 30 s. Production needs
`REFERENCES_GRPC_TLS=true` or the private-network exemption. Compose reaches `<service>-api:50051` on the edge
network. In Kubernetes, referencing pods carry `stackfoundry.io/grpc-client: "true"` and get egress to the target's
gRPC port. Without `api.grpc` the checks stay on REST. The gateway still routes HTTP only. micro-store now has
`api.grpc: true`. The generated references test serves the same stub over gRPC and adds a retry and breaker test.

## Build 2 (2026-12-26)
Service accounts, as decided in A.3, with these choices:
- **Roles.** A service that references another service's entity gets the role `service:<entity>:read` (kebab entity
  name). The owning service adds that role to the entity's read roles, and to `rowsBypass` when rows are
  owner-scoped, because a service account owns no rows. Public reads need no role. Nothing else is granted. On an
  existing project the widening shows in the security diff and needs `--approve access:<entity>:read`.
- **Realm import.** With `auth.mode: keycloak` the topology root gets `infrastructure/keycloak/realm.generated.json`:
  - every policy role;
  - a `<service>-api` audience client per service, with every login flow off;
  - a `<service>-service` client for each caller: client credentials only, `fullScopeAllowed: false`, an audience
    mapper per target, and a service-account user with exactly its roles.
  The client secret is the placeholder `${<SERVICE>_SERVICE_CLIENT_SECRET}`, which Keycloak fills from its environment
  at import, so no secret is in git. With `oidc` the same clients and roles are listed in the topology doc.
- **Runtime.** `ServiceAccount` (`federation/service-account.generated.ts`) runs the client-credentials grant with HTTP
  Basic (`SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET` of 32+ characters, and `SERVICE_TOKEN_URL`, which defaults to
  the Keycloak token endpoint and must be https in production). It caches the token until 30 s before it expires, runs
  one refresh at a time, and drops the token when a target answers 401/UNAUTHENTICATED. The account is used only
  inside `runAsService(fn)` (AsyncLocalStorage). A user's request always forwards the user's token, so the account can
  never widen what a user reaches. Without a configured secret, service-mode calls answer 503.
- **Tests.**
  - The generated references test checks that a check with neither a caller nor `runAsService` is refused, that two
    checks inside `runAsService` share one token, and that a user's request still sends the user's token.
  - CI imports the realm into a real Keycloak 26.4 and checks the `orders-service` token. A wrong secret is refused.
    The token carries the `catalog-api` audience and only `service:product:read`. catalog, trusting that Keycloak,
    answers 200 for products, 403 for categories and 403 for a create.
- Typed clients with `as: caller | service` (A.1, A.3) move to build 3, where the composer is their first user.

## Build 3 (2026-12-26)
The composer service, for authenticated APIs over REST:
- **Files.** Every `compositions/<name>.composition.yaml` at the topology root is one API. The folder is fixed for
  now; a `gateway.compositions` config key can come with Studio. The file has:
  - `name`, `path`, `exposure`, `rateLimit` (default 60/min) and `timeoutMs` (default 5 s);
  - `steps`, each with `service`, `call` (`GET /api/<resource>/{expr}` or `GET /api/<resource>`), `query`,
    `optional` and `as`;
  - `response`, made of values, objects and `forEach` over `{<list step>.items}`.
  Expressions are `{path.x}`, `{step.field}`, `{item.field}` and `{count(list)}`.
- **Checked at generate time.** Errors name the file and the key, and nothing is written when there is one. The CLI
  checks:
  - the file shape (strict keys);
  - that the service owns the resource;
  - query keys are `<field>.<op>`, `page`, `size` (at most 100) or `sort`;
  - every field exists on the entity, or is a page field for a list;
  - path parameters exist, and `item` is used only inside `forEach`;
  - no step uses itself, and there is no cycle;
  - names and paths are unique, and the file name matches the API name.
  `exposure: open` and `as: service` are refused until build 4. gRPC and GraphQL calls come later; REST covers
  every service today.
- **Generated.** `apps/composer/`: plain Node ESM with Fastify and jose (pins from the NestJS catalog), with no build
  step.
  - The runtime is the same for every project: `engine`, `server`, `config` and `main`. Only
    `compositions.generated.json` differs, and it is the model the CLI checked.
  - Steps run in dependency order, and independent ones run in parallel. Each call gets
    `min(COMPOSER_STEP_TIMEOUT_MS, budget left)` and no redirects are followed.
  - Ids are URL-encoded, lookups read own properties only, and lists are capped at 100.
  - A required source that fails answers 503 with `Retry-After: 5`. 404 from it gives 404, and 401/403 gives 403. An
    optional source becomes null and the response carries `Composition-Partial`.
  - Tokens are checked against the `composer-api` audience, and the API's `api:<name>` role is required. The caller's
    token is forwarded. Each API and client address has a fixed-window rate limit.
  - Errors are problem+json. Each request writes one structured log line: API, status, latency, request id, and the
    failing source, never bodies.
  - The Dockerfile runs as an unprivileged user.
- **Keycloak.** The realm gains `composer-api` (an audience client with no login flow) and an `api:<name>` role per
  API.
- **Tests.** The generated `tests/compositions.test.generated.mjs` runs every API against stub services and test
  keys. It covers:
  - the mapped fields only (stubs add a marker field that must not appear);
  - the token being forwarded;
  - 403 without the role, and 401 without a token or with another audience;
  - each source down (optional gives 200 and partial, required gives 503);
  - the rate limit, and an unknown path.
  The CLI tests cover the plan and nine refusals. CI installs, audits, lints and tests the composer in the
  microservices job.
- **Not yet (done in build 5).** The nginx route `/api/compose/*`, compose, Helm and kind come with build 5, so the composer is not
  deployed by this build.

## Build 4 (2026-12-26)
Open APIs, the composer's own account, and API clients:
- **Open APIs.** `exposure: open` is served at `/open/<path>` with no token. The checks:
  - it needs `rateLimit`, per client address;
  - every step uses the composer's own account, and an explicit `as: caller` is refused;
  - it has no `api:<name>` role and no `clients`.
  Every call logs the API, the client address, the status, the latency and the failing source, never bodies. A
  token a caller sends to an open API is ignored.
- **The composer's own account.** Generated only when an open API or an `as: service` step exists:
  - the steps are pre-scanned before the services are built, so each owning service accepts
    `service:<entity>:read` for exactly the entities the composer reads (and nothing else);
  - the realm gets `composer-service` with client credentials, `fullScopeAllowed: false`, an audience per service it
    reads, and the secret `${COMPOSER_SERVICE_CLIENT_SECRET}`;
  - the composer reads its secret as `COMPOSER_CLIENT_SECRET`.
- **API clients.** `clients: [{ clientId, grant: client_credentials }]` on an authenticated API creates that client in
  the realm. It gets only the `composer-api` audience and the API's role, and its secret is
  `${<CLIENT>_CLIENT_SECRET}`. Its token is valid only at the composer, so an API with clients must read with
  `as: service`, and the build says so. The API role stays the gate.
- **Verified.**
  - Composer tests pass 12/12: the open happy path with the composer's account, a sent token ignored, sources down,
    the rate limit, and the existing cases.
  - CLI tests cover the realm (clients, scope mappings, audiences, policies) and three new refusals.
  - Locally, with real Keycloak 26.4, catalog, orders and the composer: the open `product-card` returned only id,
    name and price for a seeded product. `product-sales` with the `partner-portal` token returned the product and its
    lines. The partner token is refused by catalog directly (401). The composer's own token reads products and is
    refused categories (403).
  - CI runs the same end to end in the microservices job.

## Build 5 (2026-12-26)
The composer is wired in wherever the gateway runs:
- **nginx.** When compositions exist, the gateway gets two prefix locations (`^~`, so they win over the resource
  regexes), both sent to `COMPOSER_UPSTREAM` (default `http://composer:3000`):
  - `/api/compose/` with the normal API limit; the composer checks the token and the `api:<name>` role;
  - `/open/` with its own limit zone, the highest open API's `rateLimit` per client address. The composer still
    enforces each API's own limit.
  `compose` is now a reserved resource name. The existing `502/504 -> 503 problem+json` handler covers the composer,
  so a stopped composer makes only the composed routes answer 503 with `Retry-After: 5`.
- **Client addresses.** The composer trusts exactly one proxy hop (`TRUST_PROXY=true` means one hop). Its per-client
  limit uses the address nginx appended to `X-Forwarded-For`, never one the client wrote there. A generated test
  sends a new made-up address on every call and still hits the limit.
- **Compose.** `composer` joins the edge network with no host port. It runs with a read-only root, `cap_drop: ALL`,
  `no-new-privileges` and a memory limit. Its issuer and client secret come from a root `.env`, made from the
  generated `.env.example`, and compose refuses to start without them. A root `.gitignore` (three-way merged) keeps
  `.env` out of git.
- **Kubernetes.** A `composer` component (role `composer`, uid 1000, its own `composer-secrets`):
  - the gateway is its only caller;
  - it calls only the services its compositions read, and the identity provider;
  - those services list `composer` as a caller in their NetworkPolicies.
  The kind script builds its image, creates its secret and runs the smoke test, which now covers the composed routes.
- **Scripts and docs.**
  - The smoke test checks each authenticated composed route answers 401 without a token, and that an undeclared
    composed path is 404.
  - `partial-failure.generated.sh composer` checks every composed route fails fast with 503 while the services keep
    answering.
  - `docs/topology.generated.md` lists the composed routes and has a "When the composer is down" runbook. The
    composer is stateless, so there is nothing to restore.
  - The generated gateway workflow tests the composer and builds its image.
- **STRIDE (gateway to composer to services).**

  | Threat | Control |
  |---|---|
  | Spoofing | Tokens checked at the composer (audience composer-api) and again at each service; the composer's own account is client credentials with a 32+ character secret. |
  | Tampering | Only GET routes; the response mapping is the field allowlist; path values are encoded and dot segments refused. |
  | Repudiation | One structured log line per call: API, exposure, status, latency, request id, client address for open APIs. |
  | Information disclosure | Fields outside the mapping never leave the composer (tested); secrets only in `.env` or `composer-secrets`. |
  | Denial of service | Edge limits (api and open zones), per-API limits at the composer on the real client address, step deadlines, 1 KB body limit. |
  | Elevation of privilege | The composer account holds only `service:<entity>:read` roles; NetworkPolicies let it reach only the services it composes. |
- **Verified.**
  - Locally, with real Keycloak 26.4, catalog, orders, the composer and the gateway image: the smoke test passed,
    including the composed routes.
  - Through the gateway, the open card returned only id, name and price, and the partner sales call returned the
    product.
  - With the composer stopped, both composed routes answered 503 in under a millisecond, and catalog and orders
    stayed healthy. After a restart, the smoke test passed again.
  - CI runs the same steps in the microservices job, and the kind job deploys the composer.
