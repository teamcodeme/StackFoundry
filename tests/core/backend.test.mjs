import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BACKEND_PROFILES, DEFAULT_BACKEND, FRONTEND_TARGETS, planBackend, planEntityLayout, planFrontendDelegation } from '../../packages/core/generator-core/dist/index.js';

const paths = selection => planEntityLayout('finance', 'invoice', selection);
test('Node NestJS stays the explicit backwards-compatible default', () => {
  assert.deepEqual(planBackend().selection, DEFAULT_BACKEND);
  assert.deepEqual(paths({mode:'api'}), paths({mode:'api',backend:DEFAULT_BACKEND}));
  assert.equal(planBackend().status, 'layout-only');
});
test('each supported design tuple works with API-only and all frontend selections', () => {
  for (const backend of BACKEND_PROFILES) {
    const result = planBackend(backend);
    assert.equal(result.outputRoot, 'apps/api');
    const api = paths({mode:'api',backend});
    assert(api.some(x => x.path === 'packages/contracts/src/finance/invoice.contract.generated.ts'));
    assert(api.every(x => !x.path.startsWith('apps/web/')));
    const generated = backend.provider === 'native' && ['nodejs', 'golang', 'java'].includes(backend.language);
    assert.equal(result.status, generated ? 'layout-only' : 'planned');
    assert.equal(api.some(x => x.path.startsWith('apps/api/')), generated);
    for (const frontend of FRONTEND_TARGETS) {
      const full = paths({mode:'fullstack',frontend,backend});
      assert.deepEqual(full.slice(0,api.length),api);
      assert.deepEqual(full.filter(x => x.path.startsWith('apps/web/')),
        paths({mode:'fullstack',frontend,backend:DEFAULT_BACKEND}).filter(x => x.path.startsWith('apps/web/')));
    }
    const delegated = {mode:'fullstack',frontend:'angular',frontendGenerator:'crudforge',backend};
    assert.deepEqual(paths(delegated), api);
    assert.equal(planFrontendDelegation(delegated).outputRoot, 'apps/web');
    assert.equal(result.requiresVerifiedVersion, backend.provider !== 'native');
  }
});
test('GO-DUCK and JHipster own their backend trees and do not emit NestJS source', () => {
  for (const provider of ['go-duck','jhipster']) {
    const backend = BACKEND_PROFILES.find(p => p.provider === provider);
    assert.equal(planBackend(backend).ownership,'external-provider');
    assert.equal(planBackend(backend).adapter,'integration-'+provider);
    assert(paths({mode:'api',backend}).every(x => !x.path.startsWith('apps/api/')));
  }
});
test('reject unknown, incomplete and incompatible tuples even in API-only mode', () => {
  for (const backend of [null, {}, {language:'java',framework:'spring-boot',provider:'go-duck'},
    {language:'php',framework:'laravel',provider:'native'}, {language:'python',framework:'fastapi',provider:'jhipster'},
    {language:'rust',framework:'axum',provider:'native'}, {language:'golang',framework:'gin',provider:'go-duck'}]) {
    assert.throws(() => planBackend(backend));
    assert.throws(() => paths({mode:'api',backend}));
  }
});
