// MessagePack next to JSON (P5, ADR 0075): the option, the contract, and the SDK that speaks it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { run } from '../../packages/core/cli/dist/index.js';

const SDK = 'packages/contracts/src/sdk';
const read = (dir, path) => readFileSync(join(dir, path), 'utf8');

async function generated(name, check, edit = text => text) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-messagepack-'));
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    const config = join(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
    const result = run(['generate'], '0.0.0', { cwd: dir });
    assert.equal(result.exitCode, 0, result.stderr);
    await check(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('messagepack: off by default, and then nothing of it is generated', () => generated('demo-store', dir => {
  assert.equal(existsSync(join(dir, 'apps/api/src/common/messagepack')), false);
  assert.equal(existsSync(join(dir, SDK, 'messagepack.generated.ts')), false);
  for (const path of ['apps/api/src/bootstrap/bootstrap.generated.ts', `${SDK}/client.generated.ts`, 'packages/contracts/openapi/openapi.generated.yaml']) {
    assert.doesNotMatch(read(dir, path), /message-?pack|msgpack/i, path);
  }
}, text => text.replace('  messagepack: true\n', '')));

test('messagepack: the contract names it next to JSON, for bodies and answers but not for problems', () => generated('demo-store', dir => {
  const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
  const count = type => contract.split(type).length - 1;
  assert.ok(count('application/msgpack') > 20);
  assert.equal(count('application/msgpack'), count('application/json'));
}));

test('messagepack: uploads keep their bytes', () => generated('tenant-store', dir => {
  assert.match(read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts'), /useMessagePack\(fastify, isFile\);/);
}));

test('messagepack: the SDK speaks it when asked, and reads JSON and problems all the same', () => generated('demo-store', async dir => {
  const out = join(dir, 'sdk-js');
  mkdirSync(out);
  writeFileSync(join(out, 'package.json'), '{"type":"module"}');
  for (const name of ['client', 'messagepack']) {
    const { outputText } = ts.transpileModule(read(dir, `${SDK}/${name}.generated.ts`), { compilerOptions: { target: 'ES2023', module: 'ESNext' } });
    writeFileSync(join(out, `${name}.generated.js`), outputText);
  }
  const { ApiClient, ApiError } = await import(pathToFileURL(join(out, 'client.generated.js')).href);
  const { encodeMessagePack, decodeMessagePack } = await import(pathToFileURL(join(out, 'messagepack.generated.js')).href);
  const calls = [];
  let answer;
  const client = options => new ApiClient({ ...options, fetch: async (url, init) => { calls.push(init); return answer; } });
  const packed = client({ messagePack: true });

  answer = new Response(encodeMessagePack({ id: '1', tags: ['a'] }), { headers: { 'content-type': 'application/msgpack' } });
  assert.deepEqual(await packed.request('POST', '/api/tags', { body: { label: 'é', at: new Date(0) } }), { id: '1', tags: ['a'] });
  const [sent] = calls;
  assert.equal(sent.headers['content-type'], 'application/msgpack');
  assert.match(sent.headers.accept, /^application\/msgpack, application\/problem\+json$/);
  assert.deepEqual(decodeMessagePack(sent.body), { label: 'é', at: '1970-01-01T00:00:00.000Z' });

  answer = Response.json({ id: '2' });
  assert.deepEqual(await packed.request('GET', '/api/tags/2'), { id: '2' });
  answer = Response.json({ type: 'about:blank', title: 'Not Found', status: 404 }, { status: 404, headers: { 'content-type': 'application/problem+json' } });
  await assert.rejects(packed.request('GET', '/api/tags/3'), error => error instanceof ApiError && error.problem.title === 'Not Found');

  answer = Response.json({ id: '4' });
  await client({}).request('POST', '/api/tags', { body: { label: 'x' } });
  assert.equal(calls.at(-1).body, '{"label":"x"}');
  assert.equal(calls.at(-1).headers['content-type'], 'application/json');
}));
