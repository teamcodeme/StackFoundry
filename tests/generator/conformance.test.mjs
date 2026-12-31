// The conformance suites (ADR 0063) as generated: complete, free of dependencies, and strict about the contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startService } from '../../packages/core/templates/conformance/lib/service.mjs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';

const FOLDER = 'tests/conformance/';

function suitesOf(name) {
  const base = new URL(`../fixtures/generator/${name}/`, import.meta.url);
  const sources = ['jdl', 'gdl'].flatMap(kind => {
    try { return readdirSync(new URL(kind, base)).sort().map(f => ({ file: `${kind}/${f}`, source: readFileSync(new URL(`${kind}/${f}`, base), 'utf8') })); } catch { return []; }
  });
  const parsed = parseConfig(readFileSync(new URL('config/stackfoundry.config.yaml', base), 'utf8'), 'stackfoundry.config.yaml');
  const compiled = compile(sources);
  assert.ok(parsed.ok && compiled.ok);
  const result = generateNest(compiled.ir, parsed.config, { generatorVersion: '0.0.0' });
  assert.ok(result.ok, result.errors?.join('\n'));
  return Object.fromEntries(result.files.filter(f => f.path.startsWith(FOLDER)).map(f => [f.path, f.content]));
}

const demo = suitesOf('demo-store');
const modelOf = files => JSON.parse(files[`${FOLDER}model.generated.json`]);

/** The generated suites on disk, for the time of a test. */
async function onDisk(files, use) {
  const root = mkdtempSync(join(tmpdir(), 'conformance-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return await use(name => import(pathToFileURL(join(root, FOLDER, name)).href));
  } finally {
    rmSync(root, { recursive: true });
  }
}

test('the suites import only Node and each other', () => {
  const programs = Object.entries(demo).filter(([path]) => path.endsWith('.mjs'));
  assert.ok(programs.length > 15);
  for (const [path, content] of programs) for (const [, target] of content.matchAll(/^import .* from '([^']+)';$/gm)) {
    assert.ok(target.startsWith('node:') || posix.join(posix.dirname(path), target) in demo, `${path} imports ${target}`);
  }
});

test('the model says how to start the service, and who gives a tenant its database', () => {
  assert.equal(modelOf(demo).service.provision, undefined);
  assert.ok(modelOf(demo).service.start.length > 0);
  assert.ok(modelOf(suitesOf('db-store')).service.provision.length > 0);
});

test('an answer that the contract does not describe fails', () => onDisk(demo, async load => {
  const { checkAnswer, operationOf, problemsOf } = await load('lib/contract.generated.mjs');
  const answer = (status, body, type = 'application/json') => ({ status, body, headers: { 'content-type': type } });
  const page = { items: [], page: 0, size: 20, total: 0 };
  checkAnswer('GET', '/api/tags', answer(200, page));
  assert.throws(() => checkAnswer('GET', '/api/tags', answer(200, { ...page, secret: 1 })), /secret is not in the contract/);
  assert.throws(() => checkAnswer('GET', '/api/tags', answer(200, { items: [] })), /total is missing/);
  assert.throws(() => checkAnswer('GET', '/api/tags', answer(200, page, 'text/html')), /as "text\/html"/);
  assert.throws(() => checkAnswer('GET', '/api/tags', answer(500, {})), /the contract names only/);
  assert.throws(() => checkAnswer('GET', '/api/unknown', answer(200, {})), /does not have this route/);
  assert.notEqual(operationOf('GET', '/api/tags/export'), operationOf('GET', '/api/tags/1'), 'a named route is not an id');
  assert.deepEqual(problemsOf({ type: 'string', format: 'date' }, '27.12.2026'), ['body is no date: 27.12.2026']);
  assert.deepEqual(problemsOf({ type: 'integer', nullable: true }, null), []);
}));

test('MessagePack values survive the way there and back', () => onDisk(demo, async load => {
  const { decode, encode } = await load('lib/messagepack.generated.mjs');
  const value = { text: 'ä'.repeat(300), list: Array.from({ length: 20 }, (_, i) => i), numbers: [0, -1, -33, 127, 128, 65_536, 1.5, -40_000], none: null, yes: true, no: false };
  assert.deepEqual(decode(encode(value)), value);
}));

test('the suites never test a service that somebody else started', async t => {
  const other = createServer((_, answer) => answer.end('{}')).listen(0, '127.0.0.1');
  t.after(() => other.close());
  await once(other, 'listening');
  const start = startService([process.execPath, '-e', 'setTimeout(() => {}, 5000)'], `http://127.0.0.1:${other.address().port}`, {});
  await assert.rejects(start.then(stop => stop()), /already answers/);
});
