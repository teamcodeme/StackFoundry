/**
 * Full-text search (P5, ADR 0034): `integrations.search: elasticsearch` and `@Searchable` entities. A trigger on every
 * searchable table queues each change in `search_queue` in the same transaction; the indexer reads the current row
 * and indexes or removes it, so the index converges on the database even after crashes or an outage. GET
 * /<resource>/search asks the engine for ids only and loads the records through the normal read path, so tenancy,
 * row owners, drafts, soft deletes and field policies apply exactly as they do for lists.
 */
import type { DocumentEntityModel, DocumentFieldModel, EntityModel, FieldModel, ProjectModel } from '../model.js';
import { DELETED_COLUMN, DRAFT_COLUMNS, OWNER_COLUMN } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { hasSystemStatus } from '../observability/status.js';

const tenantScoped = (m: ProjectModel, e: Pick<EntityModel, 'scope'>): boolean => m.tenancy.mode !== 'single' && e.scope === 'tenant';

/**
 * Fields that go into the index: text-like fields every reader of the entity may see. A field with a read policy is
 * never indexed, or a search could reveal its contents to callers who may not read it.
 */
export function searchFields(e: EntityModel): FieldModel[] {
  return e.fields.filter(f => (f.kind === 'string' || f.kind === 'text' || f.kind === 'enum') && !f.access?.read);
}

export const searchableEntities = (m: ProjectModel): EntityModel[] => m.entities.filter(e => e.features.searchable && searchFields(e).length > 0);

/** The same for document entities (ADR 0044 part 11): top-level text-like fields without a read policy. */
export function documentSearchFields(d: DocumentEntityModel): DocumentFieldModel[] {
  return d.fields.filter(f => (f.kind === 'string' || f.kind === 'text' || f.kind === 'enum') && !f.access?.read && !f.reference);
}

export const searchableDocuments = (m: ProjectModel): DocumentEntityModel[] => (m.documents?.entities ?? []).filter(d => d.searchable && documentSearchFields(d).length > 0);

/** What a document must match to be found: not deleted, not a draft, not on its way out. */
export const documentLive = (d: DocumentEntityModel): Record<string, unknown> => ({ ...(d.softDelete ? { deletedAt: null } : {}), ...(d.draftable ? { isDraft: false } : {}), _deleting: { $exists: false } });

