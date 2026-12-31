# ADR 0069: Record tools

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0021](0021-access-policies.md), [ADR 0025](0025-entity-features.md), [ADR 0063](0063-backend-conformance.md)

## Context

An application needs more of a record than create, read, update and delete: a spreadsheet of a list, a copy of a record, a
form that says early that a name is taken, a search box with suggestions, a warning before a delete, and the history of one
record. Privacy law adds one more: removing a person's data while the order they made stays.

go-duck generates most of these. Everyone else writes them by hand, and that is where hidden fields and other people's rows
leak.

## Decision

Every entity gets these endpoints under `/api/<resource>`. They exist only where the model gives them something to do.

| Endpoint | Permission | When |
|---|---|---|
| `GET /export?format=csv\|ndjson\|xlsx&fields=` | read | always |
| `GET /autocomplete?field=&q=&limit=` | read | a filterable text field |
| `GET /check-unique?field=&value=&except=` | create | a unique field or one-to-one reference |
| `POST /<id>/clone` | create | the entity can be written |
| `GET /<id>/impact` | delete | the entity can be deleted |
| `GET /<id>/timeline?before=&limit=` | read | `@Audited` or `@TrackViews`, with the audit log on |
| `POST /<id>/anonymize` | delete | a field marked `personal: true` |

1. **One description.** `records/operations.ts` describes the endpoints. The controller, the OpenAPI contract and the
   access-control tests are rendered from it. The rules live in one generic class, `RecordTools`; each entity only
   describes itself to it.
2. **The rules of the list hold everywhere.** Same filters, tenant, owner rows, drafts, deleted records and hidden fields.
   The tools read and create through the entity's own service, so what a project overrides there holds here too.
3. **Always a signed-in caller**, also for an entity that anyone may read. A tool costs more than a page.
4. **Exports are streamed and whole.** The ids are read first, in the order of the list; then the rows, 500 at a time, each
   in a short transaction. A slow download never holds a database connection. More than 100,000 records are refused with a
   request to filter, because a file that is cut off looks complete. Each process runs four exports at a time.
   - Considered: a cursor over one transaction. It pins a connection and old row versions for as long as the slowest client
     needs.
   - Considered: a background job with a file in storage. Right for larger exports, but it needs storage and a job runner.
     It can be added behind the same endpoint.
5. **XLSX without a library.** The writer is about 100 lines on Node's own zlib. The common libraries are large, and the
   best known one is no longer published on npm.
6. **Impact follows the foreign keys**: `blocks`, `clears`, `unlinks`, `deletes`, or `keeps` for a soft delete. Whether the
   delete would succeed looks at every row, as the database does. The numbers count only what the caller may see.
7. **Anonymize is marked, not guessed.** `security.policies.<Entity>.fields.<field>.personal: true`. An optional field
   becomes empty, a stored file is deleted, and a required text becomes `anonymized-<random>`, or an address at
   `example.invalid` when the pattern needs one. If nothing fits, generation stops with an error.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A caller without a token uses a tool of a public entity | Tools never take over the public access of the list |
| Tampering | A cell such as `=HYPERLINK(...)` runs when somebody opens the file | CSV cells that start like a formula get an apostrophe; XLSX cells are text cells |
| Tampering | A clone sets a field that a create would refuse | The body goes through the same validation and field rules as a create |
| Repudiation | Somebody takes a whole table, or removes data, unnoticed | `records.export` with format, columns and number of rows, and `data.anonymize`, are in the audit log |
| Information disclosure | A tool shows a hidden field or another person's record | Rules of the list, tested for each; a hidden field cannot be exported or suggested |
| Information disclosure | `check-unique` tells whether an address exists in the tenant | It needs the create permission, and a create would tell the same; requests are rate limited |
| Denial of service | Many or huge exports | Limits on rows, on exports at a time and on requests; a cancelled download frees its place |
| Elevation of privilege | `impact` counts records the caller may not read | The count is null without the read permission of that entity |

`deletable: false` does tell that some record exists, even one the caller cannot see. So does the refused delete itself,
and both need the delete permission.

## Disaster recovery

No new store. A backup made before an anonymization still holds the data, until it expires. The full restore runbook has a
step to repeat the anonymizations made after the restore point.

## Limits

- Records of MongoDB do not have these tools yet.
- Binary fields are left out of exports, and a clone does not copy stored files.
- Anonymizing covers the record, its drafts and its files. Copies that other systems made from events or exports are theirs
  to remove. Events and the audit log of StackFoundry hold no field values.
- An id in the audit log (`actor`) is the subject of the identity provider and stays.

## Testing

Generated for every entity: formats, order, clone, uniqueness, suggestions, impact against a real delete, timeline and
anonymize, on a real PostgreSQL, in each tenancy mode. The file formats are read back by an independent reader in the unit
tests. The access-control suite calls every tool with missing, foreign and expired tokens and with the wrong role.
