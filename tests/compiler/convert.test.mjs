import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, emitSchema } from '../../packages/core/compiler/dist/index.js';
import { fixture, ok } from '../helpers/compiler.mjs';

const roundTrip = (ir, target) => {
  const out = emitSchema(ir, target);
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  return { ir: ok(`out.${target}`, out.text), out };
};

test('JDL -> GDL -> IR preserves the canonical IR of the equivalence fixture', () => {
  const ir = ok('blog.jdl', fixture('dialects/equivalent/blog.jdl'));
  assert.deepEqual(canonicalize(roundTrip(ir, 'gdl').ir), canonicalize(ir));
});

test('GDL -> JDL -> IR preserves the canonical IR of the equivalence fixture', () => {
  const ir = ok('blog.gdl', fixture('dialects/equivalent/blog.gdl'));
  assert.deepEqual(canonicalize(roundTrip(ir, 'jdl').ir), canonicalize(ir));
});

test('same-dialect round trips are lossless for the larger samples', () => {
  const store = ok('s.jdl', fixture('dialects/jdl/store.jdl'));
  assert.deepEqual(canonicalize(roundTrip(store, 'jdl').ir), canonicalize(store));
  const showcase = ok('s.gdl', fixture('dialects/gdl/go-duck-showcase.gdl'));
  assert.deepEqual(canonicalize(roundTrip(showcase, 'gdl').ir), canonicalize(showcase));
});

test('lossy conversions fail with NK6001 unless loss is allowed', () => {
  const showcase = ok('s.gdl', fixture('dialects/gdl/go-duck-showcase.gdl'));
  const strict = emitSchema(showcase, 'jdl');
  assert.equal(strict.ok, false);
  assert.deepEqual([...new Set(strict.diagnostics.filter(d => d.severity === 'error').map(d => d.code))], ['NK6001']);
  const loose = emitSchema(showcase, 'jdl', { allowLoss: true });
  assert.equal(loose.ok, true);
  const back = ok('back.jdl', loose.text);
  assert.equal(back.entities.find(e => e.name === 'Car').fields.some(f => f.name === 'tags'), false);
  const store = ok('s.jdl', fixture('dialects/jdl/store.jdl'));
  const gdl = emitSchema(store, 'gdl');
  assert.deepEqual(gdl.diagnostics.filter(d => d.severity === 'error').map(d => d.message.slice(0, 40)), [
    'GDL cannot express the table name \'store', 'GDL cannot express the unidirectional re']);
});

test('StackFoundry extensions are reported once each', () => {
  const ir = ok('a.gdl', '@Audited @SoftDelete entity A { json data  @Version int rev }');
  const r = emitSchema(ir, 'jdl');
  assert.equal(r.ok, true);
  assert.deepEqual(r.diagnostics.map(d => d.message.match(/extension (.+?);/)[1]), ['@Audited', '@SoftDelete', 'Json', '@Version on JDL fields']);
});

test('strings, patterns and docs survive escaping', () => {
  const src = '/** Multi\n * line */\nentity A {\n  /** a */ code String pattern(/^a\\/b"c$/) required\n}\nenum E { X ("x \\"y\\"") }';
  const ir = ok('e.jdl', src);
  for (const target of ['jdl', 'gdl']) {
    const back = roundTrip(ir, target).ir;
    assert.deepEqual(canonicalize(back), canonicalize(ir), target);
  }
});