/** apps/api/src/search/search-client.generated.ts — the engine connection, index mappings and queries. */
export function searchClient(m: ProjectModel): string {
  const entities = searchableEntities(m);
  return file(lines(
    GENERATED_TS,
    '// Elasticsearch connection (ADR 0034). The index is derived data: the database is the system of record, and',
    '// disaster-recovery/search/reindex.generated.sh rebuilds it. Documents hold the searchable fields, the id and the',
    '// row scope (tenant, owner) only. Queries return ids; records are loaded through the API\'s own read path.',
    "import { readFileSync } from 'node:fs';",
    "import { BadRequestException, Injectable, type OnApplicationShutdown } from '@nestjs/common';",
    "import { Client } from '@elastic/elasticsearch';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    '',
    'export interface SearchResource {',
    '  readonly table: string;',
    '  /** Document field -> column. */',
    '  readonly fields: Readonly<Record<string, string>>;',
    '  readonly tenant: boolean;',
    '  readonly owner: boolean;',
    '  /** SQL condition for rows that may be found (not deleted, not drafts). */',
    '  readonly live: string;',
    '  /** Document entities (ADR 0044): the MongoDB collection and the filter for documents that may be found. */',
    '  readonly collection?: string;',
    '  readonly match?: Readonly<Record<string, unknown>>;',
    '}',
    '',
    '/** Entity name (as the queue trigger records it) -> what is indexed. */',
    'export const SEARCH_RESOURCES: Readonly<Record<string, SearchResource & { readonly token: string }>> = {',
    ...entities.map(e => {
      const live = [...(e.features.softDelete ? [`"${DELETED_COLUMN}" IS NULL`] : []), ...(e.features.draftable ? [`NOT "${DRAFT_COLUMNS.isDraft}"`] : [])].join(' AND ') || 'TRUE';
      return `  ${q(e.name)}: { token: ${q(e.kebab)}, table: ${q(e.table)}, fields: { ${searchFields(e).map(f => `${f.name}: ${q(f.column)}`).join(', ')} }, tenant: ${tenantScoped(m, e)}, owner: ${e.policy.rows === 'owner'}, live: ${q(live)} },`;
    }),
    ...searchableDocuments(m).map(d => `  ${q(d.name)}: { token: ${q(d.kebab)}, table: '', collection: ${q(d.collection)}, match: ${JSON.stringify(documentLive(d))}, fields: { ${documentSearchFields(d).map(f => `${f.name}: ${q(f.name)}`).join(', ')} }, tenant: ${tenantScoped(m, d)}, owner: ${d.policy.rows === 'owner'}, live: '' },`),
    '};',
    '',
    'export interface SearchScope {',
    '  /** Tenant of tenant-owned resources (shared tenancy). */',
    '  readonly tenant?: string | undefined;',
    '  /** Row owner when the caller only sees their own rows. */',
    '  readonly owner?: string | undefined;',
    '}',
    '',
    'export interface SearchHits {',
    '  readonly ids: readonly string[];',
    '  readonly total: number;',
    '}',
    '',
    'export type IndexOperation = { readonly token: string; readonly id: string; readonly doc: Record<string, unknown> | null };',
    '',
    'const MAX_QUERY_LENGTH = 200;',
    '/** Deepest result a page may reach: deep paging is expensive for the engine and not useful for people. */',
    'const MAX_RESULT_WINDOW = 1000;',
    '',
    '/** GET /<resource>/search?q=&page=&size= : only these parameters, bounded. */',
    'export function parseSearchQuery(raw: Readonly<Record<string, unknown>>, maxPageSize: number): { text: string; page: number; size: number } {',
    '  const bad = (message: string): never => { throw new BadRequestException(message); };',
    "  for (const key of Object.keys(raw)) if (key !== 'q' && key !== 'page' && key !== 'size') bad(`Unknown query parameter '${key}'.`);",
    "  const one = (key: string): string | undefined => { const v = raw[key]; if (v === undefined) return undefined; if (typeof v !== 'string') bad(`Parameter '${key}' must be given once.`); return v as string; };",
    "  const text = (one('q') ?? '').trim();",
    "  if (!text) bad(\"Parameter 'q' is required.\");",
    "  if (text.length > MAX_QUERY_LENGTH) bad(`Parameter 'q' is longer than ${MAX_QUERY_LENGTH} characters.`);",
    "  const int = (key: string, fallback: number, min: number, max: number): number => {",
    '    const v = one(key);',
    '    if (v === undefined) return fallback;',
    "    if (!/^\\d{1,6}$/.test(v) || Number(v) < min || Number(v) > max) bad(`Parameter '${key}' must be an integer from ${min} to ${max}.`);",
    '    return Number(v);',
    '  };',
    "  const size = int('size', Math.min(20, maxPageSize), 1, Math.min(50, maxPageSize));",
    "  const page = int('page', 0, 0, Math.floor(MAX_RESULT_WINDOW / size) - 1);",
    '  return { text, page, size };',
    '}',
    '',
    '@Injectable()',
    'export class SearchClient implements OnApplicationShutdown {',
    '  private readonly config = loadConfig().search;',
    '  private readonly client: Client | undefined;',
    '',
    '  constructor() {',
    '    const c = this.config;',
    '    this.client = c.url === undefined ? undefined : new Client({',
    '      node: c.url,',
    '      ...(c.apiKey ? { auth: { apiKey: c.apiKey } } : c.user !== undefined ? { auth: { username: c.user, password: c.pass ?? \'\' } } : {}),',
    '      tls: { rejectUnauthorized: true, ...(c.caFile ? { ca: readFileSync(c.caFile) } : {}) },',
    '      requestTimeout: c.requestTimeoutMs,',
    '      maxRetries: 1,',
    '    });',
    '  }',
    '',
    '  get configured(): boolean {',
    '    return this.client !== undefined;',
    '  }',
    '',
    '  index(token: string): string {',
    '    return `${this.config.indexPrefix}-${token}`;',
    '  }',
    '',
    '  /**',
    '   * Creates the index with its mapping when it does not exist. It is asked before every change: an engine that lost',
    '   * the index would make one with a guess at its fields, and tenants could no longer be told apart.',
    '   */',
    '  async ensure(token: string): Promise<void> {',
    '    const client = this.require();',
    '    const resource = Object.values(SEARCH_RESOURCES).find(r => r.token === token)!;',
    '    const index = this.index(token);',
    '    if (!(await client.indices.exists({ index }))) {',
    '      await client.indices.create({',
    '        index,',
    '        settings: { number_of_shards: 1 },',
    '        mappings: {',
    "          dynamic: 'strict',",
    '          properties: {',
    "            tenant_id: { type: 'keyword' },",
    "            owner_subject: { type: 'keyword' },",
    "            ...Object.fromEntries(Object.keys(resource.fields).map(f => [f, { type: 'text' }])),",
    '          },',
    '        },',
    '      }).catch((err: unknown) => {',
    "        // Another process created it first.",
    "        if (!String((err as { message?: string }).message).includes('resource_already_exists')) throw err;",
    '      });',
    '    }',
    '  }',
    '',
    '  /** Indexes or removes documents in one bulk request; throws when any operation failed. */',
    '  async apply(operations: readonly IndexOperation[]): Promise<void> {',
    '    if (operations.length === 0) return;',
    '    const client = this.require();',
    '    for (const token of new Set(operations.map(o => o.token))) await this.ensure(token);',
    '    const body = operations.flatMap(o => o.doc',
    '      ? [{ index: { _index: this.index(o.token), _id: o.id } }, o.doc]',
    '      : [{ delete: { _index: this.index(o.token), _id: o.id } }]);',
    '    const res = await client.bulk({ operations: body, refresh: this.config.refresh });',
    '    // A delete of a document that was never indexed is fine.',
    '    const failed = res.items.filter(i => { const r = i.index ?? i.delete; return r?.error && !(i.delete && r.status === 404); });',
    "    if (failed.length) throw new Error(`search engine refused ${failed.length} operation(s): ${JSON.stringify((failed[0]!.index ?? failed[0]!.delete)?.error?.type ?? 'error')}`);",
    '  }',
    '',
    '  /** Ids of the matching documents in the caller\'s scope, best match first. */',
    '  async find(token: string, text: string, scope: SearchScope, page: number, size: number): Promise<SearchHits> {',
    '    const client = this.require();',
    '    const resource = Object.values(SEARCH_RESOURCES).find(r => r.token === token)!;',
    '    const filter: Record<string, unknown>[] = [];',
    '    if (resource.tenant) filter.push({ term: { tenant_id: scope.tenant ?? \'none\' } });',
    '    if (resource.owner && scope.owner !== undefined) filter.push({ term: { owner_subject: scope.owner } });',
    '    const res = await client.search({',
    '      index: this.index(token),',
    '      from: page * size,',
    '      size,',
    '      _source: false,',
    '      track_total_hits: 10_000,',
    '      timeout: `${this.config.requestTimeoutMs}ms`,',
    "      query: { bool: { must: [{ simple_query_string: { query: text, fields: Object.keys(resource.fields), default_operator: 'and', flags: 'AND|OR|NOT|PHRASE|PREFIX|WHITESPACE' } }], filter } },",
    '    }).catch((err: unknown) => {',
    "      if ((err as { statusCode?: number }).statusCode !== 404) throw err;",
    '      return undefined; // nothing was indexed yet',
    '    });',
    '    if (!res) return { ids: [], total: 0 };',
    "    const total = typeof res.hits.total === 'number' ? res.hits.total : res.hits.total?.value ?? 0;",
    '    return { ids: res.hits.hits.map(h => h._id!).filter(Boolean), total };',
    '  }',
    '',
    '  /** Drops an index (tests, and the reindex script\'s full rebuild). */',
    '  async drop(token: string): Promise<void> {',
    '    await this.require().indices.delete({ index: this.index(token) }, { ignore: [404] });',
    '  }',
    '',
    ...(hasSystemStatus(m) ? [
      '  /** Whether the engine answers, for the status API (ADR 0066). */',
      '  async ping(): Promise<boolean> {',
      '    return await this.client?.ping() === true;',
      '  }',
      '',
    ] : []),
    '  async onApplicationShutdown(): Promise<void> {',
    '    await this.client?.close().catch(() => undefined);',
    '  }',
    '',
    '  private require(): Client {',
    "    if (!this.client) throw new Error('search engine not configured (SEARCH_URL)');",
    '    return this.client;',
    '  }',
    '}',
  ));
}

