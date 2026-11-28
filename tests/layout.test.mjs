import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAYOUT_VERSION, planEntityLayout } from '../packages/generator-core/dist/index.js';

test('API-only keeps backend and contracts with no frontend files', () => {
  const plan = planEntityLayout('finance', 'invoice', 'api');
  assert.equal(LAYOUT_VERSION, 'feature-based-v1');
  assert(plan.some(x => x.path === 'apps/api/src/modules/finance/entities/invoice/models/invoice.entity.generated.ts'));
  assert(plan.some(x => x.path === 'packages/contracts/src/finance/invoice.contract.generated.ts'));
  assert(plan.every(x => !x.path.startsWith('apps/web/')));
});
test('fullstack preserves API layout and groups UI responsibilities', () => {
  const api = planEntityLayout('finance', 'invoice', 'api');
  const full = planEntityLayout('finance', 'invoice', 'fullstack');
  assert.deepEqual(full.slice(0, api.length), api);
  for (const group of ['presentation/list','presentation/detail','presentation/card','forms/form','forms/form-page','interaction/actions','interaction/filter']) {
    assert(full.some(x => x.path.includes('/components/' + group + '/')));
  }
  assert.equal(new Set(full.map(x => x.path)).size, full.length);
  assert.deepEqual(full, planEntityLayout('finance', 'invoice', 'fullstack'));
});
test('custom extension ownership is separate from generated files', () => {
  const plan = planEntityLayout('finance', 'invoice', 'fullstack');
  assert(plan.some(x => x.ownership === 'custom' && x.path.endsWith('/services/invoice.service.ts')));
  assert(plan.some(x => x.ownership === 'custom' && x.path.includes('/custom/')));
  assert(plan.filter(x => x.ownership === 'generated').every(x => x.path.includes('.generated.')));
  assert(plan.filter(x => x.ownership === 'custom').every(x => !x.path.includes('.generated.')));
});
test('rejects unsafe, nonportable and invalid input segments', () => {
  for (const invalid of ['../x','foo/bar','foo\\bar','..','Invoice','con','lpt1','a--b','a'.repeat(65),'a\n']) {
    assert.throws(() => planEntityLayout(invalid, 'invoice', 'api'));
    assert.throws(() => planEntityLayout('finance', invalid, 'api'));
  }
  assert.throws(() => planEntityLayout('finance', 'invoice', 'unknown'));
});
