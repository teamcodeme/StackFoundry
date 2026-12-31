// @Federated reads (P5, ADR 0053): cross-tenant lists for the platform role, opened by a SELECT-only policy that
// works only inside a read-only federated transaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
const editFile = (dir, path, fn) => writeFileSync(at(dir, path), fn(read(dir, path)));
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-federated-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const MIGRATIONS = 'apps/api/src/database/migrations';
const PRODUCT = 'apps/api/src/modules/core/entities/product';

test('federated: platform-only route, read-only transaction, and a policy that comes and goes with the annotation', () => {
  const dir = project('tenant-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const initial = read(dir, `${MIGRATIONS}/0001-initial-schema.generated.ts`);
    assert.match(initial, /CREATE POLICY "federated_read_store_product" ON "store_product" FOR SELECT USING \(current_setting\('app\.federated', true\) = 'on' AND "tenant_id" = ANY/);
    assert.match(initial, /CREATE POLICY "federated_read_product_category" ON "product_category" FOR SELECT/, 'tables the response joins');
    assert.doesNotMatch(initial, /federated_read_customer/, 'other tenant tables stay closed');
    const controller = read(dir, `${PRODUCT}/controllers/product.controller.generated.ts`);
    assert.match(controller, /@Get\('federated'\)\n {2}@TenantScope\('none'\)\n {2}@RequirePermission\('platform:federated'\)/);
    assert.match(read(dir, `${PRODUCT}/services/product.service.generated.ts`), /this\.audit\.security\('federated\.read', 'success'/);
    const uow = read(dir, 'apps/api/src/database/unit-of-work.generated.ts');
    assert.match(uow, /SET TRANSACTION READ ONLY/);
    assert.match(uow, /status = 'active'/);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'platform:federated': \{ public: false, roles: \['ROLE_PLATFORM_ADMIN'\] \}/);
    // Removing the annotation drops the policy in the next migration. The broadcasts go with it, which needs approval (ADR 0073).
    editFile(dir, 'jdl/store.jdl', s => s.replace('@Federated\n', ''));
    assert.match(cli(dir, 'generate').stderr, /--approve drop-table:broadcast_delivery --approve drop-table:broadcast/);
    assert.equal(cli(dir, 'generate', '--approve', 'drop-table:broadcast_delivery', '--approve', 'drop-table:broadcast').exitCode, 0);
    const next = readdirSync(at(dir, MIGRATIONS)).filter(f => f.startsWith('0002-')).map(f => read(dir, `${MIGRATIONS}/${f}`)).join('\n');
    assert.match(next, /DROP POLICY IF EXISTS "federated_read_store_product" ON "store_product"/);
    assert.doesNotMatch(read(dir, `${PRODUCT}/controllers/product.controller.generated.ts`), /federated/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('federated: refused where it does nothing and with owner rows', () => {
  const cases = [
    ['tenant-store', d => editFile(d, 'config/stackfoundry.config.yaml', s => s.replace('  federation: true\n', '')), /@Federated entities need `tenancy\.federation: true`/],
    ['tenant-store', d => editFile(d, 'jdl/store.jdl', s => s.replace('entity Customer {', '@Federated\nentity Customer {')), /Customer: @Federated cannot be combined with rows: owner/],
    ['tenant-store', d => editFile(d, 'jdl/store.jdl', s => s.replace('@tenancy(global)\nentity Tag', '@Federated @tenancy(global)\nentity Tag')), /Tag: @Federated has no effect on shared reference data/],
    ['schema-store', d => { editFile(d, 'config/stackfoundry.config.yaml', s => s.replace('mode: schema', 'mode: schema\n  federation: true')); editFile(d, 'jdl/store.jdl', s => s.replace('entity Product (', '@Federated\nentity Product (')); }, /Product: @Federated has no effect with tenancy schema: .*AWS Lambda does no work between requests/],
  ];
  for (const [name, edit, message] of cases) {
    const dir = project(name, edit);
    try {
      const out = cli(dir, 'generate');
      assert.notEqual(out.exitCode, 0, String(message));
      assert.match(out.stderr + out.stdout, message);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
