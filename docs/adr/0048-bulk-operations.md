# ADR 0048: Bulk create and bulk delete

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap)

## Context

go-duck generates bulk endpoints, so clients can write many records in one call. StackFoundry only had
single-record writes, so an import of 50 rows meant 50 requests and 50 transactions, and a failure halfway
left half the rows saved.

## Decision

Every entity with the `create` action gets `POST /api/<resource>/bulk`, and every entity with `delete` gets
`POST /api/<resource>/bulk-delete`.

- **All or nothing.** One transaction (the same unit of work as single writes, so tenant search_path,
  `app.tenant_id` and database-per-tenant routing apply). If any item fails, nothing is saved or deleted.
- **Same rules as one record.** Bulk create needs the create permission, bulk delete the delete permission.
  Each item goes through the same DTO validation (unknown properties refused, including `ownerSubject`),
  field write policies, custom validators, cross-service reference checks, quotas, `rows: owner`
  stamping, `@ActiveStatus` and audit stamps. Bulk delete loads each record with the caller's row scope,
  so an id that is unknown, or belongs to another subject, is a 404 for the whole request.
- **Limits.** 1 to 100 items (`items` for create, `ids` for delete). Delete ids must be unique UUIDs.
  The global body size limit still applies.
- **Audit and events.** One audit entry per record, written after the commit, like single writes. Outbox
  events and the search queue come from the table triggers, so each row produces its own event.
- **POST for delete.** `DELETE` with a body is dropped by some proxies and clients, so bulk delete is a
  POST to its own path.

Bulk update is not included: PATCH semantics per item (and `@Version` checks per item) need their own
design. Documents (MongoDB), GraphQL and gRPC have no bulk writes yet.

## Security (STRIDE)

| Threat | Control |
| --- | --- |
| Spoofing | Same JWT verification and guards as single writes. |
| Tampering | Per-item DTO validation and whitelist; owner never settable from the body. |
| Repudiation | One audit entry per created or deleted record. |
| Information disclosure | Bulk delete answers 404 for a record the caller may not see, never 403 with details. Created records are returned through the same field-policy redaction as reads. |
| Denial of service | 100 items per request, the body size limit and the normal rate limits. One transaction holds locks only for the rows in the request. |
| Elevation of privilege | Create and delete permissions are checked per endpoint; row scope is applied per record. |

## Tests

Generated contract tests cover a 2-item create, a failing item that saves nothing, empty, wrong-type and
101-item bodies, a bulk delete that fails on one unknown id and keeps everything, and a successful bulk
delete. The access-control matrix includes both endpoints, and the owner-row policy test checks that
another subject's bulk delete is refused and that a forged `ownerSubject` is a 400.
