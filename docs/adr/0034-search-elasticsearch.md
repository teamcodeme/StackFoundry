# ADR 0034: Full-text search through a queue table

- Status: accepted
- Date: 2026-12-25
- Phase: P5 (part of #37)

## Context
go-duck and JHipster mark entities `@Searchable` / `@search(elasticsearch)`. A search index is a second copy of
the data. It must not show callers anything the REST API would hide (other tenants, other owners' rows, drafts,
deleted records, fields behind a read policy), and it must catch up after crashes and outages.

## Decision
1. **Config.** `integrations.search: elasticsearch` plus `@Searchable` on entities. Capabilities
   `feature.searchable` and `integration.search.elasticsearch` are supported by `native-nestjs`, for tenancy single
   and shared. Schema and database tenancy are refused for now, and so were Kubernetes projects until the addendum below.
2. **Queue table, not dual writes.** An `AFTER INSERT OR UPDATE OR DELETE` trigger on every searchable table writes
   `search_queue (resource, resource_id, tenant_id)` in the same transaction. The indexer takes batches in order
   with `FOR UPDATE SKIP LOCKED`, reads each record's **current** row and indexes it, or removes it when it is gone,
   soft-deleted or a draft. Reading the current row makes duplicates and replays harmless. Failures leave the rows
   queued with `attempts` and `last_error`, and the indexer backs off.
3. **Index only what every reader may see.** Documents hold the id, the row scope (`tenant_id`, `owner_subject`)
   and the string, text and enum fields that have no read policy. A field with a read policy is never indexed, or
   a query could reveal its contents. Mappings are `dynamic: strict`.
4. **Results through the read path.** `GET /api/<resource>/search?q=&page=&size=` needs the read permission. The
   engine gets the query (simple query syntax, at most 200 characters) filtered by tenant and row owner, and
   returns ids only (`_source: false`). The records then come from `findAll` with `id in (...)`, so RLS, owners,
   drafts, soft deletes and field redaction apply as for lists. The order is the engine's ranking. Pages are capped
   at 50 and the result window at 1000. The endpoint answers 503 while the engine is unavailable.
5. **Secure by default.** Production needs `https://` and credentials (`SEARCH_API_KEY` preferred, with a role
   limited to the `SEARCH_INDEX_PREFIX-*` indexes) unless `SEARCH_TLS_EXEMPT_PRIVATE_NETWORK=true`. Certificates
   are verified. Compose runs `elasticsearch:9.6.0` with security on, a password from the environment, no
   capabilities, a memory limit and no host port.
6. **Disaster recovery.** The index is derived data. `disaster-recovery/search/reindex.generated.sh`
   (`CONFIRM_REINDEX=yes`, audited) queues every record again. Runbook `search-recovery.md` covers engine
   outages, lost indexes and database restores. Restore checks include `search_queue`.
7. **Tests.** Generated `tests/generated/search/search.test.ts` runs against a real engine (`TEST_SEARCH_URL`; it
   fails in CI without one). It covers queueing in the transaction, finding records, deleted records leaving the
   index, permissions and query bounds, writes while the engine is down, and other tenants in shared tenancy.

## Consequences
Every write to a searchable table pays one extra insert. Search results lag writes by the indexer interval (1 s by
default). Total counts come from the engine, which is scoped like the read path except for drafts and deletions
already removed. Highlighting, facets, per-field queries, OpenSearch and the Helm wiring are follow-ups.

## Addendum (2026-12-31): one indexer, and an index that is checked
[ADR 0087](0087-go-search.md) brings search to Go services and corrects two points here. The indexer now holds an advisory lock,
so one process at a time takes a batch: with `SKIP LOCKED` alone, an older state of a record could be indexed last. The index
is checked before every batch and not once per process, so an engine that lost it never makes one with guessed fields.

## Addendum (2026-12-25): Kubernetes
The Helm chart now wires search: an API with `@Searchable` entities gets `SEARCH_URL` and `SEARCH_API_KEY` in its
Secret (empty = no engine: changes wait in `search_queue` and search answers 503) and one more egress rule, to
`networkPolicy.search.peers` on `networkPolicy.search.ports`. The default peer is any public address on 443 (a
managed engine); add a podSelector or namespaceSelector peer and port 9200 for an in-cluster engine. Other APIs get
no such rule. The kind setup leaves `SEARCH_URL` empty.
