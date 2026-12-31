// Broadcasts (P5, ADR 0073): which entities get them, who may send them, and what stays as it was without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const change = (dir, path, edit) => writeFileSync(join(dir, path), edit(read(dir, path)));

/** Generates a copy of a fixture and hands it to `check`. */
function generated(name, check, edit = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-broadcast-'));
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    edit(dir);
    check(dir, run(['generate'], '0.0.0', { cwd: dir }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('broadcast: platform role only, matched by a unique field, in the contract', () => {
  generated('tenant-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(read(dir, 'apps/api/src/broadcast/broadcast-targets.generated.ts'), /'products': \{ .*matches: \['sku'\], refused: \['productCategoryId'\] \}/);
    const policies = read(dir, 'apps/api/src/security/policies/policies.generated.ts');
    assert.match(policies, /'platform:broadcast': \{ public: false, roles: \['ROLE_PLATFORM_ADMIN'\] \}/);
    assert.match(policies, /PLATFORM_PERMISSIONS[^\n]*'platform:broadcast'/);
    const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
    for (const path of ['/api/products/broadcast', '/api/platform/broadcasts', '/api/platform/broadcasts/{id}/retry']) assert.ok(contract.includes(`"${path}":`), path);
    assert.doesNotMatch(contract, /"\/api\/customers\/broadcast"/);
  });
});

test('broadcast: hybrid tenancy has it without reads across tenants', () => {
  generated('hybrid-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(read(dir, 'apps/api/src/broadcast/broadcast.service.generated.ts'), /row\.placement === 'dedicated' && row\.schema_version === TENANT_SCHEMA_VERSION/);
    assert.doesNotMatch(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /platform:federated/);
    assert.doesNotMatch(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'), /\/federated"/);
    // The policy for reads across tenants has no user here, and dedicated databases never had it.
    const migrations = join(dir, 'apps/api/src/database/migrations');
    for (const name of readdirSync(migrations)) assert.doesNotMatch(readFileSync(join(migrations, name), 'utf8'), /federated_read/, name);
  });
});

test('broadcast: an entity without a unique field keeps its reads and gets no broadcast', () => {
  generated('tenant-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(existsSync(join(dir, 'apps/api/src/broadcast')), false);
    assert.match(read(dir, 'apps/api/src/modules/core/entities/product/controllers/product.controller.generated.ts'), /@Get\('federated'\)/);
  }, dir => change(dir, 'jdl/store.jdl', s => s.replace('sku String pattern(/^[A-Z0-9-]+$/) unique', 'sku String pattern(/^[A-Z0-9-]+$/)')));
});
