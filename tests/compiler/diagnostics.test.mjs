import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, formatDiagnostic, DIAGNOSTIC_CODES, MAX_SOURCE_LENGTH } from '../../packages/core/compiler/dist/index.js';
import { codes, errors } from '../helpers/compiler.mjs';

test('syntax errors carry precise positions', () => {
  assert.deepEqual(errors('t.jdl', 'entity A {\n  name String required,\n  oops\n}'), ['NK2002@4:1']);
  assert.deepEqual(errors('t.gdl', 'entity A {\n  string x\n'), ['NK2002@3:1']);
  assert.deepEqual(errors('t.gdl', 'entity A { string x ; }'), ['NK2001@1:21']);
});

test('names are validated', () => {
  assert.deepEqual(codes('t.jdl', 'entity A { id Long }'), ['NK3011']);
  assert.deepEqual(codes('t.jdl', 'entity A { my-field String }'), ['NK3011']);
  assert.deepEqual(codes('t.jdl', 'entity _A'), ['NK3011']);
  assert.deepEqual(codes('t.jdl', 'entity A (bad-table)'), ['NK3011']);
});

test('duplicates and collisions are rejected case-insensitively', () => {
  assert.deepEqual(codes('t.jdl', 'entity A\nentity a'), ['NK3001']);
  assert.deepEqual(codes('t.jdl', 'enum E { X }\nenum e { Y }'), ['NK3002']);
  assert.deepEqual(codes('t.jdl', 'enum A { X }\nentity A'), ['NK3003']);
  assert.deepEqual(codes('t.jdl', 'entity A { x String, X Integer }'), ['NK3004']);
  assert.deepEqual(codes('t.jdl', 'enum E { X, X }'), ['NK3010']);
  assert.deepEqual(codes('t.jdl', 'enum E { }'), ['NK3013']);
});

test('entity types cannot be used as field types', () => {
  assert.deepEqual(codes('t.jdl', 'entity A\nentity B { a A }'), ['NK3014']);
  assert.deepEqual(codes('t.gdl', 'entity A { string x }\nentity B { A a }'), ['NK3014']);
});

test('every reported diagnostic uses a catalogued code and formats deterministically', () => {
  const r = compile({ file: 'bad.jdl', source: 'entity A { a Strin, b Integer maxlength(2) }\nfrob A' });
  assert.equal(r.ok, false);
  for (const d of r.diagnostics) assert.ok(d.code in DIAGNOSTIC_CODES, d.code);
  assert.deepEqual(r.diagnostics.map(formatDiagnostic), [
    "bad.jdl:1:14 error NK3005: Unknown type 'Strin'.",
    "bad.jdl:1:31 error NK3006: 'maxlength' applies only to string fields.",
    "bad.jdl:2:1 error NK4002: Unknown option or directive 'frob'. (hint: see docs/language/compatibility-matrix.md for the supported list)",
  ]);
});

test('input limits are enforced before parsing', () => {
  assert.deepEqual(compile({ file: 'big.gdl', source: ' '.repeat(MAX_SOURCE_LENGTH + 1) }).diagnostics.map(d => d.code), ['NK1004']);
  assert.deepEqual(codes('deep.gdl', '@Document entity A { ' + 'a { '.repeat(40) + ' }'.repeat(40) + ' }'), ['NK1004']);
  assert.deepEqual(compile([]).diagnostics.map(d => d.code), ['NK1004']);
});

test('bad inputs are diagnostics, never exceptions', () => {
  assert.deepEqual(compile({ file: 'x.txt', source: '' }).diagnostics.map(d => d.code), ['NK1002']);
  assert.deepEqual(compile({ file: 'x', source: '', dialect: 'yaml' }).diagnostics.map(d => d.code), ['NK1001']);
  assert.deepEqual(compile({ file: 'x.jdl', source: 42 }).diagnostics.map(d => d.code), ['NK1003']);
  assert.deepEqual(compile([{ file: 'a.jdl', source: '' }, { file: 'a.jdl', source: '' }]).diagnostics.map(d => d.code), ['NK1003']);
  const empty = compile({ file: 'e.gdl', source: '// nothing here\n' });
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.ir.entities, []);
});
