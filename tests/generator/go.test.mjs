import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planEntityLayout, planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { go } from '../../packages/core/templates/dist/index.js';
import { generateGo } from '../../packages/generators/go/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const base = new URL('../fixtures/generator/go-store/', import.meta.url);
const runtime = new URL('../../packages/generators/go/runtime/', import.meta.url);
const read = (path, root = base) => readFileSync(new URL(path, root), 'utf8');
const options = { generatorVersion: '0.0.0' };
const BACKEND = 'backend: { language: golang, framework: gin, provider: native }\n';

function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${BACKEND}${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
function goStore() {
  const parsed = parseConfig(read('config/stackfoundry.config.yaml'), 'stackfoundry.config.yaml');
  const gdl = readdirSync(new URL('gdl/', base)).filter(f => f.endsWith('.gdl')).sort();
  const compiled = compile([{ file: 'jdl/store.jdl', source: read('jdl/store.jdl') }, ...gdl.map(f => ({ file: `gdl/${f}`, source: read(`gdl/${f}`) }))]);
  assert.ok(parsed.ok && compiled.ok);
  return { ir: compiled.ir, config: parsed.config };
}
function generated(schema, extra = '') {
  const r = generateGo(ok('m.jdl', schema), config(extra), options);
  assert.ok(r.ok, r.errors?.join('\n'));
  return Object.fromEntries(r.files.map(f => [f.path, f.content]));
}
const errorsOf = (schema, extra = '') => generateGo(ok('m.jdl', schema), config(extra), options).errors ?? [];

test('go-store output matches the golden file list and hashes', () => {
  const goldenFile = new URL('../fixtures/golden/go/go-store.files.json', import.meta.url);
  const { ir, config: cfg } = goStore();
  const r = generateGo(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const actual = Object.fromEntries([...r.files].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
  if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
  const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
  for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
  assert.deepEqual(generateGo(ir, cfg, options).files, r.files, 'a second run is byte-identical');
});

test('the Go service has the contract, the suites and the tables of the NestJS service', () => {
  const { ir, config: cfg } = goStore();
  const files = r => Object.fromEntries(r.files.map(f => [f.path, f.content]));
  const own = files(generateGo(ir, cfg, options));
  const nest = files(generateNest(ir, { ...cfg, backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options));
  const shared = Object.keys(own).filter(p => p.startsWith('packages/contracts/openapi/') || p.startsWith('packages/contracts/src/') || p.startsWith('tests/conformance/'));
  assert.ok(shared.length > 20);
  const start = 'tests/conformance/model.generated.json';
  for (const path of shared.filter(p => p !== start)) assert.equal(own[path], nest[path], path);
  const withoutStart = text => { const model = JSON.parse(text); delete model.service.start; return model; };
  assert.deepEqual(withoutStart(own[start]), withoutStart(nest[start]), 'the suites expect the same of both services');
  const tables = text => [...text.matchAll(/CREATE TABLE "(\w+)"/g)].map(x => x[1]);
  assert.deepEqual(tables(own['apps/api/internal/database/migrations/0001-initial-schema.generated.sql']), tables(nest['apps/api/src/database/migrations/0001-initial-schema.generated.ts']));
  assert.deepEqual(Object.keys(own).filter(p => p.startsWith('apps/api/') && p.endsWith('.ts')), [], 'no TypeScript in the service');
});

test('the project holds exactly the files that the layout plans', () => {
  const { ir, config: cfg } = goStore();
  const { files } = generateGo(ir, cfg, options);
  const selection = { mode: 'api', backend: { language: 'golang', framework: 'gin', provider: 'native' } };
  const planned = planProjectLayout(selection);
  const unplanned = files.map(f => f.path).filter(p => p.startsWith('apps/api/') && !p.startsWith('apps/api/internal/modules/') && !p.startsWith('apps/api/internal/enums/')
    && !planned.some(x => x.path === p || (x.path.endsWith('/') && p.startsWith(x.path))));
  assert.deepEqual(unplanned, []);
  const entity = planEntityLayout('core', 'product-order', selection, { goPackage: 'productorder' }).map(x => x.path).filter(p => p.startsWith('apps/api/'));
  assert.ok(entity.length > 0 && entity.every(p => files.some(f => f.path === p)), entity.join(', '));
  for (const f of files) assert.ok(!f.path.split('/').includes('..') && !f.path.startsWith('/'), f.path);
});

test('the runtime arrives complete, with its tests, under the module path of the project', () => {
  const files = generated('entity A { name String }');
  const sources = readdirSync(new URL('internal/platform/', runtime), { recursive: true }).filter(p => p.endsWith('.go'));
  assert.ok(sources.some(p => p.endsWith('_test.go')));
  for (const path of sources) assert.ok(files[`apps/api/internal/platform/${path}`], path);
  assert.match(files['apps/api/go.mod'], /^module shop\/api$/m);
  assert.deepEqual(Object.entries(files).filter(([p, text]) => p.startsWith('apps/api/') && text.includes('stackfoundry/api')).map(([p]) => p), []);
});

test('what the Go backend does not offer yet is refused by name, never left out silently', () => {
  for (const [extra, name] of [
    ['tenancy: { mode: shared }\n', 'tenancy.mode'],
    ['integrations: { cache: redis }\n', 'integrations.cache'],
    ['integrations: { messaging: nats }\n', 'integrations.messaging'],
    ['jobs: true\n', 'jobs'],
    ['security: { secrets: { provider: kubernetes } }\ndeployment: { kubernetes: true }\n', 'deployment.kubernetes'],
  ]) {
    const errors = errorsOf('entity A { name String }', extra).join('\n');
    assert.ok(errors.includes(name) && errors.includes('not available for the Go backend yet'), `${extra}: ${errors}`);
  }
});

test('names that Go cannot hold are refused; keywords and clashing names are not a problem', () => {
  assert.match(errorsOf('entity Type { a String }\nentity TypeEntity { a String }\n').join('\n'), /same Go package/);
  assert.match(errorsOf('entity Descriptor { a String }').join('\n'), /taken in the generated Go code/);
  const files = generated('entity Type { func String required, range Integer, error TextBlob, nil Boolean }\nrelationship ManyToOne { Type{parent(func)} to Type }');
  assert.ok(Object.keys(files).some(p => /\/internal\/modules\/core\/\w+\/type\.generated\.go$/.test(p)));
});

test('patterns keep their JavaScript meaning in RE2, or are refused', () => {
  for (const source of ['^[A-Z0-9-]+$', '^[^@\\s]+@[^@\\s]+$', '^\\d{3}$', 'a|b']) assert.equal(go.goPattern(source).error, undefined, source);
  for (const source of ['^(?=.*\\d).+$', '^(?!x)', '(a)\\1', '(?<=a)b']) assert.ok(go.goPattern(source).error, source);
  assert.match(errorsOf('entity A { code String pattern(/^(?=.*\\d).+$/) }').join('\n'), /A\.code/);
});

test('text of the schema cannot leave its comment or string', () => {
  const files = generated('/** Ends here */\n/** one\n * func init() { panic("x") } */\nentity A {\n  /** two\n   * lines `x` */\n  name String pattern(/^"`[a-z]+$/)\n}');
  const path = Object.keys(files).find(p => p.endsWith('/a/a.generated.go'));
  for (const line of files[path].split('\n').filter(l => l.includes('panic(') || l.includes('lines `x`'))) assert.match(line, /^\s*\/\//);
  assert.ok(files[path].includes('"^\\"`[a-z]+'), 'the pattern is one quoted string');
});

test('security settings of the project reach the service', () => {
  const app = extra => generated('entity A { name String }', extra)['apps/api/internal/app/app.generated.go'];
  assert.match(app(''), /Offered:\s+true/);
  assert.match(app('auth: { mode: keycloak }\n'), /AuthKeycloak/);
  assert.match(app('auth: { mode: oidc }\n'), /AuthOIDC/);
  assert.doesNotMatch(app('security: { level: standard, acceptReducedSecurity: true, rateLimiting: false }\n'), /Offered:\s+true/);
  const docker = generated('entity A { name String }')['apps/api/Dockerfile.generated'];
  assert.match(docker, /^USER 65532:65532$/m);
  assert.match(docker, /distroless\/static-debian12:nonroot/);
});

test('the examples in your own files call functions that exist', () => {
  const files = generated('entity A { name String }');
  const known = new Set([...files['apps/api/internal/platform/problem/problem.go'].matchAll(/^func ([A-Z]\w*)\(/gm)].map(x => x[1]));
  const used = Object.entries(files).filter(([p]) => p.startsWith('apps/api/') && p.endsWith('.go') && !p.includes('/platform/'))
    .flatMap(([p, text]) => [...text.matchAll(/\bproblem\.([A-Z]\w*)\(/g)].map(x => [p, x[1]]));
  assert.ok(used.length > 0);
  for (const [path, name] of used) assert.ok(known.has(name), `${path}: problem.${name} does not exist`);
});
