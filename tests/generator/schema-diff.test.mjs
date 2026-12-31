import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../packages/core/compiler/dist/index.js';
import { buildModel } from '../../packages/generators/nest/dist/index.js';
import { nest } from '../../packages/core/templates/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const options = { generatorVersion: '0.0.0' };
function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
export function schema(jdl, extra = '') {
  const { model, errors } = buildModel(ok('m.jdl', jdl), config(extra), options);
  assert.deepEqual(errors, []);
  return nest.schemaOf(model);
}
const V1 = `
entity Book { title String required maxlength(100) pages Integer min(1) isbn String unique weight Float }
entity Author { name String required }
enum Genre { NOVEL, POETRY }
entity Shelf { label String genre Genre }
relationship ManyToOne { Book{author(name)} to Author }
`;
const ids = d => d.steps.map(s => `${s.safety}:${s.id}`);

test('schema diff: an unchanged schema plans nothing; the initial migration is the diff from an empty schema', () => {
  const s = schema(V1);
  assert.deepEqual(nest.diffSchemas(s, s), { steps: [], errors: [], hints: [] });
  const initial = nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'single' }, s);
  assert.ok(initial.steps.every(x => x.safety === 'safe'));
  const sql = nest.migrationSql(initial.steps);
  assert.match(sql.up[0], /^CREATE OR REPLACE FUNCTION "audit_log_append_only"/);
  assert.ok(sql.up.indexOf(sql.up.find(x => x.startsWith('CREATE TYPE "genre"'))) < sql.up.indexOf(sql.up.find(x => x.startsWith('CREATE TABLE "shelf"'))));
  assert.match(sql.up.at(-1), /CREATE TRIGGER "audit_log_no_truncate"/);
  assert.equal(sql.down.at(-1), 'DROP FUNCTION IF EXISTS "audit_log_append_only"()');
});

test('schema diff: binary values have no cast to another type, so the column is made again', () => {
  const d = nest.diffSchemas(schema(V1.replace('weight Float', 'cover Blob')), schema(V1.replace('weight Float', 'cover String')));
  assert.ok(ids(d).includes('destructive:alter-column-type:Book.cover'));
  const { up, down } = nest.migrationSql(d.steps);
  for (const [sql, type] of [[up, 'varchar(255)'], [down, 'bytea']]) {
    const made = sql.indexOf(`ALTER TABLE "book" ADD COLUMN "cover" ${type}`);
    assert.ok(made > sql.indexOf('ALTER TABLE "book" DROP COLUMN "cover"') && !sql.some(line => line.includes('USING "cover"')), sql.join('\n'));
  }
});

test('schema diff: safety classes for additions, widening, narrowing and drops', () => {
  const v2 = V1
    .replace('title String required maxlength(100)', 'title String required maxlength(200) subtitle String')
    .replace('pages Integer min(1)', 'pages Long min(1)')
    .replace('isbn String unique', 'isbn String unique maxlength(20)')
    .replace(' weight Float', '')
    .replace('NOVEL, POETRY', 'NOVEL, POETRY, ESSAY')
    .replace('name String required', 'name String required born LocalDate required');
  const d = nest.diffSchemas(schema(V1), schema(v2));
  assert.deepEqual(d.errors, []);
  assert.deepEqual(ids(d).sort(), [
    'destructive:alter-column-type:Book.isbn',
    'destructive:drop-column:Book.weight',
    'may-fail:add-column:Author.born',
    'safe:add-column:Book.subtitle',
    'safe:add-enum-value:Genre.ESSAY',
    'safe:alter-column-type:Book.pages',
    'safe:alter-column-type:Book.title',
  ]);
  const sql = nest.migrationSql(d.steps);
  assert.ok(sql.up.includes(`ALTER TYPE "genre" ADD VALUE 'ESSAY'`));
  assert.ok(sql.up.includes('ALTER TABLE "book" ALTER COLUMN "title" TYPE varchar(200) USING "title"::varchar(200)'));
  assert.ok(sql.up.includes('ALTER TABLE "book" DROP COLUMN "weight"'));
  assert.ok(sql.down.includes('ALTER TABLE "book" ADD COLUMN "weight" real'), 'down re-creates a dropped column (empty)');
  assert.match(d.steps.find(s => s.id === 'drop-column:Book.weight').lossy, /empty/);
});