/** apps/api/src/search/search-indexer.generated.ts — applies queued changes to the index. */
export function searchIndexer(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const docs = searchableDocuments(m).length > 0;
  return file(lines(
    GENERATED_TS,
    '// Search indexer (ADR 0034). Takes queued changes in order, one API process at a time (two could tell the engine an',
    '// older state of a record last), reads each record\'s current row and indexes it, or removes it when it is gone, deleted or a draft. A',
    '// failed batch stays queued and is retried with backoff (attempts and last_error say why). Reading the current',
    '// row, not the change, makes replays and duplicates harmless.',
    "import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';",
    "import { InjectDataSource } from '@nestjs/typeorm';",
    "import type { DataSource, EntityManager } from 'typeorm';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    docs ? "import { MongoStore } from '../documents/mongo-store.generated.js';" : undefined,
    "import { SEARCH_RESOURCES, SearchClient, type IndexOperation } from './search-client.generated.js';",
    '',
    `interface QueueRow { readonly id: string; readonly resource: string; readonly resource_id: string${multi ? '; readonly tenant_id: string | null' : ''} }`,
    '',
    `const INDEXER_LOCK = ${q(`${m.name}:search-indexer`)};`,
    '',
    'export interface IndexResult {',
    '  readonly indexed: number;',
    '  readonly failed: boolean;',
    '}',
    '',
    '@Injectable()',
    'export class SearchIndexer implements OnApplicationBootstrap, OnApplicationShutdown {',
    '  private readonly config = loadConfig().search;',
    "  private readonly logger = new Logger('SearchIndexer');",
    '  private timer: NodeJS.Timeout | undefined;',
    '  private running: Promise<IndexResult> | undefined;',
    '  private failures = 0;',
    '  private stopped = false;',
    '',
    `  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly search: SearchClient${docs ? ', private readonly store: MongoStore' : ''}) {}`,
    '',
    '  onApplicationBootstrap(): void {',
    '    if (this.config.indexerEnabled && this.search.configured) this.schedule(this.config.indexerIntervalMs);',
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    this.stopped = true;',
    '    if (this.timer) clearTimeout(this.timer);',
    '    await this.running?.catch(() => undefined);',
    '  }',
    '',
    '  /** One batch. Safe to call concurrently (one runs at a time in this process). */',
    '  runOnce(): Promise<IndexResult> {',
    '    this.running ??= this.batch().finally(() => { this.running = undefined; });',
    '    return this.running;',
    '  }',
    '',
    '  private schedule(delay: number): void {',
    '    if (this.stopped) return;',
    '    this.timer = setTimeout(() => {',
    '      void this.runOnce().then(',
    '        r => {',
    '          this.failures = r.failed ? this.failures + 1 : 0;',
    '          this.schedule(r.failed ? Math.min(60_000, this.config.indexerIntervalMs * 2 ** this.failures) : r.indexed >= this.config.indexerBatchSize ? 0 : this.config.indexerIntervalMs);',
    '        },',
    '        err => {',
    "          this.logger.warn({ msg: 'search indexer failed', error: err instanceof Error ? err.message : String(err) });",
    '          this.schedule(60_000);',
    '        },',
    '      );',
    '    }, delay);',
    '    this.timer.unref();',
    '  }',
    '',
    '  private async batch(): Promise<IndexResult> {',
    '    return this.dataSource.transaction(async manager => {',
    "      const [lock] = await manager.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS alone', [INDEXER_LOCK]) as { alone: boolean }[];",
    '      if (!lock?.alone) return { indexed: 0, failed: false };',
    '      const rows = await manager.query(',
    `        'SELECT id, resource, resource_id${multi ? ', tenant_id' : ''} FROM search_queue ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED',`,
    '        [this.config.indexerBatchSize],',
    '      ) as QueueRow[];',
    '      if (rows.length === 0) return { indexed: 0, failed: false };',
    '      // The latest state of each record once: duplicates in the batch collapse.',
    '      const latest = new Map<string, QueueRow>();',
    '      for (const row of rows) latest.set(`${row.resource}:${row.resource_id}`, row);',
    '      const operations: IndexOperation[] = [];',
    '      for (const row of latest.values()) {',
    '        const resource = SEARCH_RESOURCES[row.resource];',
    '        if (!resource) continue; // no longer searchable: nothing to keep in sync',
    '        operations.push({ token: resource.token, id: row.resource_id, doc: await this.document(manager, row) });',
    '      }',
    '      try {',
    '        await this.search.apply(operations);',
    '      } catch (err) {',
    '        const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);',
    "        await manager.query('UPDATE search_queue SET attempts = attempts + 1, last_error = $2 WHERE id = ANY($1::bigint[])', [rows.map(r => r.id), message]);",
    '        return { indexed: 0, failed: true };',
    '      }',
    "      await manager.query('DELETE FROM search_queue WHERE id = ANY($1::bigint[])', [rows.map(r => r.id)]);",
    '      return { indexed: operations.length, failed: false };',
    '    });',
    '  }',
    '',
    '  /** The document for a record, or null when it must not be found (gone, deleted, a draft). */',
    '  private async document(manager: EntityManager, row: QueueRow): Promise<Record<string, unknown> | null> {',
    '    const r = SEARCH_RESOURCES[row.resource]!;',
    docs ? lines(
      "    if (r.collection) {",
      "      // A document entity: read the current document from MongoDB (the tenant is part of the stored document).",
      "      const projection = Object.fromEntries([...Object.keys(r.fields), 'tenantId', 'ownerSubject'].map(k => [k, 1]));",
      "      const found = await this.store.collection<{ _id: string } & Record<string, unknown>>(r.collection).findOne({ _id: row.resource_id, ...r.match }, { projection });",
      "      if (!found) return null;",
      "      const { _id: _ignored, tenantId, ownerSubject, ...fields } = found;",
      "      void _ignored;",
      "      return Object.fromEntries(Object.entries({ ...fields, tenant_id: tenantId, owner_subject: ownerSubject }).filter(([, v]) => v !== null && v !== undefined));",
      "    }",
    ) : undefined,
    '    const columns = [...Object.entries(r.fields).map(([f, c]) => `"${c}" AS "${f}"`), ...(r.tenant ? [\'"tenant_id"\'] : []), ...(r.owner ? [\'"owner_subject"\'] : [])];',
    multi
      ? lines(
        '    // Row-level security: read tenant rows inside the tenant they belong to.',
        "    if (row.tenant_id) await manager.query(\"SELECT set_config('app.tenant_id', $1, true)\", [row.tenant_id]);",
      )
      : undefined,
    '    const [found] = await manager.query(`SELECT ${columns.join(\', \')} FROM "${r.table}" WHERE id = $1 AND ${r.live}`, [row.resource_id]) as Record<string, unknown>[];',
    multi ? "    if (row.tenant_id) await manager.query(\"SELECT set_config('app.tenant_id', '', true)\");" : undefined,
    '    if (!found) return null;',
    '    return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== null && v !== undefined));',
    '  }',
    '}',
  ));
}

