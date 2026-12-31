// The API contract is complete (ADR 0074): it names every route of the generated app and no other, and the Postman collection
// has the same requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { run } from '../../packages/core/cli/dist/index.js';

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');

/** `METHOD /path/{param}` of every handler in the generated controllers. */
function routesOf(dir) {
  const src = join(dir, 'apps/api/src');
  const routes = [];
  for (const path of readdirSync(src, { recursive: true }).filter(p => /controller\.generated\.ts$/.test(p))) {
    for (const part of read(src, path).split('@Controller(').slice(1)) {
      const base = /^(?:'([^']*)')?/.exec(part)[1] ?? '';
      for (const [, method, route] of part.matchAll(/^ {2}@(Get|Post|Put|Patch|Delete|Sse)\((?:'([^']*)')?/gm)) {
        routes.push(`${method === 'Sse' ? 'GET' : method.toUpperCase()} /${['api', base, route].filter(Boolean).join('/').replace(/:(\w+)/g, '{$1}')}`);
      }
    }
  }
  return routes.sort();
}

const operationsOf = contract => Object.entries(contract.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ key: `${method.toUpperCase()} ${path}`, operation })));

for (const fixture of ['demo-store', 'tenant-store', 'hybrid-store', 'doc-store', 'fullstack-store']) {
  test(`contract: ${fixture} names every route, and the collection has the same requests`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-contract-'));
    try {
      cpSync(new URL(`../fixtures/generator/${fixture}/`, import.meta.url), dir, { recursive: true });
      const r = run(['generate'], '0.0.0', { cwd: dir });
      assert.equal(r.exitCode, 0, r.stderr);
      const contract = parse(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'));
      const operations = operationsOf(contract);
      assert.deepEqual(operations.map(o => o.key).sort(), routesOf(dir));

      const ids = operations.map(o => o.operation.operationId);
      assert.equal(new Set(ids).size, ids.length, 'operation ids are unique');
      const used = JSON.stringify(contract).match(/#\/components\/schemas\/\w+/g).map(ref => ref.split('/').pop());
      assert.deepEqual([...new Set(used)].filter(name => !contract.components.schemas[name]), [], 'every reference has a schema');

      const collection = JSON.parse(read(dir, 'packages/contracts/postman/collection.generated.json'));
      const requests = collection.item.flatMap(folder => folder.item).filter(i => typeof i.request.url === 'object')
        .map(i => `${i.request.method} /${i.request.url.path.join('/').replace(/:(\w+)/g, '{$1}')}`);
      const streams = operations.filter(o => Object.values(o.operation.responses).some(response => response.content?.['text/event-stream'])).map(o => o.key);
      assert.deepEqual(requests.sort(), operations.map(o => o.key).filter(key => !streams.includes(key)).sort());
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('contract: tenants, copies and secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-contract-'));
  try {
    cpSync(new URL('../fixtures/generator/tenant-store/', import.meta.url), dir, { recursive: true });
    assert.equal(run(['generate'], '0.0.0', { cwd: dir }).exitCode, 0);
    const { paths, components } = parse(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'));
    const tenant = (path, method) => paths[path][method].parameters?.find(p => p.name === 'X-Tenant-ID');
    assert.equal(tenant('/api/products', 'get').required, true);
    assert.equal(tenant('/api/tags', 'get').required, false, 'reference data belongs to no tenant');
    for (const path of ['/api/platform/tenants', '/api/products/federated']) assert.equal(tenant(path, 'get'), undefined, path);
    assert.equal(tenant('/api/products/broadcast', 'post'), undefined);
    // A copy starts at version 1, so the API refuses a version in the request.
    assert.equal(components.schemas.CloneAnnouncement.properties.revision, undefined);
    assert.ok(components.schemas.UpdateAnnouncement.properties.revision);

    const environment = JSON.parse(read(dir, 'packages/contracts/postman/environment.generated.json'));
    const value = key => environment.values.find(v => v.key === key);
    for (const key of ['accessToken', 'clientSecret', 'jobsToken']) assert.deepEqual([value(key).value, value(key).type], ['', 'secret'], key);
    assert.match(value('tokenUrl').value, /\/realms\/tenant-store\/protocol\/openid-connect\/token$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
