# ADR 0096: MongoDB documents in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0044](0044-mongodb-document-entities.md), [0052](0052-embedded-entities.md), [0078](0078-native-go-backend.md)

## Context

With `persistence.document: mongodb`, a NestJS service keeps `@Document` entities in MongoDB, next to the tables in PostgreSQL. Go
services refused such a project.

## Decision

1. **Collections, validators, indexes, routes, settings and backups are those of ADR 0044.** A project can change between a NestJS and a
   Go service and keep its documents. A test compares the validators of both.
2. **An entity is a description**, as for tables: a generated file says which fields, objects and lists a document has. One package,
   `internal/platform/document`, does the rest. It checks each value with the code that checks the values of tables, so both give the
   same answers to the same mistake.
3. **The rest of the service does not know the driver.** `service` works with the interface `Documents`. Only a project with documents
   compiles the MongoDB client into its program.
4. **GraphQL, gRPC and search ask one reader for a resource**, whether it is in a table or in a collection. Permissions, tenants, row
   owners and field rules hold there once.
5. **A change and its event are one write.** MongoDB and PostgreSQL share no transaction, so the event is stored inside the document, and
   then moved to the outbox. Its id is in the outbox once. A round in the background moves what a stopped service left behind.
6. **A change writes the fields that change**, not the whole document. Two changes at the same time cannot undo each other's other
   fields, and cannot lose the event of the other.
7. **Operators use the program of the service**: `api documents export | restore | drop`. The scripts are those of NestJS services, with
   this command in place of the Node.js tool.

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

Backup, restore, runbook, and recovery of one tenant are those of ADR 0044, with the same archives. RPO and RTO follow the tier of the
project. The drill deletes the documents, restores them from an encrypted archive, compares them, and refuses an archive that was changed.
New tests restore one tenant and queue every document for a new search index. The cluster-loss drill includes MongoDB.

While the documents of one tenant are replaced, a failure can leave some of them out, because a single MongoDB server has no transactions.
The archive is still there, and the same command can run again.

## Changes for NestJS services

- Restoring the documents of one tenant from a side database with a misspelt name deleted the live ones and put nothing back. It now
  refuses a database without collections.
- The recovery scripts for documents work from every folder.

## Not covered

- As in NestJS: record tools, reports, bulk changes, questions in plain language and offline clients for documents, and tenants with a
  schema or a database of their own.
- In NestJS services, `PUT` and publishing a draft still write the whole document, so a change at the same moment can be lost.

## Testing

The runtime tests run against MongoDB, PostgreSQL and Elasticsearch: nested values, operators in bodies and filters, tenants, owners,
versions, drafts, events after a stop, and changes at the same time. The new conformance suite `documents` runs for both languages. The
fixture `go-doc-store` has the schema of `doc-store`. It passes the suites and drills in the CI job `generated-go`, and is deployed by the
Kubernetes job.
