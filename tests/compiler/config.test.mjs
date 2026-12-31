import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, recoveryTargets } from '../../packages/core/compiler/dist/index.js';

const errs = (text, file = 'stackfoundry.config.yaml') => parseConfig(text, file).diagnostics.map(d => `${d.code}@${d.span?.start.line ?? 0}:${d.span?.start.column ?? 0}`);

test('minimal config gets documented defaults', () => {
  const r = parseConfig('configVersion: 1\nproject:\n  name: my-shop\n', 'c.yaml');
  assert.equal(r.ok, true);
  assert.deepEqual(r.config, {
    configVersion: 1, project: { name: 'my-shop' }, schema: ['domain'], mode: 'api',
    backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' }, auth: { mode: 'jwt' },
    tenancy: { mode: 'single', federation: false }, persistence: { relational: 'postgresql' }, integrations: {},
    api: { rest: true, graphql: false, grpc: false, messagepack: false }, observability: { metrics: true, tracing: false, metering: false }, jobs: false, deployment: { docker: true, kubernetes: false },
    gateway: { management: false, exclude: [], discover: [], discoverableBy: [] },
    security: { level: 'high', acceptReducedSecurity: false, encryptionAtRest: true, auditLog: true, rateLimiting: true, accessRules: false, secrets: { provider: 'env' }, cors: { origins: [] } },
    disasterRecovery: { tier: 'standard', backups: { retentionDays: 30, encrypted: true, pointInTimeRecovery: true, offsite: true, immutable: true }, restoreDrill: 'monthly', standby: 'none' },
  });
  assert.deepEqual(recoveryTargets(r.config), { tier: 'standard', rpo: '1h', rto: '4h' });
});

test('JSON configs use the same schema', () => {
  const r = parseConfig('{"configVersion":1,"project":{"name":"a"},"mode":"fullstack","frontend":{"framework":"angular","provider":"crudforge"}}', 'stackfoundry.config.json');
  assert.equal(r.ok, true);
  assert.deepEqual(r.config.frontend, { framework: 'angular', provider: 'crudforge' });
});

test('unknown keys are errors pointing at the key', () => {
  assert.deepEqual(errs('configVersion: 1\nproject:\n  name: a\n  nmae: b\n'), ['NK5002@4:9']);
  assert.match(parseConfig('configVersion: 1\nproject: { name: a }\ntenancy: { mod: shared }\n', 'c.yaml').diagnostics[0].message, /Unknown config key 'mod' in tenancy/);
});

test('invalid values and combinations are rejected', () => {
  const base = 'configVersion: 1\nproject: { name: a }\n';
  assert.deepEqual(errs('configVersion: 2\nproject: { name: a }\n'), ['NK5002@1:16']);
  assert.deepEqual(errs(base + 'backend: { language: nodejs, framework: laravel, provider: native }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'mode: fullstack\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'frontend: { framework: react }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'mode: fullstack\nfrontend: { framework: react, provider: crudforge }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'tenancy: { federation: true }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'backend: { language: nodejs, framework: nestjs, provider: native, version: "1.0" }\n').map(e => e.split('@')[0]), ['NK5002']);
  assert.deepEqual(errs(base + 'auth: { mode: basic }\n').map(e => e.split('@')[0]), ['NK5002']);
});

test('syntax errors, duplicate keys and YAML aliases are refused', () => {
  assert.deepEqual(errs('configVersion: 1\nproject: [\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.deepEqual(errs('configVersion: 1\nconfigVersion: 1\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.deepEqual(errs('configVersion: 1\nproject: &p { name: a }\nx: *p\n').map(e => e.split('@')[0]), ['NK5001']);
  assert.equal(parseConfig('x'.repeat(300000), 'c.yaml').diagnostics[0].code, 'NK1004');
});

test('security is high by default and weakening it must be explicit', () => {
  const base = 'configVersion: 1\nproject: { name: a }\n';
  const code = text => errs(base + text).map(e => e.split('@')[0]);
  assert.deepEqual(code('security: { auditLog: false }\n'), ['NK5002']);
  assert.match(parseConfig(base + 'security: { auditLog: false }\n', 'c.yaml').diagnostics[0].message, /acceptReducedSecurity: true/);
  assert.deepEqual(code('security: { level: standard }\n'), ['NK5002']);
  assert.deepEqual(code('security: { level: standard, acceptReducedSecurity: true, auditLog: false }\n'), []);
  assert.deepEqual(code('security: { cors: { origins: ["*"] } }\n'), ['NK5002']);
  assert.deepEqual(code('security: { cors: { origins: ["https://app.example.com"] } }\n'), []);
  assert.deepEqual(code('deployment: { kubernetes: true }\n'), ['NK5002']); // env secrets on Kubernetes
  assert.deepEqual(code('deployment: { kubernetes: true }\nsecurity: { secrets: { provider: vault } }\n'), []);
  assert.deepEqual(code('security: { password: hunter2 }\n'), ['NK5002']); // no place for secrets
});

test('disaster recovery cannot be switched off and targets can only tighten', () => {
  const base = 'configVersion: 1\nproject: { name: a }\n';
  const code = text => errs(base + text).map(e => e.split('@')[0]);
  assert.deepEqual(code('disasterRecovery: { enabled: false }\n'), ['NK5002']);
  assert.deepEqual(code('disasterRecovery: { backups: { encrypted: false } }\n'), ['NK5002']);
  assert.deepEqual(code('disasterRecovery: { backups: { retentionDays: 3 } }\n'), ['NK5002']);
  assert.deepEqual(code('disasterRecovery: { backups: { offsite: false } }\n'), ['NK5002']);
  assert.deepEqual(code('disasterRecovery: { rpo: 2h }\n'), ['NK5002']); // looser than standard (1h)
  assert.deepEqual(code('disasterRecovery: { rpo: 15m, rto: 1h }\n'), []);
  assert.deepEqual(code('disasterRecovery: { tier: critical }\n'), ['NK5002']); // needs a standby
  const r = parseConfig(base + 'disasterRecovery: { tier: critical, standby: warm, rto: 15m }\n', 'c.yaml');
  assert.equal(r.ok, true);
  assert.deepEqual(recoveryTargets(r.config), { tier: 'critical', rpo: '5m', rto: '15m' });
  assert.deepEqual(code('disasterRecovery: { rpo: 1x }\n'), ['NK5002']);
  assert.deepEqual(code('disasterRecovery: { tier: gold, rpo: 1h }\n'), ['NK5002']);
  assert.deepEqual(code('backend: { language: cobol }\nsecurity: { level: max }\n').length > 0, true);
});
