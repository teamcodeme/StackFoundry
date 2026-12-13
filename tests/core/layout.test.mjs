import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRONTEND_TARGETS, LAYOUT_VERSION, planEntityLayout, planFrontendDelegation } from '../../packages/core/generator-core/dist/index.js';

const apiMode = { mode: 'api' };
const full = frontend => ({ mode: 'fullstack', frontend });
const plan = selection => planEntityLayout('finance', 'invoice', selection);
const groups = ['presentation/list','presentation/detail','presentation/card','forms/form','forms/form-page','interaction/actions','interaction/filter'];

test('API-only keeps backend and contracts with no frontend files', () => {
  const paths = plan(apiMode);
  assert.equal(LAYOUT_VERSION, 'feature-based-v1');
  assert(paths.some(x => x.path === 'apps/api/src/modules/finance/entities/invoice/models/invoice.entity.generated.ts'));
  assert(paths.some(x => x.path === 'packages/contracts/src/finance/invoice.contract.generated.ts'));
  assert(paths.every(x => !x.path.startsWith('apps/web/')));
});
for (const frontend of FRONTEND_TARGETS) {
  test(frontend + ': preserves backend, UI groups, deterministic unique paths and ownership', () => {
    const api = plan(apiMode);
    const paths = plan(full(frontend));
    assert.deepEqual(paths.slice(0, api.length), api);
    for (const group of groups) assert(paths.some(x => x.path.includes('/components/' + group + '/')));
    assert.equal(new Set(paths.map(x => x.path)).size, paths.length);
    assert.deepEqual(paths, plan(full(frontend)));
    assert(paths.some(x => x.ownership === 'custom' && x.path.endsWith('/services/invoice.service.ts')));
    assert(paths.some(x => x.ownership === 'custom' && x.path.includes('/custom/')));
    assert(paths.filter(x => x.ownership === 'generated').every(x => x.path.includes('.generated.')));
    assert(paths.filter(x => x.ownership === 'custom').every(x => !x.path.includes('.generated.')));
  });
}
test('Angular uses feature-local component triples and form service', () => {
  const paths = plan(full('angular')).map(x => x.path).filter(p => p.startsWith('apps/web/'));
  assert(paths.every(p => p.startsWith('apps/web/src/app/features/finance/entities/invoice/')));
  for (const group of groups) for (const ext of ['ts','html','scss']) {
    assert(paths.some(p => p.includes('/components/' + group + '/') && p.endsWith('.component.generated.' + ext)));
  }
  assert(paths.some(p => p.endsWith('invoice-form.service.generated.ts')));
  assert(paths.every(p => !p.endsWith('.tsx')));
});
test('React and Next.js use TSX components and separate routing conventions', () => {
  for (const frontend of ['react','nextjs']) {
    const paths = plan(full(frontend)).map(x => x.path).filter(p => p.startsWith('apps/web/src/features/'));
    assert(paths.every(p => p.startsWith('apps/web/src/features/finance/entities/invoice/')));
    assert(paths.some(p => p.endsWith('invoice-list.generated.tsx')));
    assert(paths.some(p => p.endsWith('use-invoice.generated.ts')));
    assert(paths.every(p => !p.endsWith('.html') && !p.endsWith('.scss')));
    assert(paths.some(p => p.endsWith(frontend === 'react' ? 'invoice.routes.generated.tsx' : 'invoice.routes.generated.ts')));
  }
});
test('Next.js gets App Router pages under the entity route, shared so your edits survive regeneration', () => {
  const pages = planEntityLayout('finance', 'invoice', full('nextjs'), { route: 'invoices' }).filter(x => x.path.startsWith('apps/web/src/app/'));
  assert.deepEqual(pages.map(x => x.path), ['page.tsx', 'new/page.tsx', '[id]/page.tsx', '[id]/edit/page.tsx'].map(f => 'apps/web/src/app/(app)/invoices/' + f));
  assert(pages.every(x => x.ownership === 'shared'));
  assert.equal(planEntityLayout('finance', 'invoice', full('react'), { route: 'invoices' }).filter(x => x.path.startsWith('apps/web/src/app/')).length, 0);
  assert.throws(() => planEntityLayout('finance', 'invoice', full('nextjs'), { route: '../x' }));
});
test('rejects missing, conflicting and unknown selection', () => {
  for (const selection of [{mode:'fullstack'},full('vue'),{mode:'api',frontend:'angular'},{mode:'unknown'}]) {
    assert.throws(() => plan(selection));
  }
});
test('rejects unsafe, nonportable and invalid input segments', () => {
  for (const invalid of ['../x','foo/bar','foo\\bar','..','Invoice','con','lpt1','a--b','a'.repeat(65),'a\n']) {
    assert.throws(() => planEntityLayout(invalid, 'invoice', apiMode));
    assert.throws(() => planEntityLayout('finance', invalid, apiMode));
  }
});

test('CRUDForge is an opt-in Angular provider with separate output ownership', () => {
  const selection = { mode: 'fullstack', frontend: 'angular', frontendGenerator: 'crudforge' };
  assert.deepEqual(plan(selection), plan(apiMode));
  assert.deepEqual(planFrontendDelegation(selection), {
    provider: 'crudforge', packageName: '@crudforge/cli', executable: 'crudforge',
    outputRoot: 'apps/web', configPath: 'config/crudforge.config.yml',
    ownership: 'external-provider', requiresVerifiedVersion: true,
  });
  assert.equal(planFrontendDelegation(full('angular')), null);
  assert.equal(planFrontendDelegation({ ...full('angular'), frontendGenerator: 'native' }), null);
  assert.deepEqual(plan({ ...full('angular'), frontendGenerator: 'native' }), plan(full('angular')));
});
test('provider is rejected for incompatible targets or unknown selection', () => {
  for (const selection of [
    { mode: 'api', frontendGenerator: 'crudforge' },
    { mode: 'api', frontendGenerator: 'native' },
    { ...full('react'), frontendGenerator: 'crudforge' },
    { ...full('nextjs'), frontendGenerator: 'crudforge' },
    { ...full('angular'), frontendGenerator: 'unknown' },
    { mode: 'fullstack', frontendGenerator: 'crudforge' },
  ]) {
    assert.throws(() => planFrontendDelegation(selection));
    assert.throws(() => plan(selection));
  }
});
