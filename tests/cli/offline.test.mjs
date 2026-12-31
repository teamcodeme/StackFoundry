// Offline clients (P5, ADR 0077): the option, what it adds, what it refuses, and where a device keeps its records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';
import ts from 'typescript';
import { run } from '../../packages/core/cli/dist/index.js';

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const ALL = 'offline:\n  entities: all\n';
const SOME = 'offline:\n  entities: [Article, Customer, Product, ProductCategory, ProductOrder, Tag]\n';

async function generated(name, check, edit = text => text, exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-offline-'));
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    const config = join(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
    const result = run(['generate'], '0.0.0', { cwd: dir });
    assert.equal(result.exitCode, exitCode, result.stderr);
    await check(dir, result);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('offline: off by default, and then nothing of it is generated', () => generated('demo-store', dir => {
  for (const path of ['apps/api/src/sync', 'packages/contracts/src/sdk/offline.generated.ts', 'disaster-recovery/runbooks/offline-clients.md']) assert.equal(existsSync(join(dir, path)), false, path);
  for (const path of ['.env.example', 'apps/api/src/bootstrap/bootstrap.generated.ts', 'packages/contracts/openapi/openapi.generated.yaml', 'packages/contracts/src/sdk/index.generated.ts', 'disaster-recovery/backup/backup.generated.sh']) {
    assert.doesNotMatch(read(dir, path), /SYNC_RETENTION|\/api\/sync|sync_change|[Ii]dempotency-[Kk]ey|offline\.generated/, path);
  }
}, text => text.replace(SOME, '')));

test('offline: the contract has the route, the headers and their answers', () => generated('demo-store', dir => {
  const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
  for (const part of ['/api/sync', 'Idempotency-Key', 'If-Match', 'SyncPage']) assert.ok(contract.includes(part), part);
  // Optional headers are in the collection, but a request does not send them until somebody ticks them.
  const collection = JSON.parse(read(dir, 'packages/contracts/postman/collection.generated.json'));
  const requests = items => items.flatMap(item => (item.item ? requests(item.item) : [item.request]));
  const headers = requests(collection.item).flatMap(request => request.header ?? []).filter(header => ['Idempotency-Key', 'If-Match'].includes(header.key));
  assert.ok(headers.length > 10);
  assert.ok(headers.every(header => header.disabled === true));
}));

test('offline: a backup leaves out what only describes the database it comes from', () => generated('tenant-store', dir => {
  assert.match(read(dir, 'disaster-recovery/backup/backup.generated.sh'), /--exclude-table-data=public\.sync_change --exclude-table-data=public\.sync_state/);
}));

test('offline: only the named entities, and only those the API can read', async () => {
  await generated('demo-store', dir => {
    const sdk = read(dir, 'packages/contracts/src/sdk/offline.generated.ts');
    assert.match(sdk, /readonly 'customers': /);
    assert.doesNotMatch(sdk, /readonly 'countries': /);
    assert.doesNotMatch(read(dir, 'apps/api/src/modules/core/entities/country/services/country.service.generated.ts'), /writeKey|alreadyWritten/);
  });
  await generated('demo-store', (dir, result) => {
    assert.match(result.stderr, /offline\.entities: there is no entity Nothing that the API can read/);
  }, text => text.replace(SOME, 'offline:\n  entities: [Customer, Nothing]\n'), 1);
});

test('offline: refused where one list of changes cannot cover the tables', async () => {
  for (const [name, reason] of [['schema-store', /tenancy schema/], ['db-store', /tenancy database/], ['hybrid-store', /tenancy hybrid/], ['micro-store', /gateway topology/]]) {
    await generated(name, (dir, result) => { assert.match(result.stderr, reason, name); }, text => `${text}\n${ALL}`, 1);
  }
});

test('offline: both stores of the SDK keep the same promises', () => generated('demo-store', async dir => {
  const { outputText } = ts.transpileModule(read(dir, 'packages/contracts/src/sdk/offline-store.generated.ts'), { compilerOptions: { target: 'ES2023', module: 'ESNext' } });
  const path = join(dir, 'offline-store.mjs');
  writeFileSync(path, outputText);
  const { MemoryStore, IndexedDbStore } = await import(pathToFileURL(path).href);
  for (const store of [new MemoryStore(), new IndexedDbStore('person-1')]) {
    const name = store.constructor.name;
    assert.equal(await store.get('a/1'), undefined, name);
    await store.write([{ key: 'a/2', value: { n: 2 } }, { key: 'a/1', value: { n: 1 } }, { key: 'b/1', value: { n: 3 } }, { key: 'a', value: { n: 0 } }]);
    assert.deepEqual(await store.list('a/'), [{ n: 1 }, { n: 2 }], name);
    assert.equal((await store.list('')).length, 4, name);
    const kept = await store.get('a/1');
    kept.n = 9;
    assert.deepEqual(await store.get('a/1'), { n: 1 }, `${name}: a caller cannot change what is kept`);
    // All or nothing: a function cannot be stored.
    await assert.rejects(store.write([{ key: 'a/1', value: undefined }, { key: 'a/3', value: { bad: () => 1 } }]), name);
    assert.deepEqual([await store.get('a/1'), await store.get('a/3')], [{ n: 1 }, undefined], name);
    await store.write([{ key: 'a/1', value: undefined }]);
    assert.deepEqual(await store.list('a/'), [{ n: 2 }], name);
  }
  const [again, other] = [new IndexedDbStore('person-1'), new IndexedDbStore('person-2')];
  assert.equal((await again.list('')).length, 3, 'still there for the next page');
  assert.deepEqual(await other.list(''), []);
  await again.destroy();
  assert.deepEqual(await again.list(''), []);
}));