/** apps/api/src/search/search.module.generated.ts */
export function searchModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Global, Module } from '@nestjs/common';",
    "import { SearchClient } from './search-client.generated.js';",
    "import { SearchIndexer } from './search-indexer.generated.js';",
    '',
    '@Global()',
    '@Module({ providers: [SearchClient, SearchIndexer], exports: [SearchClient, SearchIndexer] })',
    'export class SearchModule {}',
  ));
}

/** disaster-recovery/search/reindex.generated.sh — queue every searchable record again. */
export function reindexScript(m: ProjectModel): string {
  const entities = searchableEntities(m);
  const documents = searchableDocuments(m);
  const multi = m.tenancy.mode !== 'single';
  return file(`#!/usr/bin/env bash
# Generated by StackFoundry. Do not edit: this file is rewritten on every generation.
# Rebuilds the search index (ADR 0034) after the engine lost it, or after a restore: queues every searchable record,
# and the indexer re-indexes them from the database (the system of record). Safe to run twice.
# Usage: DATABASE_URL=<owner role> CONFIRM_REINDEX=yes reindex.generated.sh [Entity ...]   (default: every one)
set -euo pipefail
umask 077
PSQL="\${PSQL:-psql}"
log() { printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
command -v "$PSQL" >/dev/null 2>&1 || die "psql is required"
[ -n "\${DATABASE_URL:-}" ] || die "DATABASE_URL is required"
[ "\${CONFIRM_REINDEX:-}" = yes ] || die "set CONFIRM_REINDEX=yes to queue every searchable record for indexing"${documents.length ? `
DR_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"` : ''}
all=(${[...entities, ...documents].map(e => e.name).join(' ')})
if [ "$#" -gt 0 ]; then wanted=("$@"); else wanted=("\${all[@]}"); fi
for entity in "\${wanted[@]}"; do
  table=""${multi ? '; tenant=NULL' : ''}
  case "$entity" in
${[...documents.map(d => `    ${d.name}) ${stackOf(m).documents.reindex} "$entity"; continue ;;`), ...entities.map(e => `    ${e.name}) table=${e.table}${multi ? `; tenant=${tenantScoped(m, e) ? 'tenant_id' : 'NULL'}` : ''} ;;`)].join('\n')}
    *) die "not a searchable entity: $entity (searchable: \${all[*]})" ;;
  esac
  # The owner role bypasses row-level security, so every tenant's records are queued.
  n="$("$PSQL" "$DATABASE_URL" -AtX -q -v ON_ERROR_STOP=1 -v entity="$entity" <<SQL
BEGIN;
INSERT INTO search_queue (resource, resource_id${multi ? ', tenant_id' : ''}) SELECT :'entity', id${multi ? ', $tenant' : ''} FROM "$table";
INSERT INTO audit_log (action, resource, outcome, details) VALUES ('dr.search_reindex', :'entity', 'success', json_build_object('entity', :'entity'));
SELECT count(*) FROM "$table";
COMMIT;
SQL
)"
  log "queued $entity: $n record(s)"
