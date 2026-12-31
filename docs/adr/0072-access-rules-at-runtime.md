# ADR 0072: Access rules at runtime

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0021](0021-access-policies.md), [ADR 0063](0063-backend-conformance.md)

## Context

The policies of an application come from its schema and config, so a change needs a release. Some changes cannot wait: a
person must lose access now, a team needs one more permission until Friday, a function must be closed during an
investigation. go-duck has access lists in the database for this, which match HTTP paths and methods.

## Decision

`security.accessRules: true` adds rules that an administrator makes while the application runs. The policies of the code
stay the base.

1. **A rule is about a permission, not about a URL**: `article:update`, `article:*`, or `*`. REST, GraphQL, gRPC, exports and
   live events ask for the same permissions, so a rule holds everywhere. A path rule would miss the other ways in.
2. **A rule names a role or one person** (the `sub` of the token), allows or denies, needs a reason, and can end by itself.
   With tenants it holds for one tenant or for all.
3. **The meaning needs no order or priority:**
   - A rule for a person decides about that person. If one of them denies, the person is denied.
   - A rule for a role changes which roles grant the permission. A person with another granting role keeps access.
   - Denying the role `*` removes every role of the code; together with an allowed role it means "only this role".
   - When the same role is allowed and denied, it is denied.
4. **Rules have limits.** They cannot change public access, platform permissions or the permission to manage rules, so nobody
   can lock the administrators out or cross the platform boundary. Row and field policies and tenant isolation still apply:
   an allowed person sees what their roles let them see. `*` can only deny.
5. **They are managed at `/api/admin/access-rules`** (list, create, replace, delete). With tenants it is
   `/api/platform/access-rules`, for the platform role only, because a rule can open what the code closes. Two administrators
   cannot overwrite each other (`version`, 409). There can be 1000 rules.
6. **The rules are in memory** and are read again when they are older than ACCESS_RULES_REFRESH_MS (5 seconds). The replica
   that makes a change applies it at once. There is no timer, so it also works where idle processes are frozen (Lambda, Cloud
   Run).
7. **Without the rules nobody gets in.** While the database cannot be read, the last known rules hold for five minutes. Then,
   or when they were never read, requests of signed-in callers are answered with 503.
8. **The simulation knows the rules.** `POST /api/admin/policies/simulate` takes a `subject` and names the rules that spoke
   about the caller. It uses the function that the API uses.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A rule for a person matches somebody else | The verified `sub` of the token, compared exactly |
| Tampering | A pattern or name reaches the SQL | Validated and bound; unknown permissions are refused |
| Repudiation | Nobody knows who opened access | Each change with actor, reason and content in the audit log, which this option requires |
| Information disclosure | A rule opens another tenant or hidden fields | Rules are asked after the tenant check and never touch rows or fields |
| Denial of service | Too many rules slow every request | At most 1000, in memory |
| Denial of service | An administrator locks everybody out | The permission to manage rules is not subject to rules |
| Elevation of privilege | A tenant administrator allows themselves more | Platform role only; platform permissions are out of reach |

## Disaster recovery

`access_rule` is in the database backup and in the restore check. A restore brings back older rules, so **somebody who was
denied since then has access again**. The runbook `disaster-recovery/runbooks/access-rules.md` says how to find and repeat
later changes from the audit log before users get in.

## Limits

- A change made on another replica counts after up to ACCESS_RULES_REFRESH_MS.
- An event stream or WebSocket that is open keeps the rights it began with until it ends, after at most 15 minutes by default.
- A rule does not end a session or disable an account. The identity provider does.
- Conditions on data, such as "only orders under 1000", stay in the code.

## Testing

The decision has its own tests. Generated and run on PostgreSQL for one tenancy, shared tenancy and hybrid tenancy: roles and
persons, another replica, ending, tenants, the simulation against the API, refused rules, permissions, audit, conflicts, a
database that cannot be read, and the same rules over GraphQL and gRPC.
