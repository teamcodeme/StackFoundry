// Search (P5, ADR 0034): @Searchable entities are indexed through a queue table and searched through the normal read
// path, so tenancy, row owners, drafts, soft deletes and field policies apply to search results too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-search-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const migrations = dir => readdirSync(at(dir, 'apps/api/src/database/migrations')).filter(f => /^\d{4}-.*\.generated\.ts$/.test(f)).map(f => read(dir, `apps/api/src/database/migrations/${f}`)).join('\n');

test('search: searchable tables queue their changes, and results come through the normal read path', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const sql = migrations(dir);
    assert.match(sql, /CREATE TABLE "search_queue"/);
    assert.match(sql, /CREATE TRIGGER "search_article" AFTER INSERT OR UPDATE OR DELETE ON "article" FOR EACH ROW EXECUTE FUNCTION "search_enqueue"\('Article'\)/);
    const client = read(dir, 'apps/api/src/search/search-client.generated.ts');
    assert.match(client, /'Article': \{ token: 'article', table: 'article', fields: \{ slug: 'slug', title: 'title', body: 'body' \}/);
    assert.match(client, /live: '"deleted_at" IS NULL AND NOT "is_draft"'/, 'deleted records and drafts are never indexed');
    assert.match(client, /dynamic: 'strict'/);
    assert.match(client, /_source: false/, 'the engine returns ids only');
    assert.match(client, /rejectUnauthorized: true/);
    const service = read(dir, 'apps/api/src/modules/core/entities/article/services/article.service.generated.ts');
    assert.match(service, /this\.findAll\(\{ page: 0, size: hits\.ids\.length, sort: \[\], where: \[\{ column: 'id', op: 'in', value: hits\.ids \}\] \}\)/);
    const controller = read(dir, 'apps/api/src/modules/core/entities/article/controllers/article.controller.generated.ts');
    assert.match(controller, /@Get\('search'\)\n {2}@RequirePermission\(ARTICLE_PERMISSIONS\.read\)/);
    assert.match(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'), /"\/api\/articles\/search":/);
    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /SEARCH_URL must use https:\/\/ in production/);
    assert.match(config, /SEARCH_URL needs a user and password \(or set SEARCH_API_KEY\) in production/);
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    const svc = compose.split(/^ {2}search:$/m)[1].split(/^ {2}\S/m)[0];
    assert.match(svc, /xpack\.security\.enabled: "true"/);
    assert.match(svc, /ELASTIC_PASSWORD: \$\{SEARCH_PASSWORD:\?set SEARCH_PASSWORD\}/);
    assert.doesNotMatch(svc, /ports:/, 'the engine is not published on the host');
    assert.ok(existsSync(at(dir, 'disaster-recovery/search/reindex.generated.sh')));
    assert.ok(existsSync(at(dir, 'disaster-recovery/runbooks/search-recovery.md')));
    assert.ok(existsSync(at(dir, 'tests/generated/search/search.test.ts')));
    assert.match(read(dir, '.github/workflows/ci.generated.yml'), /elasticsearch:9\.6\.0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('search: fields with a read policy are never indexed', () => {
  const dir = project('demo-store', d => {
    const p = at(d, 'config/stackfoundry.config.yaml');
    const text = readFileSync(p, 'utf8');
    assert.match(text, /^ {2}policies:\n/m);
    writeFileSync(p, text.replace(/^ {2}policies:\n/m, '  policies:\n    Article:\n      fields:\n        body: { read: [ROLE_EDITOR, ROLE_ADMIN] }\n'));
  });
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const client = read(dir, 'apps/api/src/search/search-client.generated.ts');
    assert.match(client, /fields: \{ slug: 'slug', title: 'title' \}/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('search: refused for schema and database tenancy', () => {
  const dir = project('demo-store', d => {
    const p = at(d, 'config/stackfoundry.config.yaml');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/^ {2}messaging: nats\n/m, '').replace(/^tenancy:\n(?: {2}.*\n)*/m, '').concat('tenancy:\n  mode: schema\n'));
  });
  try {
    const out = cli(dir, 'generate');
    assert.notEqual(out.exitCode, 0);
    assert.match(out.stderr + out.stdout, /@Searchable entities support tenancy single and shared for now/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('search: on Kubernetes the API gets the engine secret keys and an egress rule to the engine only', () => {
  const dir = project('kube-store', d => {
    const cfg = at(d, 'config/stackfoundry.config.yaml');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('  messaging: nats\n', '  messaging: nats\n  search: elasticsearch\n'));
    const jdl = at(d, 'jdl/store.jdl');
    writeFileSync(jdl, readFileSync(jdl, 'utf8').replace('@paginate(infinite-scroll)\n', '@paginate(infinite-scroll)\n@search(elasticsearch)\n'));
  });
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const values = read(dir, 'deploy/helm/kube-store/values.yaml');
    assert.match(values, /api-secrets: [^\n]*SEARCH_URL, SEARCH_API_KEY/);
    assert.match(values, /search:\n\s+peers:\n\s+- ipBlock:/);
    assert.match(values, /searchEngine: true/);
    assert.match(read(dir, 'deploy/helm/kube-store/templates/network-policies.yaml'), /\{\{- if \$c\.searchEngine \}\}/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
