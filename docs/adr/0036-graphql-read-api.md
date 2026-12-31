# ADR 0036: A read-only GraphQL API over the entity services

- Status: accepted
- Date: 2026-12-25
- Phase: P5 (part of #37)

## Context
`api.graphql` has been in the config since P1, refused as planned. go-duck and JHipster users ask for GraphQL mostly
to read related data in one round trip. A second API is also a second way in: it must not bypass any rule of the
REST API (roles, tenancy, row owners, drafts, soft deletes, field policies), and GraphQL adds its own risks (deep or
wide documents, batching, introspection).

## Decision
1. **Read-only, one endpoint.** `api.graphql: true` adds `POST /api/graphql`. The schema is generated as SDL from the
   model: per readable entity, `<entity>(id: ID!)` and `<entities>(page, size, sort)` returning a page
   (`items`, `page`, `size`, `total`). References are `Reference { id, label }` (label = the display field).
   Binary, JSON and list fields are left out. There is no `Mutation` type: changes go through REST, where
   validation, optimistic locking, audit and the outbox already live.
2. **Same code path as REST.** Each root field checks `<entity>:read` (public reads are allowed to any caller of the
   endpoint) and calls the entity service's `findOne` / `findAll`. Lists go through `parseListQuery` with the
   entity's list spec, so sort fields and page sizes are validated the same way. Tenancy context, row owners,
   drafts, soft deletes and field redaction therefore apply unchanged; a field the caller may not read is null.
3. **Endpoint permission.** `graphql:query`, granted to every role that may read some entity. Anonymous calls get
   401, callers without any read role 403, before anything is parsed.
4. **Bounded documents.** One JSON object per request (no batches), one operation, queries only. Limits:
   `GRAPHQL_MAX_QUERY_LENGTH` 8000 characters, parser `maxTokens` 5000, `GRAPHQL_MAX_DEPTH` 6,
   `GRAPHQL_MAX_FIELDS` 200 (fragments expanded), `GRAPHQL_MAX_ROOT_FIELDS` 10 (each root field is a database
   query). The global rate limit applies per request. Validation uses the standard rules.
5. **Introspection** is off in production (`NoSchemaIntrospectionCustomRule`) unless `GRAPHQL_INTROSPECTION=true`;
   the schema is published in `docs/api/graphql.generated.md` instead.
6. **Errors.** Field errors carry `extensions.code` (`NOT_FOUND`, `FORBIDDEN`, `BAD_USER_INPUT`, `UNAVAILABLE`, ...)
   and, below 500, the REST message. Anything else becomes "Internal error." and is logged with the request id,
   never returned.
7. **Implementation.** Plain `graphql` 17 (`buildSchema`, `validate`, `execute`) inside a Nest controller, so the
   global guards (rate limit, authentication, tenant, authorization) run first. No extra server, no Apollo.
8. **Scope.** Tenancy single and shared. Schema and database tenancy are refused until the endpoint is tested
   with them. Entity names that clash with the schema (`Query`, `Reference`, `<Entity>Page`, scalars) are refused.
9. **Tests.** Generated `tests/generated/graphql/graphql.test.ts`: same record as REST, NOT_FOUND, 401/403,
   mutations, several operations, batches, bad arguments, width and length limits, and (shared tenancy) that
   another tenant sees nothing.

## Consequences
Clients can read several resources in one request, and each root field still costs one service call; nested
expansion of references (DataLoader batching) is a follow-up, as are subscriptions over the change events
(ADR 0031), mutations and GraphQL for the other tenancy modes.

## Addendum (2026-12-31): limits, ids and messages
Found while the Go backend was built ([ADR 0088](0088-go-graphql.md)). `GRAPHQL_MAX_ROOT_FIELDS` counted a fragment as one field, so ten
root fields could be any number, and fragments that double at each level kept the service counting without end. Fragments
are now written out for all limits, and each is measured once. An id that is no UUID is `BAD_USER_INPUT`, and so is a
missing variable; both were `INTERNAL`. Without introspection, messages no longer suggest names. A role that may only read
documents holds `graphql:query` too.
