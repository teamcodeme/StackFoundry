# ADR 0021 — Access policies: RBAC per action, owner rows, field visibility and the admin API (Phase 4, part 4)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0013, 0015, 0016 and 0017.

## Context
Until now every generated API granted `read` to `ROLE_USER`/`ROLE_ADMIN` and writes to `ROLE_ADMIN`, with GDL `open`
actions public and `policy-extensions.ts` for anything else. P4 asks for endpoint, row and field policies, RBAC/ABAC,
a policy simulation with go-duck DuckGuard parity, audit history and a firm admin boundary in shared tenancy, all
deny by default and covered by adversarial tests.

## Decision
1. **Config, not schema annotations.** Policies live in `security.policies.<Entity>` of `stackfoundry.config.yaml`
   so they work for JDL and GDL alike and the IR stays dialect-neutral:
   ```yaml
   security:
     policies:
       Product:
         create: [ROLE_EDITOR, ROLE_ADMIN]          # replaces the default roles of one action
         fields:
           stock: { read: [ROLE_EDITOR, ROLE_ADMIN], write: [ROLE_ADMIN] }
       ProductOrder:
         rows: owner                                # ABAC: callers see and change only their own rows
         rowsBypass: [ROLE_ADMIN]                   # default
   ```
   Role names are checked by the config schema. The generator refuses anything it cannot enforce safely: roles on a
   public action, owner rows on a public, global or read-only entity, a field a role may write but not read, a
   required field (without a default) that a creator may not write, hiding a unique, version or relation display
   field, relationship fields, unknown entities/fields/actions, and in shared tenancy any non-platform role writing
   `@tenancy(global)` reference data.
2. **One policy module.** `security/policies/policies.generated.ts` holds `GENERATED_POLICIES`, `ROW_POLICIES` and
   `FIELD_POLICIES` and the functions every layer uses: `effectiveRoles`/`currentRoles` (the guard), `currentRowOwner`
   (repositories filter `owner_subject`; an empty subject matches no row), `hiddenFields`/`redact` (responses),
   `readOnlyFields`/`writable` (writes drop fields the caller may not set and audit `policy.fields.ignored`), and
   `simulate`, which returns exactly the decision the guard makes. Filtering or sorting on a hidden field is a 400.
   Response DTOs and contracts mark hideable fields optional; `/api/account` reports per-entity field access so the
   Angular, React and Next.js forms hide or lock fields (the API still enforces it).
3. **Admin boundary.** In shared tenancy `ROLE_USER`/`ROLE_ADMIN` come from tenant membership; platform permissions
   (the platform tenants API and writes to global entities) count only the platform role from the token, whatever an
   extension says. `admin:policies` and `admin:audit` are tenant-admin permissions.
4. **Admin API.** `GET /api/admin/policies` (the matrix), `POST /api/admin/policies/simulate` (roles, tenant roles,
   permissions; validated and size-limited) and `GET /api/admin/audit` (filters, max 100 per page, tenant-scoped in
   shared mode). Reads and simulations are audited. `audit_log` gains indexes for these queries.
5. **Tests.** Generated `tests/generated/security/policies.test.ts` attacks the policies: look-alike roles, unknown
   permissions, prototype keys, simulation parity over role combinations, other users' rows, hidden and locked fields,
   audit filters, tenant isolation of the audit history and tenant roles reaching platform permissions. Browser E2E
   checks hidden and locked fields in each frontend.
6. **Regeneration.** The security posture snapshot gains an `access` section. Wider access (a new role, dropping
   owner rows, opening a field) is listed in the plan and needs `--approve access` (or `access:<key>`); narrower
   access is reported as stronger. Owner rows add a nullable `owner_subject` column and index through a normal
   migration.

## Consequences
- Existing rows of an entity switched to owner rows have no owner and are visible only to bypass roles until
  backfilled; the migration does not guess owners.
- Field policies cover scalar fields only; relationship visibility is a follow-up.
- Policies are static per generation; runtime-editable policies would need a store and are out of scope.
