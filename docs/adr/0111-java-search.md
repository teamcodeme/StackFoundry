# ADR 0111: Full-text search in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0034](0034-search-elasticsearch.md), [0087](0087-go-search.md), [0100](0100-native-java-backend.md)

## Context

With `integrations.search: elasticsearch`, records of `@Searchable` entities can be found by their text. NestJS and Go services have
this; Java services refused the setting.

## Decision

1. **The contract is that of ADR 0034 and 0087**: the same route, `SEARCH_*` settings, queue table, index names and fields, so a Java
   service can take over the index of a NestJS or Go service, and the other way round.
2. **The engine only chooses, the database shows.** The engine returns ids, and `record/RecordSearch` reads those records with the
   conditions of a list. An old or wrong index can hide a record but never show one to the wrong caller.
3. **One indexer at a time over all replicas**, by an advisory lock in PostgreSQL. It checks that an index is there before each batch.
4. **No client library.** Five requests are needed, so the HTTP client of the JDK does it: TLS 1.2 or newer, no redirects, and a limit
   on the size of answers. Its own time limit ends when the headers arrive, so the whole call has one of ours (`task/TimeLimit`,
   which the cache uses too).
5. **A request is sent once more when the connection fails.** The client of the JDK does not repeat a `POST` on a connection that the
   engine has closed in the meantime. Every request here can be repeated without harm.
6. **Certificates of a private authority are read by one class** (`config/Authority`) for brokers and search.

## Security (STRIDE)

The controls of ADR 0087 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Somebody else answers as the engine | Production needs `https://`; with `SEARCH_TLS_CA_FILE` only that authority is trusted |
| Tampering | Text of a caller changes the query | It is a JSON value with few operators; it cannot name fields or widen the filter |
| Information disclosure | The configuration is printed, with the password | The password and key are not part of the text of the settings, and errors do not repeat the address |
| Information disclosure | A search without a tenant finds the records of all | It is refused before the engine is asked |
| Denial of service | The engine is slow or sends without end | Each call ends after `SEARCH_TIMEOUT_MS`; the caller gets 503 and everything else goes on |

## Disaster recovery

The index holds nothing that the database does not. `disaster-recovery/runbooks/search-recovery.md` and `reindex.generated.sh` are
those of ADR 0034. The suite removes the index behind the back of the service, runs the script, and expects to find the record again,
with tenants still apart.

## Not covered

- Highlighting, facets and OpenSearch, as in ADR 0034, and tenants with a schema or database of their own.

## Testing

The runtime tests the client and the indexer on a real Elasticsearch 9.6, and the rules with a server that gives wrong answers. The
`search` suite runs in CI on `java-store` and `java-tenant-store`. It has not run against a managed engine.
