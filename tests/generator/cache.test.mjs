// Redis / Valkey response cache on NestJS (ADR 0026): config, capabilities, layout and rendered code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCapabilities, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const options = { generatorVersion: '0.0.0' };
function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
const GDL = 'entity Product {\n  string name required\n}\nentity Order {\n  string code required\n}\nrelationship ManyToOne {\n  Order{product} to Product\n}\n';
const generate = extra => {
  const r = generateNest(ok('m.gdl', GDL), config(extra), options);
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r;
};
const file = (r, p) => r.files.find(f => f.path === p)?.content ?? assert.fail(`missing ${p}`);

test('cache: redis and valkey are accepted and supported; other providers are refused', () => {
  for (const provider of ['redis', 'valkey']) {
    const r = checkCapabilities(ok('m.gdl', GDL), config(`integrations:\n  cache: ${provider}\n`));
    assert.equal(r.findings.find(f => f.capability === `integration.cache.${provider}`)?.status, 'supported', provider);
    assert.equal(r.generationReady, true);
  }
  const bad = parseConfig('configVersion: 1\nproject: { name: shop }\nintegrations:\n  cache: memcached\n', 'c.yaml');
  assert.equal(bad.ok, false);
});

test('cache: without integrations.cache nothing cache-related is generated', () => {
  const r = generate();
  assert.ok(!r.files.some(f => f.path.includes('/cache/')));
  assert.ok(!r.files.some(f => f.path.endsWith('cache.test.ts')));
  assert.ok(!file(r, 'apps/api/src/modules/core/entities/product/services/product.service.generated.ts').includes('CacheService'));
  assert.ok(!file(r, 'apps/api/package.json').includes('@redis/client'));
});

test('cache: service, module, dependency, compose service and security test are generated', () => {
  const r = generate('integrations:\n  cache: valkey\n');
  const service = file(r, 'apps/api/src/cache/cache.service.generated.ts');
  assert.match(service, /aes-256-gcm/);
  assert.match(service, /disableOfflineQueue/);
  assert.ok(r.files.some(f => f.path === 'apps/api/src/cache/cache.module.generated.ts'));
  assert.ok(r.files.some(f => f.path === 'tests/generated/security/cache.test.ts'));
  assert.match(file(r, 'apps/api/package.json'), /"@redis\/client": "6\.4\.0"/);
  const compose = r.files.find(f => /compose[^/]*\.ya?ml$/.test(f.path) && f.content.includes('valkey/valkey'))?.content ?? assert.fail('no compose cache service');
  assert.match(compose, /--requirepass/);
  assert.match(compose, /read_only: true/);
  const env = file(r, '.env.example');
  for (const v of ['CACHE_URL', 'CACHE_PASSWORD', 'CACHE_ENCRYPTION_KEY', 'CACHE_TTL_SECONDS']) assert.match(env, new RegExp(`^#? ?${v}=`, 'm'), v);
});

test('cache: reads go through the cache and every committed write bumps the version', () => {
  const r = generate('integrations:\n  cache: redis\n');
  const svc = file(r, 'apps/api/src/modules/core/entities/order/services/order.service.generated.ts');
  assert.match(svc, /this\.cache\.read\(/);
  const writes = svc.match(/await this\.audit\.change\('(create|update|delete)'/g) ?? [];
  const bumps = svc.match(/await this\.cache\.changed\(RESOURCE/g) ?? [];
  assert.ok(writes.length >= 3);
  assert.equal(bumps.length, writes.length);
  // Orders depend on products (owner relation), so the dependency is part of the key.
  assert.match(svc, /CACHE_DEPS/);
});

test('cache: config refuses unsafe settings', () => {
  const r = generate('integrations:\n  cache: redis\n');
  const cfg = file(r, 'apps/api/src/config/configuration.generated.ts');
  assert.match(cfg, /CACHE_URL must be a redis:\/\/ or rediss:\/\/ URL/);
  assert.match(cfg, /CACHE_ENCRYPTION_KEY must be 32 bytes/);
  assert.match(cfg, /needs a password .* in production/);
  assert.match(cfg, /must use rediss:\/\/ \(TLS\) in production/);
});
