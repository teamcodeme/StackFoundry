# ADR 0047: Aggregate API

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity)

## Context
go-duck offers aggregates over an entity. StackFoundry lists only rows, so a client that needed a count by status or a sum of amounts had to download every page.

## Decision
Every relational entity with a read action gets `GET /api/<resource>/aggregate`:

- `fn`: `count` (the default), `sum`, `avg`, `min` or `max`.
- `field`: the numeric field to measure (integer, long, float, double, decimal). It is required for every function except count, and refused for count.
- `groupBy`: optional. The field may be a string, integer, boolean, date, uuid or enum. At most 100 groups come back, largest value first, with `truncated: true` when there were more.
- Filters: the same `field.op=value` filters as the list, parsed by the same whitelist. `page`, `size` and `sort` are refused.

Response: `{ fn, field, groupBy, value }`, or `{ fn, field, groupBy, groups: [{ key, value }], truncated }` when grouped. Counts and integer measures are numbers. Decimal sums, minimums and maximums, and every average, are strings, so no precision is lost.

### Security
- **Permission.** The aggregate uses the entity's `read` permission, so it is public only where reading is.
- **Row scope.** It runs over exactly the rows the caller could list: the tenant through the unit of work, owner rows for `rows: owner`, and drafts excluded unless asked for. Soft-deleted rows are excluded by TypeORM.
- **Hidden fields.** Fields hidden from the caller by a field policy can be neither filtered, measured nor grouped by. Each is refused like an unknown field (400), so a summary never leaks a hidden value.
- **Injection.** Column names come only from the list whitelist, looked up by own keys only, so `constructor` and `__proto__` are refused. Values are always bound parameters.
- **Cost.** There is no paging. The groups are capped at 100, and the existing rate limits and statement timeout apply.

### Not covered
- GraphQL and gRPC aggregate operations.
- The typed SDK in `packages/contracts`. The endpoint is in the OpenAPI document, so generated clients from it can call it.
- The response is not cached. It always reads the database.

## Consequences
- Dashboards and reports can count and sum on the server, with the same access rules as the list.
- Generated tests cover it:
  - the contract test checks that the count equals the list total, that a group by id works, that a sum works where the entity has a numeric filter, and that bad parameters (including prototype keys) are refused;
  - the access-control matrix includes the aggregate endpoint;
  - the policy suite checks that the count sees only the caller's own rows, and that grouping by a hidden field is refused.

## Update: MongoDB documents

`@Document` entities now have the same endpoint, built as one `$match` + `$group` pipeline. It uses the same parser (whitelist, hidden fields, prototype keys refused) and the same scope as the document list: the tenant, owner rows, soft delete and drafts. Averages are strings and other values are numbers, as for relational entities. One difference: MongoDB's `$sum` over a field that no document has gives `0`, not `null`. A generated document test checks the count against the list total, a group by id, a sum, and the 400 cases.
