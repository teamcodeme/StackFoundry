# ADR 0044 — MongoDB document entities (Phase 5, part 1)

Status: proposed, 2026-12-25 (Phase 5). Part of #37 (MongoDB/hybrid stores).

## Context
GDL `@Document` entities and nested object fields (`data { vitals { int bpm } }`) were parsed but refused by every
generator. go-duck stores them in MongoDB next to the relational entities. The generated applications must keep their
security and disaster-recovery guarantees when a second store holds data.

## Decision
1. **Hybrid persistence.** `persistence.document: mongodb` plus `@Document` entities. Document entities live in
   MongoDB 8 (official `mongodb` driver); relational entities, identity, tenants and the audit log stay in PostgreSQL.
2. **Strict collections.** Each collection gets a `$jsonSchema` validator generated from the schema, with
   `additionalProperties: false` at every depth, `validationLevel: strict` and `validationAction: error`. The API
   applies validators and indexes at start-up (`createCollection` or `collMod`) and does not start without MongoDB.
   Unique fields get unique indexes (per tenant in shared tenancy; only documents that have the value).
3. **Same API conventions.** `GET/POST /api/<resource>`, `GET/PUT/PATCH/DELETE /api/<resource>/:id`, the same
   permissions (`<entity>:<action>`), row policy (`rows: owner`), list query (`page`, `size`, `sort`,
   `field.op=value` on top-level fields) and problem+json errors. PATCH replaces top-level fields (a nested object
   as a whole); `null` removes an optional field and is refused for a required one. Changes go to the audit log.
4. **No query injection.** Request bodies are DTO classes with `whitelist` and `forbidNonWhitelisted` at every depth,
   so `$` keys and unknown properties are refused; filter values are typed by the list parser and only ever placed
   under a fixed operator; `contains` escapes its value before it becomes a regular expression.
5. **Tenancy.** Single and shared. In shared tenancy every query and write carries the request's `tenantId` and fails
   closed without one. Schema and database tenancy are refused for now.
6. **Secure by default.** `MONGO_URL` needs credentials and `tls=true` in production (or
   `MONGO_TLS_EXEMPT_PRIVATE_NETWORK=true`), and may not disable certificate checks. Writes use
   `w: majority, j: true`. Compose runs `mongo:8.2` with authentication, an API user limited to readWrite and `collMod` on its own database, a separate
   backup user, a read-only root filesystem, no capabilities and no host port.
7. **Disaster recovery.** `backup-mongodb.generated.sh` (mongodump archive, gzip, age-encrypted, SHA-256) and
   `restore-mongodb.generated.sh` (checksum first, optional side-by-side target database). `npm run test:dr` runs a
   drill: back up, drop the collection, restore, compare, and refuse a tampered archive. Readiness checks MongoDB.

## Not yet (refused with a reason)
Relationships other than a ManyToOne from a document (see part 5), defaults on nested
or list fields, read receipts, embedded entities, gRPC, full-stack
screens, microservice topologies, and schema/database tenancy.

Part 2 (tenant recovery): in shared tenancy `export-tenant` includes the tenant's documents (canonical Extended JSON
per collection, counted in the manifest), and `restore-tenant-documents.generated.sh` restores an archive beside the
live data, replaces only that tenant's documents and drops the side database (`RESTORE_CONFIRM=<tenant>` required).
Without a replica set this is delete-then-insert per collection, not one transaction: a failure leaves the tenant's
documents missing, never mixed with another tenant's, and the restore can be run again.

Part 3 (optimistic locking): one top-level integer or long `@Version` field per document entity. The service sets it
to 1 on create. A PATCH body must send the version last read (an integer of at least 1); the update filter includes it,
so the check and the change are one atomic step, and the stored value goes up by one. A stale version answers 409.
PUT is a full replacement, as for relational entities: it does not check the version and still bumps it. The field is
never a list filter and never comes from a create body.

Part 4 (soft delete): `@SoftDelete` on a document entity stores `deletedAt` (null while live). `DELETE` stamps it and
keeps the document, so backups, tenant export and tenant restore still carry it. Every read, list, change and delete
filters on `deletedAt: null` (documents written before the annotation have no field, which MongoDB matches as null,
so adding it needs no data migration). `POST /{id}/restore` (delete permission, audited as `restore`) brings one
back. Unique indexes cover live documents only, so a deleted value can be used again, and a restore that would
duplicate it answers 409. Responses never show `deletedAt`.

Part 5 (references): `relationship ManyToOne { Doc{field} to Target }`, where Target is a relational or another
document entity, stores `<field>Id` (a uuid, required when the relationship is) on the document. On create, PUT and
PATCH the service calls the target's own service `findOne`, so the id must name a record the caller can read in the
same tenant, under the target's row and read policies; otherwise the write answers 400. The target is never joined
or embedded, and the inverse side (GDL names one by default) is not generated. Deleting the target does not touch the
documents that point at it: reads return the stored id, and a PUT or PATCH that sends it again is refused until it is
changed or cleared. Refused: a relational entity referring to a document, other relationship kinds, self references
and two documents referring to each other.

