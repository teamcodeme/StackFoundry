# ADR 0049: Expanding relations with `?include=`

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: dynamic joins and eager loading)

## Context

Responses show each owner-side relation as a reference: `{ id }`, plus the display field when the schema names
one. go-duck lets a client ask for the related records in the same call. Without it, a client that needs the
customer of 20 orders makes 21 requests.

## Decision

`GET /api/<resource>` and `GET /api/<resource>/{id}` accept `include=<relation>[,<relation>]` for every owner-side
relation (many-to-one, one-to-one owner, many-to-many owner) whose target is a relational entity of the same API.
Each named reference is replaced by the related record.

- **Same view as the target's own read.** A caller needs the target's read permission (else 403 for the whole
  request). The target's `rows: owner` scope and hidden fields apply: a record the caller could not read stays
  a plain reference, and fields hidden from them are left out.
- **One query per relation**, after the main read, in the same tenant scope, whatever the page size. The main
  read stays cached as before; the expansion is not cached, so it never outlives a change to the target.
- **Strict parameter.** Unknown names, repeats, empty values and arrays are a 400, so a typo never silently
  returns the plain references.
- **One level.** An included record shows its own many-to-one references as `{ id }` and leaves out its
  many-to-many ones (they are not loaded). Nested includes are not supported.

Inverse sides (one-to-many), documents (MongoDB), cross-service references, GraphQL and gRPC are not covered.

## Security (STRIDE)

| Threat | Control |
| --- | --- |
| Spoofing | Same token verification as the read itself. |
| Tampering | Read only. |
| Repudiation | Reads are not audited, as before. |
| Information disclosure | Target read permission checked per included relation; target row scope and field policies applied per record. |
| Denial of service | At most one extra query per allowed relation; ids come from the page (at most the page size). |
| Elevation of privilege | `include` cannot reach a relation the entity does not expose, nor a target the caller cannot read. |

## Tests

Contract tests create a related record through the API, expand it on a single read and on a list, compare it
with the target's own read, and check the 400 cases. The access-control suite checks the 403 for every
relation whose target a reader of the entity cannot read. The demo-store fixture now limits customer reads to
staff, so this check runs in CI.

## Update: MongoDB documents

Writable `@Document` entities accept `?include=` on list and read too. Each reference field `<name>Id` can be included as `<name>`, whether it points at another document or at a relational entity. The target records are read through the target's own service (`findAll` with `id in`), so its row scope and field policies apply. The caller needs the target's read permission (403 otherwise), unknown or repeated names give 400, and a reference the caller can't see comes back as `null`. Read-only documents have no includes yet, because their services don't hold the target services.
