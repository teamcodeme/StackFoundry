# ADR 0074: One complete API contract, and a Postman collection from it

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0044](0044-mongodb-document-entities.md), [ADR 0063](0063-backend-conformance.md)

## Context

go-duck writes a Postman collection next to its API. A collection made from our OpenAPI document is only as good as that
document, and the document had gaps: tenant administration, federated reads, MongoDB entities, GraphQL and live events were
missing, and so was the tenant header of the entity routes. The clone request asked for a version that the API refuses. Go,
Java and Python will be measured against this document, so a route that is missing there would be missing in them.

## Decision

1. **The contract names every route.** A feature describes its own routes in a `contract.ts` next to its templates. A test
   compares the contract with the controllers of five fixtures, in both directions, so a new route without a contract fails.
2. **The collection is made from the contract**, not from the entities, so it cannot differ from it:
   `packages/contracts/postman/collection.generated.json` and `environment.generated.json`, format v2.1. Postman, Newman,
   Insomnia and Bruno import it. It needs no option and no account.
3. **It runs.** Bodies come from the examples that the generated tests use. Requests keep the ids and versions of the records
   they make, entities come after the ones they refer to, and deletes come last in the opposite order.
4. **Each request checks the contract**: the status must be one that the contract names. A 500 always fails.
5. **CI runs the collection with Newman** against running apps: one tenancy, hybrid tenancy, MongoDB, and full-stack. It is a
   first piece of the black-box suite of ADR 0063, because it knows nothing about the language behind the API.

Streams of events are in the contract but not in the collection: they have no end, so they would stop a run.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Information disclosure | A token or client secret in the repository | Every secret of the environment is empty and has the type `secret`; a test checks it |
| Information disclosure | The contract shows administration routes | They are no secret: each needs its permission. Production does not serve `/api/docs` |
| Tampering | Somebody runs the collection against production | The address is `localhost`; sign-in needs a token that the user puts in |
| Elevation of privilege | A run changes who may do what | The example access rule names the role `ROLE_EXAMPLE`, which nobody has |

## Disaster recovery

No new store. Both files are made again by `stackfoundry generate`.

## Limits

- Exported Postman changes are not read back. Keep own requests in a separate collection.
- A run leaves a few records behind when a delete is refused or a run is stopped.
- The answers' bodies are not compared with their schemas yet. That belongs to the black-box suite.

## Testing

Contract against controllers for five fixtures, unique operation ids, no reference without a schema, and the live runs above.