Part 6 (Kubernetes): the Helm chart gives an API with document entities a `MONGO_URL` secret key and one egress rule
to MongoDB (`documentPeers`, port 27017; replace the peer with an ipBlock for a managed MongoDB). In production the
API still needs TLS and credentials in `MONGO_URL`. The kind script runs a throwaway MongoDB (non-root, read-only root
filesystem, the same init script as Compose, so the API gets its own limited user) that only the API's pods can
reach, and the cluster-loss drill writes a marker document, takes an age-encrypted `mongodump` archive, deletes the
cluster, rebuilds it and restores the archive before it checks the marker. The first kind run found that a
readWrite-only user cannot run `collMod`, so a restarted API could not start against an existing collection; the init
script now also grants a `schemaValidator` role (`collMod` on the API's database only). A volume created before this
change needs that role granted once by an operator (`createRole` and `grantRolesToUser`, as in the init script).

Part 7 (defaults): a `default=` on a top-level scalar or enum field of a document entity makes the property optional
on create (OpenAPI shows the default), and create and PUT store the default when the body leaves it out. PATCH never
applies defaults. Defaults on nested or list fields are refused.

Part 8 (field policies): `security.policies.<Document>.fields` works as for relational entities, on top-level fields
(a nested object is hidden or protected as a whole) with the same config checks. Fields the caller may not read are
left out of every response and cannot be filtered or sorted on (400). Values the caller may not set are dropped and
audited (`policy.fields.ignored`), and a PUT keeps their stored value.

Part 9 (drafts): `@Draftable` on a document entity stores `isDraft` and `draftOfId`. `POST /{id}/draft` (update
permission, audited as `draft`) copies the fields and references into a new draft owned by the caller, with its own
version. A draft is changed with PUT and PATCH like any document. Lists leave drafts out unless the query filters on
`isDraft` or `draftOfId`. `POST /{id}/publish` writes the draft's fields onto the original (fields the caller may not
set keep their stored value; the original's version is checked and bumped, so a change made to it in the meantime
answers 409), removes the draft and is audited as `publish` on the original. Without a transaction these are two
steps: if removing the draft fails it stays, and publishing it again writes the same content. Unique indexes cover
published documents only (`isDraft: false`), so a draft can hold its original's values. A reference (`<field>Id`) may not point at
a draft: the write answers 400, because publishing replaces the draft. Deleting a document removes
its drafts. At start-up the store sets `isDraft: false` on documents written before the annotation, before it
builds the indexes. A reference to a document entity can still name a draft; that is not refused yet.

Part 10 (change events): with `integrations.messaging`, document changes reach the same PostgreSQL outbox, NATS or
MQTT subjects, live stream and AsyncAPI as relational ones (resource = entity name, actions created/updated/deleted;
a soft delete or restore is an update). MongoDB without a replica set has no multi-document transactions, so each
write stores its event in the changed document (`_events`, one atomic write). The request then copies it into
`outbox_event` (`ON CONFLICT (event_id) DO NOTHING`, so a copy made twice is one event) and pulls it from the
document. A sweep every 5 seconds finishes whatever an outage or crash left behind, so an event exists exactly when
its change was written. A hard delete first marks the document `_deleting` (invisible to every read) with its event,
and the flush removes it once the event is in the outbox. Until then its unique values stay taken, normally for
milliseconds. Events stay thin: ids only, never field values.

Part 11 (search): `@Searchable` on a document entity with `integrations.search` indexes its top-level string, text
and enum fields that have no read policy (references excluded), plus the tenant and owner for scoping. Writes carry a
pending event as in part 10 (also without messaging), and the flush adds a `search_queue` row; the existing indexer
reads the current document from MongoDB (not deleted, not a draft, not on its way out) and indexes or removes it.
`GET /{resource}/search` asks the engine for ids in the caller's scope and loads the documents through `findAll`,
so tenant, row, draft and field rules apply. `reindex.generated.sh` queues document entities through
`reindex-documents.generated.mjs` (needs `MONGO_URL`).

Part 12 (GraphQL): with `api.graphql`, each readable document entity gets a type with its top-level scalar and enum
fields (nested objects and lists stay on REST; references appear as their `<field>Id`) and two root fields, one
record and one page, that call the document service's `findOne` and `findAll`. The `<entity>:read` check, tenant,
row, draft and field rules are the REST API's; sorting on a hidden field is refused.

Part 13 (gRPC): with `api.grpc`, each readable document entity gets a message (top-level scalar and enum fields, plus
draft and audit fields; nested objects and lists stay on REST) and `Get<Entity>` / `List<Entities>` methods on the
same read service. They run through the gRPC listener's rate limit, token, tenant and `<entity>:read` checks and then
the document service, so its tenant, row, draft and field rules apply. Field numbers come from field names, as for
relational entities.

## Consequences
Two stores mean two backups: the runbook restores both and explains reconciling ids across them (there are no
cross-store foreign keys). The fixture `doc-store` runs the generated suites, the regeneration cycle and the drill
against a real MongoDB in CI.
