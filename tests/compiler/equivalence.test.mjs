import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { canonicalize, compile } from '../../packages/core/compiler/dist/index.js';
import { fixture, ok } from '../helpers/compiler.mjs';

const goldenUrl = new URL('../fixtures/golden/blog.ir.json', import.meta.url);
const jdl = fixture('dialects/equivalent/blog.jdl');
const gdl = fixture('dialects/equivalent/blog.gdl');

test('equivalent JDL and GDL schemas produce identical canonical IR', () => {
  const a = canonicalize(ok('blog.jdl', jdl));
  const b = canonicalize(ok('blog.gdl', gdl));
  assert.deepEqual(a, b);
});

test('canonical IR matches the golden file (set UPDATE_GOLDEN=1 to rewrite)', () => {
  const actual = JSON.stringify(canonicalize(ok('blog.jdl', jdl)), null, 2) + '\n';
  if (process.env.UPDATE_GOLDEN === '1' || !existsSync(goldenUrl)) writeFileSync(goldenUrl, actual);
  assert.equal(actual, readFileSync(goldenUrl, 'utf8'));
});

test('compilation is deterministic', () => {
  const runs = Array.from({ length: 3 }, () => JSON.stringify(compile({ file: 'blog.jdl', source: jdl })));
  assert.equal(new Set(runs).size, 1);
});

test('declaration order of entities, enums and relationships does not change the IR', () => {
  const blocks = jdl.split(/\n\s*\n/);
  const reversed = [...blocks].reverse().join('\n');
  assert.deepEqual(canonicalize(ok('r.jdl', reversed)), canonicalize(ok('blog.jdl', jdl)));
});

test('a schema can be split across files and dialects', () => {
  const r = compile([
    { file: 'types.gdl', source: 'enum PostStatus { DRAFT, PUBLISHED }' },
    { file: 'model.jdl', source: 'entity Post { status PostStatus }\nentity Blog' },
    { file: 'rel.gdl', source: 'relationship ManyToOne { Post{blog} to Blog{posts} }' },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
  assert.deepEqual(r.ir.sources, [
    { file: 'types.gdl', dialect: 'gdl' }, { file: 'model.jdl', dialect: 'jdl' }, { file: 'rel.gdl', dialect: 'gdl' },
  ]);
  assert.equal(r.ir.relationships[0].from.field, 'blog');
});

test('spans point at the declaring file and position', () => {
  const ir = ok('blog.gdl', gdl);
  const post = ir.entities.find(e => e.name === 'Post');
  assert.equal(post.span.file, 'blog.gdl');
  assert.equal(post.span.start.line, 10); // starts at the doc-annotated `@SoftDelete` line
  const title = post.fields.find(f => f.name === 'title');
  assert.deepEqual([title.span.start.line, title.span.start.column], [12, 3]);
  assert.equal(gdl.slice(title.span.start.offset, title.span.end.offset), 'string(200) title required');
});
