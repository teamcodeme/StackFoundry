// Read-only GraphQL (P5, ADR 0036): POST /api/graphql over the entity services, so every REST access rule applies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-graphql-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');

test('graphql: queries go through the entity services with their read permission, and documents are bounded', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const schema = read(dir, 'apps/api/src/graphql/graphql.schema.generated.ts');
    assert.match(schema, /article\(id: ID!\): Article\n {2}articles\(page: Int, size: Int, sort: String\): ArticlePage!/);
    assert.doesNotMatch(schema, /type Mutation/);
    assert.match(schema, /articles: async \(args[^\n]*\n {6}requireRead\('article:read'\);/);
    assert.match(schema, /articleService\.findAll\(parseListQuery\(raw, ARTICLE_LIST_SPEC\)\)/, 'lists use the REST parser and limits');
    // Binary and JSON fields stay on REST.
    assert.doesNotMatch(schema, /^ {2}(image|attributes): /m);
    const controller = read(dir, 'apps/api/src/graphql/graphql.controller.generated.ts');
    assert.match(controller, /@RequirePermission\('graphql:query'\)/);
    assert.match(controller, /NoSchemaIntrospectionCustomRule/);
    assert.match(controller, /Only queries are supported/);
    assert.match(schema, /articleService\.findOne\(await recordId\(id\)\)/, 'an id is checked as in REST');
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'graphql:query': \{ public: false, roles: \[/);
    assert.match(read(dir, 'apps/api/src/config/configuration.generated.ts'), /introspection: bool\(env, 'GRAPHQL_INTROSPECTION', !production\)/);
    assert.ok(existsSync(at(dir, 'tests/generated/graphql/graphql.test.ts')));
    assert.match(read(dir, 'docs/api/graphql.generated.md'), /```graphql\n"""A referenced record/);
    assert.match(read(dir, 'apps/api/package.json'), /"graphql": "17\.1\.0"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('graphql: off by default, refused with schema tenancy, and entity names may not clash with the schema', () => {
  const off = project('db-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'apps/api/src/graphql')), false);
  } finally { rmSync(off, { recursive: true, force: true }); }
  const schema = project('schema-store', dir => writeFileSync(config(dir), readFileSync(config(dir), 'utf8') + 'api:\n  graphql: true\n'));
  try {
    const r = cli(schema, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /api\.graphql supports tenancy single and shared/);
  } finally { rmSync(schema, { recursive: true, force: true }); }
  const clash = project('demo-store', dir => writeFileSync(at(dir, 'jdl/clash.jdl'), 'entity Reference {\n  name String\n}\n'));
  try {
    const r = cli(clash, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /Reference: the name is taken in the GraphQL schema/);
  } finally { rmSync(clash, { recursive: true, force: true }); }
});

test('graphql: a role that may only read documents may ask, too', () => {
  const dir = project('doc-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8').replace('    Visit:\n', '    Visit:\n      read: [ROLE_NURSE, ROLE_ADMIN]\n')));
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'graphql:query': \{ public: false, roles: \[[^\]]*'ROLE_NURSE'/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
