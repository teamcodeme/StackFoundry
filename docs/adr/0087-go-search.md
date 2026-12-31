# ADR 0087: Full-text search in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0034](0034-search-elasticsearch.md), [0078](0078-native-go-backend.md)

## Context

With `integrations.search: elasticsearch`, records of `@Searchable` entities can be found by their text. NestJS services have
this; Go services need the same route, settings, queue table and index, so that either can take over from the other.

## Decision

1. **The contract is that of ADR 0034**: `GET /api/<resource>/search?q=&page=&size=`, the `SEARCH_*` settings, the
   `search_queue` table with its triggers, and the names and fields of the indexes.
2. **The engine only chooses, the database shows.** `search` returns ids; `record/search.go` reads those records with the
   conditions of a list. An index that is behind, or wrong, can hide a record but never show one to the wrong caller.
3. **One indexer at a time, over all replicas**, by an advisory lock in PostgreSQL. With `SKIP LOCKED` alone, two replicas could
   take two changes of one record, and the older state could reach the engine last. NestJS services had this fault and are
   fixed too.
4. **The index is checked before every change, not once per process.** When an engine loses an index while the service runs, the
   next change would make it again with fields guessed by the engine. The tenant would then be ordinary text that is cut
   into words, and no tenant would find anything. NestJS services had this fault too. The check costs one small request per batch.
5. **No client library.** Five requests of the HTTP API are needed, so `net/http` does it: TLS 1.2 or newer, a CA file, no
   redirects (they would carry the credentials elsewhere), and a limit on time and on the size of answers.
6. **A `search` suite for every language**, with a server of its own choice (`TEST_SEARCH_URL`) and indexes for each run.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody else answers as the engine | Production needs `https://`; the certificate is verified, with `SEARCH_TLS_CA_FILE` for a private CA |
| Tampering | Text of a caller changes the query | It is a JSON value in `simple_query_string` with few operators; it cannot name fields or widen the filter |
| Repudiation | Nobody knows who queued everything again | `reindex.generated.sh` writes to the audit log |
| Information disclosure | A search finds what a list hides | Tenant and owner are filters in the engine, and the database applies all rules once more |
| Information disclosure | Guessing the content of a protected field | Fields with a read policy are never sent to the engine |
| Information disclosure | The password shows up in logs | Settings are refused without repeating them; errors hold only the status and the kind |
| Denial of service | Expensive queries | 200 characters, 50 records a page, the first 1,000 hits, a time limit, and the rate limit of the API |
| Elevation of privilege | The key of the service opens other indexes | It needs to create, write and search `SEARCH_INDEX_PREFIX-*` only |

## Disaster recovery

The index holds nothing that the database does not. `disaster-recovery/runbooks/search-recovery.md` and `reindex.generated.sh`
are the ones of ADR 0034. The suite removes the index behind the back of the service, runs the script, and expects to find the
record again, with tenants still apart.

## Not covered

- Highlighting, facets and OpenSearch, as in ADR 0034.
- For a moment while the engine makes an index, searches answer 503.

## Testing

The runtime tests the queue against a server in memory and the client on a real Elasticsearch 9.6. The `search` suite runs in CI on
`go-store` and `go-tenant-store`, and on `demo-store`, `tenant-store` and `doc-store` (NestJS). It has not run against a managed
engine.
