# ADR 0088: The read-only GraphQL API in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0036](0036-graphql-read-api.md), [0078](0078-native-go-backend.md)

## Context

With `api.graphql: true`, clients ask for exactly the fields they want at `POST /api/graphql`. NestJS services have this; Go
services need the same schema, settings, limits and error codes.

## Decision

1. **The contract is that of ADR 0036**: the generated schema, the `GRAPHQL_*` settings, the permission `graphql:query`, one query
   per request, and errors of a field next to the data with the same codes.
2. **The schema is the only description.** `internal/contract/graphql.generated.graphql` is in the program. A root field that returns a
   page has a field `items`; every other one asks for a record by its id. There are no generated resolvers.
3. **A root field reads what a GET reads.** `record/formats.go` checks the permission of the entity and calls what the REST
   handlers call, so tenants, owners, field policies, drafts, the cache and the rules for lists hold without a second copy.
   Fields run one after the other: a question never holds more than one connection to the database.
4. **`gqlparser` parses and validates, about 300 lines of our own answer.** It is the parser behind gqlgen. An execution library
   would bring interfaces, unions, mutations and resolvers that the schema cannot use. The package is linked only into
   programs that have GraphQL.
5. **The limits count what a document means, not what it looks like.** Root fields inside a fragment are counted, and each fragment is
   measured once. NestJS services had both faults (see Security) and are fixed too.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A question without a caller | The route is an ordinary one: token, tenant, permission and rate limit are checked before the body is read |
| Tampering | A question changes data | Only queries; the schema has no mutations |
| Tampering | An argument reaches SQL | Ids must be UUIDs; `page`, `size` and `sort` go through the parser of REST lists |
| Repudiation | Nobody knows who asked | Request log and usage metering, as for every route |
| Information disclosure | A field that REST hides | It is not in the record that the resolver gets, and becomes null |
| Information disclosure | The schema is told in production | Introspection is off, and messages then have no "Did you mean" |
| Information disclosure | Internal errors in the answer | From 500 on, one fixed sentence; the cause is only in the log |
| Denial of service | More root fields than allowed, inside a fragment | They are counted with fragments written out |
| Denial of service | Fragments that double at each level (60 levels are 2^60 fields in 3 KB) | Each fragment is measured once; 5,000 tokens at most |
| Elevation of privilege | Reading an entity without its permission | `<entity>:read` for each root field, with the access rules in force |

## Disaster recovery

Nothing is stored, so there is nothing to back up.

## Not covered

- As in ADR 0036: mutations, subscriptions, and fields of referenced records beyond id and label.
- Schema, database and hybrid tenancy, which Go services do not have yet.

## Testing

The runtime tests answers, arguments, errors, limits and introspection without a database. The `graphql` suite has new tests for
references, fragments, variables, introspection, tenants, wrong ids and both ways around the limits. It runs in CI on `go-store`
and `go-tenant-store`, and on `demo-store`, `tenant-store` and `doc-store` (NestJS).