done
log "the indexer works through the queue (watch: SELECT count(*) FROM search_queue)"
`);
}

/**
 * disaster-recovery/search/reindex-documents.generated.mjs — queues every searchable document of one entity (ADR 0044
 * part 11). Env: MONGO_URL (a user that may read the database), MONGO_DATABASE, DATABASE_URL (owner role).
 */
export function reindexDocumentsTool(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const resources = Object.fromEntries(searchableDocuments(m).map(d => [d.name, { collection: d.collection, match: documentLive(d) }]));
  return file(lines(
    '#!/usr/bin/env node',
    '// GENERATED by StackFoundry (ADR 0044 part 11). Called by reindex.generated.sh for document entities.',
    "import { createRequire } from 'node:module';",
    '',
    "const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));",
    "const { MongoClient } = require('mongodb');",
    "const { Client } = require('pg');",
    `const RESOURCES = ${JSON.stringify(resources)};`,
    `const DATABASE = process.env.MONGO_DATABASE || ${q(m.name.replace(/[^A-Za-z0-9_-]/g, '_'))};`,
    'const die = message => { console.error(`reindex-documents: ${message}`); process.exit(2); };',
    '',
    'const entity = process.argv[2];',
    'const resource = RESOURCES[entity];',
    "if (!resource) die(`not a searchable document entity: ${entity}`);",
    "if (!process.env.MONGO_URL || !process.env.DATABASE_URL) die('MONGO_URL and DATABASE_URL are required');",
    'const mongo = new MongoClient(process.env.MONGO_URL, { serverSelectionTimeoutMS: 10000 });',
    'const pg = new Client({ connectionString: process.env.DATABASE_URL });',
    'let n = 0;',
    'try {',
    '  await mongo.connect();',
    '  await pg.connect();',
    "  const cursor = mongo.db(DATABASE).collection(resource.collection).find(resource.match, { projection: { _id: 1, tenantId: 1 } });",
    '  for await (const doc of cursor) {',
    multi
      ? "    await pg.query('INSERT INTO search_queue (resource, resource_id, tenant_id) VALUES ($1, $2, $3)', [entity, doc._id, doc.tenantId ?? null]);"
      : "    await pg.query('INSERT INTO search_queue (resource, resource_id) VALUES ($1, $2)', [entity, doc._id]);",
    '    n++;',
    '  }',
    "  await pg.query(\"INSERT INTO audit_log (action, resource, outcome, details) VALUES ('dr.search_reindex', $1, 'success', json_build_object('entity', $2::text, 'documents', $3::int))\", [entity, entity, n]);",
    '  console.error(`queued ${entity}: ${n} document(s)`);',
    '} finally {',
    '  await mongo.close().catch(() => undefined);',
    '  await pg.end().catch(() => undefined);',
    '}',
  ));
}

/** disaster-recovery/runbooks/search-recovery.md */
export function searchRunbook(m: ProjectModel): string {
  return file(`# Search recovery (${m.title})

