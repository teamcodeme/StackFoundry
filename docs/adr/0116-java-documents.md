# ADR 0116: MongoDB documents in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0044](0044-mongodb-document-entities.md), [0052](0052-embedded-entities.md), [0096](0096-go-mongodb-documents.md), [0100](0100-native-java-backend.md)

## Context

With `persistence.document: mongodb`, a service keeps `@Document` entities in MongoDB, next to the tables in PostgreSQL. NestJS and Go
services have this. Java services refused such a project.

## Decision

1. **Collections, validators, indexes, routes, settings and backups are those of ADR 0044.** A project can change its language and keep
   its documents. A test compares the validators with those of NestJS.
2. **An entity is a description**, as for tables. A generated class says which fields, objects and lists a document has, and the package
   `platform.document` does the rest. Values are checked by the code that checks the values of tables.
3. **No Spring Data.** The package uses the synchronous driver of MongoDB directly, so the queries are those of the other languages and
   nothing is mapped by reflection. Only a project with documents has the driver.
4. **The rest of the service does not know the driver.** The package `service` works with the interface `Documents`. Your own components
   can ask for an `ObjectProvider<Documents.Open>`.
5. **GraphQL, gRPC and search ask one reader for a resource**, whether it is in a table or in a collection. Permissions, tenants, row
   owners and field rules hold there once.
6. **A change and its event are one write**, as in ADR 0096: the event is stored inside the document, and then moved to the outbox. A
   loop moves what a stopped service left behind. A change writes only the fields that change.
7. **Operators use the program of the service**: `java -jar api.jar documents export | restore | drop | reindex`. The scripts are shared.
8. **`GET /api/health/ready` needs both databases.** A service that cannot reach MongoDB gets no requests.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody else answers as MongoDB, or uses it without a password | Production needs a user, a password and TLS; the address may not turn off certificate checks |
| Tampering | A body or a filter carries an operator such as `$ne` or `$where` | Every value is checked by the kind of its field, unknown properties are refused at every depth, and filters are made from a list in the code |
| Tampering | Wrong data arrives past the API | The strict validator of each collection refuses it |
| Tampering | A restore deletes documents and has nothing to put back | It refuses a side database without collections, and the live one |
| Repudiation | Nobody knows who changed a document | Audit log in PostgreSQL, as for tables |
| Information disclosure | A tenant sees documents of another one | Each query has the tenant of the request, and without one there is no query. MongoDB has no row-level security, so this check is in the service only |
| Information disclosure | The password of MongoDB gets into a log | Errors about settings never repeat the address |
| Denial of service | Deep, long or slow requests | Limits for lists, bodies and pages, a time limit for each operation, a pool with a limit |
| Elevation of privilege | The service changes other databases | Its user may read and write one database, and change validators there |

## Disaster recovery

Backup, restore, runbook and the recovery of one tenant are those of ADR 0044 and 0096, with the same archives and scripts. RPO and RTO
follow the tier of the project. The drill deletes the documents, restores them from an encrypted archive and compares them. Other tests
restore one tenant and queue every document for a new search index.

While the documents of one tenant are replaced, a failure can leave some of them out, because a single MongoDB server has no transactions.
The archive is still there, and the same command can run again.

## Not covered

As in the other languages: record tools, reports, bulk changes, questions in plain language and offline clients for documents, and tenants
with a schema or a database of their own.

## Testing

The runtime tests run against MongoDB, PostgreSQL and Elasticsearch: nested values, operators in bodies and filters, tenants, owners,
versions, drafts, events after a stop, and changes at the same time. The fixture `java-doc-store` has the schema of `doc-store`. It passes
the shared suites, the drills and a schema change in the CI job `generated-java`, and is deployed by the Kubernetes job.