test('schema diff: constraints, required and enum removals', () => {
  const v2 = V1.replace('label String', 'label String required unique').replace('NOVEL, POETRY', 'NOVEL').replace('pages Integer min(1)', 'pages Integer min(0) max(5000)');
  const d = nest.diffSchemas(schema(V1), schema(v2));
  assert.deepEqual(ids(d).sort(), [
    'destructive:drop-enum-value:Genre.POETRY',
    'may-fail:add-constraint:Book.ck_book_pages_max',
    'may-fail:add-constraint:Book.ck_book_pages_min',
    'may-fail:add-constraint:Shelf.uq_shelf_label',
    'may-fail:set-not-null:Shelf.label',
    'safe:drop-constraint:Book.ck_book_pages_min',
  ]);
  const swap = d.steps.find(s => s.kind === 'drop-enum-value');
  assert.deepEqual(swap.up, [
    'ALTER TYPE "genre" RENAME TO "genre__old"', `CREATE TYPE "genre" AS ENUM ('NOVEL')`,
    'ALTER TABLE "shelf" ALTER COLUMN "genre" TYPE "genre" USING "genre"::text::"genre"', 'DROP TYPE "genre__old"',
  ]);
});

test('schema diff: entity and relation drops are destructive, with rename hints; renames are renames', () => {
  const v2 = V1.replace('entity Author {', 'entity Writer {').replace('to Author', 'to Writer').replace('Book{author(name)}', 'Book{writer(name)}').replace('weight Float', 'mass Float');
  const before = schema(V1); const after = schema(v2);
  const dropped = nest.diffSchemas(before, after);
  assert.ok(ids(dropped).includes('destructive:drop-table:Author'));
  assert.ok(ids(dropped).includes('destructive:drop-column:Book.weight'));
  assert.ok(dropped.hints.some(h => h.includes('--rename Author=Writer')));
  assert.ok(dropped.hints.some(h => h.includes('--rename Book.weight=mass')));

  const renamed = nest.diffSchemas(before, after, { tables: { Author: 'Writer' }, columns: { Book: { weight: 'mass', author: 'writer' } } });
  assert.deepEqual(renamed.errors, []);
  assert.ok(renamed.steps.every(s => s.safety === 'safe'), ids(renamed).join('\n'));
  const sql = nest.migrationSql(renamed.steps).up;
  assert.ok(sql.includes('ALTER TABLE "author" RENAME TO "writer"'));
  assert.ok(sql.includes('ALTER TABLE "book" RENAME COLUMN "weight" TO "mass"'));
  assert.ok(sql.includes('ALTER TABLE "book" RENAME COLUMN "author_id" TO "writer_id"'));
  assert.ok(sql.includes('ALTER TABLE "writer" RENAME CONSTRAINT "pk_author" TO "pk_writer"'));
  assert.ok(sql.includes('ALTER INDEX "ix_book_author_id" RENAME TO "ix_book_writer_id"'));
  assert.ok(!sql.some(s => /DROP|CREATE TABLE/.test(s)), 'no drop and add for a rename');

  const bad = nest.diffSchemas(before, after, { tables: { Nope: 'Writer' }, columns: { Book: { colour: 'mass' } } });
  assert.deepEqual(bad.errors, [
    '--rename Nope=Writer: Nope is not in the previous schema snapshot',
    '--rename Book.colour=mass: Book.colour is not in the previous schema snapshot',
  ]);
});

test('schema diff: shared tenancy adds RLS for new tables; a tenancy change is refused', () => {
  const shared = 'tenancy:\n  mode: shared\n';
  const d = nest.diffSchemas(schema(V1, shared), schema(V1 + 'entity Review { stars Integer }\n', shared));
  assert.deepEqual(ids(d), ['safe:create-table:Review', 'safe:enable-rls:Review']);
  assert.match(d.steps[0].up[0], /"tenant_id" uuid NOT NULL DEFAULT "current_tenant_id"\(\)/);
  const moved = nest.diffSchemas(schema(V1), schema(V1, shared));
  assert.match(moved.errors[0], /tenancy changes from single to shared/);
});

