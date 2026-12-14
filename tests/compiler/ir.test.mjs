import { test } from 'node:test';
import assert from 'node:assert/strict';
import { irJsonSchema, validateIR } from '../../packages/core/compiler/dist/index.js';
import { fixture, ok } from '../helpers/compiler.mjs';

const ir = ok('store.jdl', fixture('dialects/jdl/store.jdl'));

test('compiled IR round-trips through JSON and validates', () => {
  const r = validateIR(JSON.parse(JSON.stringify(ir)));
  assert.equal(r.ok, true);
});

test('validateIR rejects tampered or unknown data', () => {
  const clone = () => JSON.parse(JSON.stringify(ir));
  const bad1 = clone(); bad1.irVersion = 2;
  const bad2 = clone(); bad2.entities[0].fields[0].type = { kind: 'scalar', scalar: 'money' };
  const bad3 = clone(); bad3.entities[0].surprise = true;
  const bad4 = clone(); bad4.entities[0].name = 'not valid';
  for (const bad of [bad1, bad2, bad3, bad4]) {
    const r = validateIR(bad);
    assert.equal(r.ok, false);
    assert.ok(r.issues.length > 0);
  }
  assert.equal(validateIR(null).ok, false);
});

test('IR JSON Schema is exported', () => {
  const schema = irJsonSchema();
  assert.equal(typeof schema, 'object');
  assert.match(String(schema.$schema), /json-schema/);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['applications', 'deployments', 'entities', 'enums', 'irVersion', 'relationships', 'sources']);
});
