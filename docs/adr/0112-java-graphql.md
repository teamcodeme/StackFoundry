# ADR 0112: Read-only GraphQL in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0036](0036-graphql-read-api.md), [0088](0088-go-graphql.md), [0100](0100-native-java-backend.md)

## Context

With `api.graphql: true`, clients ask for exactly the fields they want at `POST /api/graphql`. NestJS and Go services have this; Java
services refused the setting.

## Decision

1. **The contract is that of ADR 0036 and 0088**: the same schema, `GRAPHQL_*` settings, permission `graphql:query`, one query per
   request, and errors of a field next to the data with the same codes.
2. **`graphql-java` answers, without Spring for GraphQL.** It is the library below Spring's. Spring for GraphQL brings controllers,
   a second error model and its own way in, and the generated service has one servlet whose security chain no route can bypass.
3. **The schema is the only description.** It is a resource of the program. Two functions answer every field: `Graphql.root` reads a
   record or a page, and `Members` shows their fields. There are no generated resolvers.
4. **A root field reads what a GET reads.** `record/Reading` checks the permission of the entity and then goes the way of the REST
   routes, so tenants, owners, field policies, drafts and the cache hold without a second copy. Fields are read one after the other
   in the thread of the request: a question never holds more than one connection to the database.
5. **Our limits come first.** `Extent` measures a question with its fragments written out, looking at each fragment once, before the
   library applies its rules to it. So the library never walks through a question that is too large.
6. **Asking for several types of the schema is allowed.** The library would refuse a second `__type` in a question. The size of the
   question is the limit, as in the other languages.
7. **The package and its library are only in projects with GraphQL** (`platform.graphql`).

## Security (STRIDE)

The controls of ADR 0088 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A document brings types of its own | Anything but one query and its fragments is refused |
| Information disclosure | Messages of the library tell the schema in production | They have no suggestions; introspection is refused before the library sees it |
| Information disclosure | Internal errors in the answer | From 500 on, one fixed sentence; the cause is only in the log |
| Denial of service | Fragments that double at each level | Measured once each; 5,000 tokens at most |
| Denial of service | A new version of the library changes its limits | Ours do not depend on them, and tests hold them |

## Disaster recovery

Nothing is stored, so there is nothing to back up.

## Not covered

- As in ADR 0036: mutations, subscriptions, and fields of referenced records beyond id and label.
- `graphql-java` always knows the directive `@defer`. Services accept it and send the whole answer in one piece, which the
  specification allows. NestJS and Go services refuse it.

## Testing

The runtime tests answers, arguments, errors, limits and introspection without a database. The `graphql` suite runs in CI on
`java-store` and `java-tenant-store`.
