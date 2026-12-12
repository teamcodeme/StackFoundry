import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../packages/compiler/dist/index.js';

const errs = (text, file = 'stackestra.config.yaml') => parseConfig(text, file).diagnostics.map(d => `${d.code}@${d.span?.start.line ?? 0}:${d.span?.start.column ?? 0}`);

test('minimal config gets documented defaults', () => {
  const r = parseConfig('configVersion: 1\nproject:\n  name: my-shop\n', 'c.yaml');
  assert.equal(r.ok, true);
  assert.deepEqual(r.config, {
    configVersion: 1, project: { name: 'my-shop' }, schema: ['domain'], mode: 'api',
    backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' }, auth: { mode: 'jwt' },
    tenancy: { mode: 'single', federation: false }, persistence: { relational: 'postgresql' }, integrations: {},
    api: { rest: true, graphql: false, grpc: false }, deployment: { docker: true, kubernetes: false },
  });
});

test('JSON configs use the same schema', () => {
  const r = parseConfig('{"configVersion":1,"project":{"name":"a"},"mode":"fullstack","frontend":{"framework":"angular","provider":"crudforge"}}', 'stackestra.config.json');
  assert.equal(r.ok, true);
  assert.deepEqual(r.config.frontend, { framework: 'angular', provider: 'crudforge' });
});

test('unknown keys are errors pointing at the key', () => {
  assert.deepEqual(errs('configVersion: 1\nproject:\n  name: a\n  nmae: b\n'), ['NK5002@4:9']);
  assert.match(parseConfig('configVersion: 1\nproject: { name: a }\ntenancy: { mod: shared }\n', 'c.yaml').diagnostics[0].message, /Unknown config key 'mod' in tenancy/);
});

test('invalid values and combinations are rejected', () => {
  const base = 'configVersion: 1\nproject: { name: a }\n';
  assert.deepEqual(errs('configVersion: 2\nproject: { name: a }\n'), ['NK5002@1:16']);
  assert.deepEqual(errs(base + 'backend: { language: nodejs, framework: laravel, provider: native }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'mode: fullstack\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'frontend: { framework: react }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'mode: fullstack\nfrontend: { framework: react, provider: crudforge }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'tenancy: { federation: true }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'backend: { language: nodejs, framework: nestjs, provider: native, version: "1.0" }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'auth: { mode: basic }\n').map(e => e.split('@')[0]), ['NK5002']);
});

test('syntax errors, duplicate keys and YAML aliases are refused', () => {
  assert.deepEqual(errs('configVersion: 1\nproject: [\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.deepEqual(errs('configVersion: 1\nconfigVersion: 1\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.deepEqual(errs('configVersion: 1\nproject: &p { name: a }\nx: *p\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.equal(parseConfig('x'.repeat(300000), 'c.yaml').diagnostics[0].code, 'NK1004');
});
