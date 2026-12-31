# ADR 0070: Reports and bulk changes

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0047](0047-aggregate-api.md), [ADR 0048](0048-bulk-operations.md), [ADR 0069](0069-record-tools.md)

## Context

A dashboard asks two questions that `/aggregate` cannot answer in one call: how a number develops over time, and how it
splits over two fields. A grid lets a person select fifty rows and change them together. Without endpoints for these, a
client makes fifty requests, and a failure halfway leaves half of them done. ADR 0048 left bulk changes open, because each
record has its own version to check.

## Decision

Every entity gets these endpoints under `/api/<resource>`, where the model gives them something to do.

| Endpoint | Permission | When |
|---|---|---|
| `GET /trends?date=&interval=&timeZone=&fn=&field=` | read | a filterable date, or `@Audited` |
| `GET /pivot?row=&column=&fn=&field=` | read | two fields to group by |
| `PATCH /bulk` | update | the entity can be changed |
| `PUT /bulk` | update | it can be created and changed |
| `POST /bulk-transition` | update | an enum field, `@ArchiveStatus` or `@ActiveStatus` |

They are described in `records/operations.ts` like the record tools, so the controller, the OpenAPI contract and the
access-control tests come from one place. They always need a signed-in caller.

### Reports

1. **The rows of the list.** Same filters, tenant, owner rows, drafts and hidden fields. Measures and groups are checked by
   the functions `/aggregate` uses.
2. **A trend has no gaps.** The database groups with `date_trunc`; periods without records are filled in: 0 for a count,
   null for anything else, because the sum of nothing is not a measured zero.
3. **The caller says where a day begins.** `timeZone` takes a name such as `Asia/Colombo`. An offset such as `+05:30` is
   refused: PostgreSQL reads its sign the other way round, and an offset ignores summer time. Plain dates have no time zone.
4. **The database computes the totals** of a pivot table with `CUBE`. A client cannot derive them: the average of averages
   is wrong.
5. **Refused, never cut off.** More than 1,000 periods or 5,000 cells are a 400 that asks for filters.

### Bulk changes

6. **All or nothing**, 1 to 100 records, one transaction, in the order of the request. Every body is checked first, with
   the rules of a single PATCH or PUT, `@Version` included. A project that overrides `change()` or `overwrite()` in its
   service changes both the single and the bulk request.
7. **Rows are locked first, in the order of their ids.** Two requests for the same records then wait for each other; without
   that they could deadlock. What was checked still holds at the commit.
8. **A transition names the state**: `{ ids, field, to, from?, remarks? }`. With `from`, one record in another state stops
   the whole request with 409, so two people cannot both approve an order. The audit log keeps field, old and new state and
   remarks. A caller who may not set or see the field gets 403; a PATCH would drop it silently, but here it is all the
   request is about.
   - go-duck takes an action name (`APPROVE`). An action needs a list of allowed moves behind it, which is the workflow
     engine of the parity roadmap (D06). Until then the state itself is unambiguous.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller without a token runs reports on a public entity | Always a signed-in caller |
| Tampering | Bulk changes get around a rule of the single request | Same validation, field rules, reference checks and steps |
| Tampering | A column or function name reaches the SQL | Names come from the whitelist; values and the time zone are bound |
| Repudiation | A state changes and nobody knows why | One audit entry per record, with the states and the remarks |
| Information disclosure | A report shows a hidden field or other people's rows | The scope of the list; hidden fields are refused like unknown ones |
| Information disclosure | Another person's record is changed, or its existence confirmed | It is a 404 for the whole request, as if it did not exist |
| Denial of service | Large reports, or locks held for long | Limits on periods, cells and records; rate limits; one short transaction |
| Elevation of privilege | A transition sets a field the caller may not set | 403, tested in the policy suite |

## Disaster recovery

No new store. A bulk change is one transaction, so a point-in-time restore has all of it or nothing.

## Limits

- Records of MongoDB do not have these endpoints yet; without multi-document transactions, "all or nothing" needs another
  design there.
- Remarks are free text and stay in the audit log, also after an anonymization. The contract says so.
- A report runs on the primary database. Heavy reporting belongs on a replica or in a warehouse.

## Testing

Generated for every entity and run in each tenancy mode: trends in two time zones, pivot totals against the aggregates,
bulk changes with an unknown id, a stale version, a double id and 101 items, two crossing requests for the same records, and
transitions from a wrong state. The unit tests cover the calendar, gaps, limits and parameters without a database.
