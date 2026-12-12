import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_PROFILES, BACKEND_PROFILES, FRONTEND_TARGETS, planAuthentication, planEntityLayout } from '../../packages/core/generator-core/dist/index.js';

test('native JWT is a distinct application-issued authentication choice', () => {
  assert.deepEqual(planAuthentication().profile, { mode: 'jwt', identity: 'application', credential: 'jwt-access-token' });
  assert.deepEqual(planAuthentication('jwt'), planAuthentication());
  assert.equal(planAuthentication('keycloak').profile.identity, 'keycloak');
  assert.equal(planAuthentication('oidc').profile.identity, 'external-oidc');
  assert.equal(planAuthentication('local').profile.credential, 'server-session');
});
test('every authentication choice is planned, fail-closed and capability gated', () => {
  for (const {mode} of AUTH_PROFILES) {
    const plan = planAuthentication(mode);
    assert.equal(plan.status, 'planned');
    assert.equal(plan.requiresVerifiedBackendCapability, true);
    assert.equal(plan.tenantMembershipRequiredWhenEnabled, true);
    assert.equal(plan.denyByDefault, true);
  }
});
test('authentication selection is independent of backend and frontend layout', () => {
  for (const backend of BACKEND_PROFILES) {
    for (const {mode:auth} of AUTH_PROFILES) {
      for (const selection of [{mode:'api'}, ...FRONTEND_TARGETS.map(frontend=>({mode:'fullstack',frontend})), {mode:'fullstack',frontend:'angular',frontendGenerator:'crudforge'}]) {
        assert.deepEqual(planEntityLayout('finance','invoice',{...selection,backend,auth}),
          planEntityLayout('finance','invoice',{...selection,backend}));
      }
    }
  }
});
test('unknown or insecure authentication selection is rejected', () => {
  for (const invalid of ['none','anonymous','JWT','',null,42,{}]) {
    assert.throws(()=>planAuthentication(invalid));
    assert.throws(()=>planEntityLayout('finance','invoice',{mode:'api',auth:invalid}));
  }
});
