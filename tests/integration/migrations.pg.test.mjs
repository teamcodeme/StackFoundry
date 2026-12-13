// Data preservation on PostgreSQL (P3 exit criterion): migrations planned from schema diffs keep existing rows
// through additions, renames, widening and drops; down() takes every change back; failing steps change nothing.
// Needs STACKFOUNDRY_TEST_DATABASE_URL (a role with CREATEDB) and psql; skipped otherwise. CI runs it on PostgreSQL 17.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../../packages/core/compiler/dist/index.js';
import { buildModel } from '../../packages/generators/nest/dist/index.js';
import { nest } from '../../packages/core/templates/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const url = process.env.STACKFOUNDRY_TEST_DATABASE_URL;
const psqlBin = process.env.PSQL ?? 'psql';
const ready = !!url && spawnSync(psqlBin, ['--version']).status === 0;
const skip = ready ? false : 'needs STACKFOUNDRY_TEST_DATABASE_URL and psql';

function schema(jdl, extra = '') {
  const c = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  const { model, errors } = buildModel(ok('m.jdl', jdl), c.config, { generatorVersion: '0.0.0' });
  assert.deepEqual(errors, []);
  return nest.schemaOf(model);
}

const work = ready ? mkdtempSync(join(tmpdir(), 'sf-pg-')) : '';
let n = 0;
/** A fresh database; returns a function running SQL in it. */
function database() {
  const name = `sf_regen_${process.pid}_${n++}`;
  execFileSync(psqlBin, [url, '-qAtX', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE ${name}`]);
  const target = new URL(url); target.pathname = '/' + name;
  const db = target.toString();
  /** Run statements as one transaction, like a TypeORM migration. Returns { ok, stderr }. */
  const exec = statements => {
    const file = join(work, `${name}-${n++}.sql`);
    writeFileSync(file, statements.map(s => s + ';').join('\n') + '\n');
    const r = spawnSync(psqlBin, [db, '-qAtX', '-1', '-v', 'ON_ERROR_STOP=1', '-f', file], { encoding: 'utf8' });
    return { ok: r.status === 0, stderr: r.stderr };
  };
  const query = sql => execFileSync(psqlBin, [db, '-qAtX', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
  return { name, exec, query, must: statements => { const r = exec(statements); assert.ok(r.ok, r.stderr); } };
}
test.after(() => {
  if (!ready) return;
  for (let i = 0; i < n; i++) spawnSync(psqlBin, [url, '-qAtX', '-c', `DROP DATABASE IF EXISTS sf_regen_${process.pid}_${i} WITH (FORCE)`]);
  rmSync(work, { recursive: true, force: true });
});

const V1 = `
entity Book { title String required maxlength(100) pages Integer weight Float subtitle String }
entity Author { name String required }
enum Genre { NOVEL, POETRY }
entity Shelf { label String genre Genre }
relationship ManyToOne { Book{author(name)} to Author }
`;
const V2 = V1.replace('entity Author {', 'entity Writer {').replace('to Author', 'to Writer').replace('Book{author(name)}', 'Book{writer(name)}')
  .replace('weight Float', 'mass Float').replace('maxlength(100)', 'maxlength(200)').replace('NOVEL, POETRY', 'NOVEL, POETRY, ESSAY')
  .concat('entity Review { stars Integer required min(1) max(5) }\nrelationship ManyToOne { Review{book} to Book }\n');
const V3 = V2.replace(' subtitle String', '').replace('pages Integer', 'pages Long');
const RENAMES_V2 = { tables: { Author: 'Writer' }, columns: { Book: { weight: 'mass', author: 'writer' } } };

test('PostgreSQL: rows survive renames, additions, widening and drops; down() goes all the way back', { skip }, () => {
  const db = database();
  const s1 = schema(V1); const s2 = schema(V2); const s3 = schema(V3);
  const initial = nest.migrationSql(nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'single' }, s1).steps);
  db.must(initial.up);
  db.must([
    `INSERT INTO author (id, name) VALUES ('00000000-0000-0000-0000-00000000000a', 'Ursula')`,
    `INSERT INTO book (title, pages, weight, subtitle, author_id) VALUES ('Earthsea', 183, 0.4, 'A Wizard', '00000000-0000-0000-0000-00000000000a')`,
    `INSERT INTO shelf (label, genre) VALUES ('fiction', 'NOVEL')`,
  ]);
  const d12 = nest.diffSchemas(s1, s2, RENAMES_V2);
  assert.deepEqual(d12.errors, []);
  assert.ok(d12.steps.every(s => s.safety === 'safe'), 'renames and additions are safe');
  const m12 = nest.migrationSql(d12.steps);
  db.must(m12.up);
  assert.equal(db.query(`SELECT b.title || '|' || b.pages || '|' || b.mass || '|' || w.name FROM book b JOIN writer w ON w.id = b.writer_id`), 'Earthsea|183|0.4|Ursula');
  db.must([`INSERT INTO review (stars, book_id) SELECT 5, id FROM book`, `INSERT INTO shelf (label, genre) VALUES ('essays', 'ESSAY')`]);

  const d23 = nest.diffSchemas(s2, s3);
  assert.deepEqual(d23.steps.map(s => `${s.safety}:${s.id}`), ['safe:alter-column-type:Book.pages', 'destructive:drop-column:Book.subtitle']);
  const m23 = nest.migrationSql(d23.steps);
  db.must(m23.up);
  assert.equal(db.query(`SELECT pages || '|' || pg_typeof(pages) FROM book`), '183|bigint');
  assert.equal(db.query(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'book' AND column_name = 'subtitle'`), '0');

  // Back down: subtitle returns empty (it was dropped), every other value is intact.
  db.must(m23.down);
  assert.equal(db.query(`SELECT coalesce(subtitle, '<null>') || '|' || pg_typeof(pages) FROM book`), '<null>|integer');
  db.must(['DELETE FROM review', `DELETE FROM shelf WHERE genre = 'ESSAY'`]);
  db.must(m12.down);
  assert.equal(db.query(`SELECT b.title || '|' || b.weight || '|' || a.name FROM book b JOIN author a ON a.id = b.author_id`), 'Earthsea|0.4|Ursula');
  db.must(initial.down);
  assert.equal(db.query(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`), '0');
});

test('PostgreSQL: a step that cannot apply rolls the whole migration back', { skip }, () => {
  const db = database();
  const s1 = schema(V1);
  db.must(nest.migrationSql(nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'single' }, s1).steps).up);
  db.must([`INSERT INTO shelf (label, genre) VALUES (NULL, 'POETRY')`]);
  // Removing an enum value still in use, and making a column with NULLs required, both fail: nothing changes.
  const removal = nest.diffSchemas(s1, schema(V1.replace('NOVEL, POETRY', 'NOVEL').replace('label String', 'label String required')));
  assert.deepEqual(removal.steps.map(s => `${s.safety}:${s.id}`).sort(), ['destructive:drop-enum-value:Genre.POETRY', 'may-fail:set-not-null:Shelf.label']);
  const r = db.exec(nest.migrationSql(removal.steps).up);
  assert.equal(r.ok, false);
  assert.equal(db.query(`SELECT coalesce(label, '<null>') || '|' || genre FROM shelf`), '<null>|POETRY');
  assert.equal(db.query(`SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'genre'`), 'NOVEL,POETRY');
  // Once the data allows it, the same migration applies.
  db.must([`UPDATE shelf SET label = 'poems', genre = 'NOVEL'`]);
  db.must(nest.migrationSql(removal.steps).up);
  assert.equal(db.query(`SELECT string_agg(enumlabel, ',') FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'genre'`), 'NOVEL');
});

test('PostgreSQL: shared tenancy keeps row-level security through a rename and a new table', { skip }, () => {
  const shared = 'tenancy:\n  mode: shared\n';
  const db = database();
  const s1 = schema(V1, shared); const s2 = schema(V2, shared);
  db.must(nest.migrationSql(nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'shared' }, s1).steps).up);
  db.must([`INSERT INTO tenant (id, slug, name) VALUES ('00000000-0000-0000-0000-000000000001', 'acme', 'Acme')`]);
  db.must([`SET LOCAL app.tenant_id = '00000000-0000-0000-0000-000000000001'`, `INSERT INTO author (name) VALUES ('Ursula')`, `INSERT INTO book (title, author_id) SELECT 'Earthsea', id FROM author`]);
  db.must(nest.migrationSql(nest.diffSchemas(s1, s2, RENAMES_V2).steps).up);
  assert.equal(db.query(`SELECT string_agg(tablename || ':' || rowsecurity, ',' ORDER BY tablename) FROM pg_tables WHERE tablename IN ('writer', 'book', 'review')`), 'book:true,review:true,writer:true');
  assert.equal(db.query(`SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE tablename IN ('writer', 'review')`), 'tenant_isolation_review,tenant_isolation_writer');
  assert.equal(db.query(`SELECT b.title || '|' || w.name FROM book b JOIN writer w ON w.id = b.writer_id AND w.tenant_id = b.tenant_id`), 'Earthsea|Ursula');
});
