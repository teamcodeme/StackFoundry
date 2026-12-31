# StackFoundry multi-tenancy architecture

Status: implementation contract. `single` and `shared` are implemented by the NestJS generator (P2, [ADR 0016](../adr/0016-shared-tenancy-pitr-keycloak.md); details in [nest-generator.md](nest-generator.md#shared-tenancy-row-level-security)), `schema` and `database` in P4 ([ADR 0022](../adr/0022-schema-per-tenant.md), [ADR 0023](../adr/0023-database-per-tenant.md)); `hybrid` (shared pool plus dedicated databases, [ADR 0058](../adr/0058-hybrid-tenancy.md)), federated reads ([ADR 0053](../adr/0053-federated-reads.md)) and broadcasts to many tenants ([ADR 0073](../adr/0073-broadcasts.md)) in P5. Quotas and tenant export: [ADR 0024](../adr/0024-tenant-quotas-and-export.md). Multi-tenancy is first-class in compiler and backend design; it is configurable per project and not forced for single-tenant applications.

## Isolation modes
- single: explicit single-tenant profile.
- shared: PostgreSQL tenant_id + RLS; suggested initial SaaS profile. Application filtering alone is insufficient.
- schema: schema per tenant, validated registry mapping and transaction-scoped search_path or fully qualified identifiers; no user input in SQL identifiers.
- database: database per tenant, bounded connection cache, per-tenant migrations and credentials.
- hybrid: registry assigns placement per tenant; controlled moves in both directions, never by itself ([ADR 0058](../adr/0058-hybrid-tenancy.md)).
- federated: optional per-entity behavior across explicitly authorized silos; orthogonal to isolation mode, not a default fan-out.

Opaque tenant IDs, verified identity/membership and private physical placement are separate. Tenant ID is a selector, never proof of authorization. Roles/users may be members of multiple tenants; tenant-specific role and permissions are verified server-side. No raw database/schema names in client responses, logs or metrics. Management plane authorization is separate, privileged ops audited and optionally require step-up/approval.

## Request flow
1. Validate selected authentication profile (native JWT, Keycloak/OIDC access token or secure local session), including token issuer, audience, expiry/signature and service identity as applicable. See authentication.md.
2. Resolve selected tenant (X-Tenant-ID or approved tenant route) from authoritative membership and tenant status; reject missing/ambiguous/spoofed/unassigned selections. Single-tenant selection rules explicit.
3. Evaluate policy using authenticated principal, tenant, action, resource and attributes; deny by default. No implicit super-admin bypass on ordinary business APIs.
4. Create immutable tenant context and explicit transaction-bound persistence session. AsyncLocalStorage may propagate context but cannot alone enforce isolation.
5. Execute tenant-scoped repository, cache, search, relation, object storage and messaging operations; reject missing context in all transports/background jobs.
6. Return only authorized fields and audit outcome with opaque ID and redaction.

For shared mode, every tenant-owned row, foreign key and unique constraint is scoped appropriately (e.g. composite tenant+id relations). PostgreSQL policies use transaction-local context, both USING and WITH CHECK, FORCE RLS where appropriate, runtime role without owner/BYPASSRLS/superuser privileges; separate privileged migration role. No context must fail closed. Use the same transaction connection for setting context and queries; test pool reuse and concurrent requests. System/global entities explicitly classified, read-only to tenant roles by default; no implicit cross-tenant links. Schema/database identifiers resolved only from trusted registry; bounded pool sizes and eviction.

## Tenant lifecycle and control plane
Tenant registry, membership, roles, placement reference, lifecycle status, plan, quotas and migration version. Provision through idempotent state machine (pending/provisioning/active/suspended/failed/offboarding); explicit retries and audit. Tenant-specific branding/settings, feature flags and quotas as optional pack. Export/restore must authorize scope, validate keys and avoid restoring data to another tenant accidentally. Per-tenant migration journal, compatibility gates, canary batches and rollback/recovery; never promise rollback for irreversible changes. Admin UI separate from tenant UI; cross-tenant support impersonation later requires explicit grant, reason, limited lifetime, audit and revocation.

## Federation
Explicit entity opt-in and request selection; policy authorizes each source and destination. Bound fan-out concurrency and query cost; deterministic merge/order/pagination, stable global identity and deduplication, report partial failures or fail per declared contract. Local writes + transactional outbox, idempotent consumers/inbox, retry/backoff, DLQ and reconciliation; no claims of atomic cross-database commits. Define conflict handling, tombstones and data residency rules. Do not share tenant-local or sensitive records by default. Cross-tenant data exchange requires explicit policy and entity classification.

## Illustrative StackFoundry configuration (future syntax)
```yaml
project:
  name: example
  mode: fullstack
  frontend: angular
  frontendGenerator: crudforge
backend:
  framework: nestjs
  database: postgresql
tenancy:
  enabled: true
  isolation: shared
  selectionHeader: X-Tenant-ID
  requireMembership: true
  exposePhysicalNames: false
  federation:
    enabled: false
security:
  provider: keycloak
  defaultPolicy: deny
```
No insecure disable switches for membership validation/physical identity exposure in production; fields express invariants and invalid config rejected. DSL tenancy metadata normalized into canonical IR from versioned dialect options or StackFoundry config extensions. Do not assert proposed annotations are valid upstream JDL/GDL.

## Proposed workspace packages (reserved, not implemented)
packages/runtime/{tenancy,security,events,audit}, packages/generators/gateway and packages/generators/workflow. Keep runtime modules opt-in, with clear contracts. Generate feature-local entities as before; shared runtime under apps/api/src/platform (identity, tenancy, policy, audit, events, workflow, storage, observability). No frontend authorization as sole security enforcement.

## Mandatory release gates
Test two tenants with overlapping business identifiers, forged header, missing context, suspended tenants, unauthorized role/membership, relation writes, raw queries, count/aggregate, pagination/search, exports, cache, uploads, background jobs, gRPC/GraphQL/realtime when enabled, pool reuse, admin paths, tenant migrations and restore. Include concurrent and negative assertions. No runtime profile advertised production-ready until tests pass against actual backing services. No npm publication without approval.