The search index (ADR 0034) is derived data. Every change to a searchable record is queued in \`search_queue\` by the
same transaction, and the indexer applies the queue to the engine. The database is the system of record.

## Signals

- \`SELECT count(*), min(enqueued_at), max(attempts) FROM search_queue\` grows: the indexer cannot reach the engine;
  \`last_error\` says why. Writes keep working; searches may miss recent changes.
- \`GET /api/<resource>/search\` answers 503: the engine is not configured or not reachable.

## Engine down

Nothing to do for the data: changes wait in the queue. Fix the engine or SEARCH_URL; the queue drains on its own.

## Index lost, corrupted, or the mapping changed

1. Bring the engine up (the API makes a missing index again, with its mapping, at the next change).
2. \`DATABASE_URL=<owner role> CONFIRM_REINDEX=yes disaster-recovery/search/reindex.generated.sh\` queues every record.
3. Check: the queue drains to 0 and searches find recent records.

## Database restored

Run the reindex: the index may hold records that the restore removed, or miss ones it brought back. Until then,
search results are still filtered through the database, so a removed record is never returned.

## Credentials

The API's engine user needs to create, write and search the \`SEARCH_INDEX_PREFIX-*\` indexes only.
`);
}

/** tests/generated/search/search.test.ts — the queue, the indexer and the search endpoint against a real engine. */
export function searchTest(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const e = searchableEntities(m).find(x => x.actions.includes('create') && x.actions.includes('delete'));
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('search', () => {", "  it.skip('needs a searchable entity that can be created and deleted', () => {});", '});'));
  const field = searchFields(e).find(f => f.kind !== 'enum')!;
  return file(lines(
    GENERATED_TS,
    '// Search (ADR 0034) against a real engine in TEST_SEARCH_URL: committed changes are queued in the same transaction,',
    '// the indexer brings the index up to date, search finds records through the normal read path, deleted records',
    '// disappear, and writes keep working while the engine is down.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${e.camel}Body } from '../support/fixtures.generated.js';`,
    "import { SearchClient } from '../../../apps/api/src/search/search-client.generated.js';",
    "import { SearchIndexer } from '../../../apps/api/src/search/search-indexer.generated.js';",
    '',
    "const URL_ = process.env['TEST_SEARCH_URL'];",
    "const PREFIX = 'sftest-' + randomUUID().slice(0, 8);",
    `const BASE = '/api/${e.resource}';`,
    "// CI must run this suite: there a missing TEST_SEARCH_URL fails instead of skipping.",
    "const SKIP = URL_ || process.env['CI'] === 'true' ? false : 'set TEST_SEARCH_URL to a disposable Elasticsearch';",
    '',
    "describe('search', { skip: SKIP }, () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    '  let indexer: SearchIndexer;',
    '  let client: SearchClient;',
    '  const word = `zq${randomUUID().slice(0, 8)}`;',
    '  const drain = async () => { while ((await indexer.runOnce()).indexed > 0) { /* drain */ } };',
    `  const create = async (text: string) => {`,
    `    const body = { ...(await ${e.camel}Body(t.dataSource)), ${field.name}: text };`,
    '    const res = await t.request(\'POST\', BASE, { token: admin, body });',
    '    assert.equal(res.status, 201, JSON.stringify(res.body));',
    '    return (res.body as { id: string }).id;',
    '  };',
    '  const search = async (text: string, token = admin) => t.request(\'GET\', `${BASE}/search?q=${encodeURIComponent(text)}`, { token });',
    '',
    '  before(async () => {',
    "    assert.ok(URL_, 'TEST_SEARCH_URL is required in CI');",
    "    t = await startTestApp({ SEARCH_URL: URL_!, SEARCH_INDEX_PREFIX: PREFIX, SEARCH_INDEXER_ENABLED: 'false', SEARCH_REFRESH: 'true' });",
    '    await t.reset();',
    '    admin = await t.admin();',
    '    indexer = t.app.get(SearchIndexer);',
    '    client = t.app.get(SearchClient);',
    '    await drain();',
    '  });',
    '',
    '  after(async () => {',
    `    await client?.drop(${q(e.kebab)}).catch(() => undefined);`,
    '    await t?.close();',
    '  });',
    '',
    "  it('queues each committed change in the same transaction', async () => {",
    '    const id = await create(`queued ${word}`);',
    "    const queued = await t.dataSource.query('SELECT count(*)::int AS n FROM search_queue WHERE resource_id = $1', [id]) as { n: number }[];",
    '    assert.equal(queued[0]!.n, 1);',
    '    await drain();',
    "    assert.equal((await t.dataSource.query('SELECT count(*)::int AS n FROM search_queue'))[0].n, 0);",
    '  });',
    '',
    "  it('finds records by their text, best match first, through the normal read path', async () => {",
    '    const id = await create(`alpha ${word} omega`);',
    '    await drain();',
    '    const res = await search(`${word} alpha`);',
    '    assert.equal(res.status, 200, JSON.stringify(res.body));',
    '    const page = res.body as { items: { id: string }[]; total: number };',
    '    assert.ok(page.items.some(i => i.id === id));',
    '    assert.ok(page.total >= 1);',
    '  });',
    '',
    "  it('drops deleted records from the index', async () => {",
    '    const id = await create(`gone ${word}`);',
    '    await drain();',
    "    const del = await t.request('DELETE', `${BASE}/${id}`, { token: admin });",
    '    assert.ok(del.status === 204 || del.status === 200);',
    '    await drain();',
    '    const page = (await search(`gone ${word}`)).body as { items: { id: string }[] };',
    '    assert.ok(!page.items.some(i => i.id === id));',
    '  });',
    '',
    "  it('refuses callers who may not read, and bounds the query', async () => {",
    '    assert.equal((await search(word, await t.token([]))).status, 403);',
    "    assert.equal((await t.request('GET', `${BASE}/search`, { token: admin })).status, 400);",
    "    assert.equal((await search('x'.repeat(300))).status, 400);",
    "    assert.equal((await t.request('GET', `${BASE}/search?q=a&size=1000`, { token: admin })).status, 400);",
    '  });',
    ...(multi && tenantScoped(m, e) ? [
      '',
      "  it('never returns another tenant\\'s records', async () => {",
      '    const id = await create(`tenant ${word}`);',
      '    await drain();',
      '    const other = await t.createTenant();',
      "    const res = await t.request('GET', `${BASE}/search?q=${encodeURIComponent(word)}`, { token: await t.admin({ member: other }), tenant: other });",
      '    assert.equal(res.status, 200, JSON.stringify(res.body));',
      '    assert.ok(!(res.body as { items: { id: string }[] }).items.some(i => i.id === id));',
      '  });',
    ] : []),
    '',
    "  it('keeps writes working and changes queued while the engine is down', async () => {",
    '    const apply = client.apply.bind(client);',
    "    client.apply = async () => { throw new Error('engine down (test)'); };",
    '    try {',
    '      const id = await create(`down ${word}`);',
    '      const r = await indexer.runOnce();',
    '      assert.equal(r.failed, true);',
    "      const [row] = await t.dataSource.query('SELECT attempts, last_error FROM search_queue WHERE resource_id = $1', [id]) as { attempts: number; last_error: string }[];",
    '      assert.equal(row!.attempts, 1);',
    '      assert.match(row!.last_error, /engine down/);',
    '    } finally {',
    '      client.apply = apply;',
    '    }',
    '    await drain();',
    "    assert.equal((await t.dataSource.query('SELECT count(*)::int AS n FROM search_queue'))[0].n, 0);",
    '  });',
    '});',
  ));
}
