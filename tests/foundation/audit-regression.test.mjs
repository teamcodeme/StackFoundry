import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BACKEND_PROFILES, DEFAULT_BACKEND, AUTH_PROFILES, FRONTEND_TARGETS, planBackend, planAuthentication, planFrontendDelegation, planEntityLayout} from '../../packages/core/generator-core/dist/index.js';
import {detectDialect} from '../../packages/core/compiler/dist/index.js';
const plan = (selection, domain='finance', entity='invoice')=>planEntityLayout(domain,entity,selection);
test('public registries cannot be altered by consumers',()=>{
  for(const registry of [BACKEND_PROFILES,AUTH_PROFILES,FRONTEND_TARGETS]) {
    assert(Object.isFrozen(registry));
    assert.throws(()=>registry.push('invalid'),TypeError);
  }
  for(const row of [...BACKEND_PROFILES,...AUTH_PROFILES]) assert(Object.isFrozen(row));
  assert.throws(()=>{DEFAULT_BACKEND.provider='untrusted'},TypeError);
  assert.throws(()=>{AUTH_PROFILES[0].mode='none'},TypeError);
  const copy=planBackend().selection; copy.provider='untrusted';
  assert.equal(planBackend().selection.provider,'native');
});
test('unknown config fields and inherited/accessor selections fail rather than downgrade',()=>{
  const getter = {mode:'api',get auth(){throw new Error('getter invoked')}};
  for(const invalid of [null,[],new Date(),{mode:'api',authentification:'keycloak'},
    {mode:'api',tenancy:'database'},{mode:'api',features:['audit']},
    Object.create({mode:'api'}),getter,{mode:'api',[Symbol('x')]:true},
    {mode:'fullstack',frontend:'angular',backend:{...DEFAULT_BACKEND,tenancy:'shared'}},
    {mode:'fullstack',frontend:'angular',auth:'none'}]) {
    assert.throws(()=>plan(invalid));
    assert.throws(()=>planFrontendDelegation(invalid));
  }
  assert.throws(()=>planBackend({...DEFAULT_BACKEND,unknown:true}));
  assert.throws(()=>planBackend(Object.create(DEFAULT_BACKEND)));
  assert.deepEqual(plan(Object.assign(Object.create(null),{mode:'api'})),plan({mode:'api'}));
});
test('unsafe/coerced path segments are rejected',()=>{
  for(const value of [null,undefined,1,['invoice'],{toString:()=> 'invoice'},'invoice\u0000','invoice\r','invoice\n','nul','com9','a/../../b']) {
    assert.throws(()=>planEntityLayout(value,'invoice',{mode:'api'}));
    assert.throws(()=>planEntityLayout('finance',value,{mode:'api'}));
  }
});
test('dialect detection rejects invalid path data even with an override',()=>{
  for(const value of [null,undefined,1,{},['a.gdl'],'','   ','a.gdl\n','a\u0000.gdl']) {
    assert.equal(detectDialect(value).diagnostic.code,'NK1003');
    assert.equal(detectDialect(value,'gdl').diagnostic.code,'NK1003');
  }
  assert.equal(detectDialect('a.gdl',null).diagnostic.code,'NK1001');
  assert.deepEqual(detectDialect('schema.GDL'),{ok:true,dialect:'gdl'});
});