test('schema diff: down() reverses up() step by step (applying both to the schema gives the start)', () => {
  const v2 = V1.replace('weight Float', 'mass Float').replace('NOVEL, POETRY', 'NOVEL, POETRY, ESSAY').concat('entity Review { stars Integer required }\nrelationship ManyToOne { Review{book} to Book }\n');
  const d = nest.diffSchemas(schema(V1), schema(v2));
  const { up, down } = nest.migrationSql(d.steps);
  assert.equal(down.filter(s => s.startsWith('DROP TABLE "review"')).length, 1);
  assert.ok(down.indexOf('ALTER TABLE "review" DROP CONSTRAINT "fk_review_book_id"') < down.indexOf('DROP TABLE "review"'));
  assert.ok(up.length > 0 && down.length > 0);
});

test('schema tenancy (ADR 0022): tenant tables are placed per tenant schema, migrations run there, provisioning follows', () => {
  const T = 'tenancy: { mode: schema }';
  const base = `
entity Book { title String required }
enum Genre { NOVEL, POETRY }
@tenancy(global)
entity Shelf { label String genre Genre }
relationship ManyToOne { Book{shelf(label)} to Shelf }
`;
  const s1 = schema(base, T);
  assert.equal(s1.tenancy, 'schema');
  const table = key => s1.tables.find(t => t.key === key);
  assert.equal(table('Book').placement, 'tenant');
  assert.equal(table('Shelf').placement, undefined, 'global data stays in public');
  assert.ok(!table('Book').columns.some(c => c.name === 'tenant_id') && !table('Book').rlsPolicy, 'no tenant column, no RLS');
  assert.match(table('@tenant').columns.find(c => c.key === 'schema_name').type, /GENERATED ALWAYS AS \('t_' \|\| replace\(id::text, '-', ''\)\) STORED/);
  const provision = s1.routines.find(r => r.key === 'provision_tenant_schema');
  assert.match(provision.create, /SECURITY DEFINER SET search_path = public, pg_catalog/);
  assert.match(provision.create, /pg_advisory_xact_lock/);
  assert.match(provision.create, /EXECUTE 'CREATE TABLE "book"/);
  assert.doesNotMatch(provision.create, /CREATE TABLE "shelf"/);

  const initial = nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'schema' }, s1);
  const scopeOf = id => initial.steps.find(x => x.id === id)?.scope;
  assert.equal(scopeOf('create-table:Book'), 'tenant');
  assert.equal(scopeOf('add-constraint:Book.fk_book_shelf_id'), 'tenant', 'a tenant table may reference global data in public');
  assert.equal(scopeOf('create-table:Shelf'), undefined);
  assert.equal(scopeOf('create-enum:Genre'), undefined, 'enum types are shared, in public');
  const file = nest.migrationFile({ seq: 1, slug: 'initial-schema' }, initial.steps);
  assert.match(file, /import \{ inTenantSchemas \} from '\.\.\/tenant-schemas\.generated\.js';/);
  assert.match(file, /await inTenantSchemas\(queryRunner, \[\n\s+`CREATE TABLE "book"/);

  // A new tenant column runs in every tenant schema and replaces the provisioning function in the same migration.
  const s2 = schema(base.replace('title String required', 'title String required\n  isbn String'), T);
  const d = nest.diffSchemas(s1, s2);
  assert.deepEqual(d.steps.map(x => `${x.scope ?? 'public'}:${x.id}`), ['tenant:add-column:Book.isbn', 'public:replace-routine:provision_tenant_schema']);
  // Rebuilding an enum converts tenant columns in every tenant schema, between the shared type changes.
  const s3 = schema(base.replace('@tenancy(global)\nentity Shelf', 'entity Shelf').replace('NOVEL, POETRY', 'POETRY, NOVEL'), T);
  const reorder = nest.diffSchemas(s3, schema(base.replace('@tenancy(global)\nentity Shelf', 'entity Shelf'), T));
  const swap = nest.migrationFile({ seq: 2, slug: 'schema-update' }, reorder.steps);
  assert.match(swap, /ALTER TYPE "genre" RENAME TO "genre__old"`\);\n.*CREATE TYPE "genre"[^\n]*\n\s+await inTenantSchemas\(queryRunner, \[\n\s+`ALTER TABLE "shelf" ALTER COLUMN "genre" TYPE "genre"/);
  // Moving an entity between public and the tenant schemas is a data migration, not a generated one.
  assert.match(nest.diffSchemas(s1, s3).errors.join('\n'), /Shelf moves from public into every tenant schema/);
});

