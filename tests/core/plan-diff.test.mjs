import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffContract, diffSecurity } from '../../packages/core/generator-core/dist/index.js';

const posture = (over = {}, dr = {}) => ({
  postureVersion: 1, level: 'high', authMode: 'jwt', tenancy: 'single', encryptionAtRest: true, auditLog: true, rateLimiting: true,
  rateLimitPerMinute: 120, maxPageSize: 100, corsOrigins: [], secretsProvider: 'vault', ...over,
  disasterRecovery: { tier: 'standard', rpoMinutes: 60, rtoMinutes: 240, retentionDays: 30, pointInTimeRecovery: true, offsite: true, immutable: true, restoreDrill: 'monthly', standby: 'none', ...dr },
});
const effects = changes => Object.fromEntries(changes.map(c => [c.setting, c.effect]));

test('security diff: weaker, stronger and review-only changes', () => {
  assert.deepEqual(diffSecurity(undefined, posture()), [], 'first generation: nothing to compare');
  assert.deepEqual(diffSecurity(posture(), posture()), []);
  assert.deepEqual(effects(diffSecurity(posture(), posture({ level: 'standard', auditLog: false, corsOrigins: ['https://a.example'], rateLimitPerMinute: 1000, secretsProvider: 'env', authMode: 'keycloak' }, { tier: 'basic', rpoMinutes: 1440, retentionDays: 7, pointInTimeRecovery: false, restoreDrill: 'quarterly' }))), {
    level: 'weaker', authMode: 'changed', auditLog: 'weaker', rateLimitPerMinute: 'weaker', corsOrigins: 'weaker', secretsProvider: 'weaker',
    'disasterRecovery.tier': 'weaker', 'disasterRecovery.rpoMinutes': 'weaker', 'disasterRecovery.retentionDays': 'weaker',
    'disasterRecovery.pointInTimeRecovery': 'weaker', 'disasterRecovery.restoreDrill': 'weaker',
  });
  assert.deepEqual(effects(diffSecurity(posture({ corsOrigins: ['https://a.example', 'https://b.example'], secretsProvider: 'env' }), posture({ corsOrigins: ['https://a.example'] }, { tier: 'critical', rpoMinutes: 5, standby: 'warm', restoreDrill: 'weekly' }))), {
    corsOrigins: 'stronger', secretsProvider: 'stronger', 'disasterRecovery.tier': 'stronger', 'disasterRecovery.rpoMinutes': 'stronger', 'disasterRecovery.restoreDrill': 'stronger', 'disasterRecovery.standby': 'stronger',
  });
});

const resource = (over = {}) => ({ path: '/books', operations: ['list', 'get', 'create', 'update', 'delete'], request: { title: { type: 'string', required: true }, pages: { type: 'integer', required: false } }, response: { id: { type: 'uuid', required: true }, title: { type: 'string', required: true }, pages: { type: 'integer', required: false } }, filters: ['title.equals', 'pages.gt'], ...over });
const surface = (resources, enums = { Genre: ['NOVEL', 'POETRY'] }) => ({ contractVersion: 1, resources, enums });

test('contract diff: breaking and compatible changes, renames', () => {
  const before = surface({ Book: resource() });
  assert.deepEqual(diffContract(before, before), []);
  const changes = diffContract(before, surface({
    Book: resource({
      operations: ['list', 'get', 'create', 'update'],
      request: { title: { type: 'string', required: true }, isbn: { type: 'string', required: true }, note: { type: 'string', required: false } },
      response: { id: { type: 'uuid', required: true }, title: { type: 'text', required: true }, isbn: { type: 'string', required: true }, note: { type: 'string', required: false } },
      filters: ['title.equals'],
    }),
    Author: resource({ path: '/authors' }),
  }, { Genre: ['NOVEL', 'ESSAY'] }));
  assert.deepEqual(changes.map(c => `${c.breaking ? 'B' : 'c'} ${c.id}`), [
    'B breaking-api:Book.delete',
    'B breaking-api:Book.pages.removed',
    'B breaking-api:Book.title.type',
    'B breaking-api:Book.isbn.added',
    'c api:Book.note.added',
    'B breaking-api:Book.pages.filters',
    'c api:Author.added',
    'B breaking-api:enum.Genre.POETRY',
    'c api:enum.Genre.ESSAY',
  ]);
  const renamed = diffContract(before, surface({ Volume: resource({ path: '/volumes', request: { title: { type: 'string', required: true }, leaves: { type: 'integer', required: false } }, response: { id: { type: 'uuid', required: true }, title: { type: 'string', required: true }, leaves: { type: 'integer', required: false } }, filters: ['title.equals', 'leaves.gt'] }) }), { entities: { Book: 'Volume' }, fields: { Volume: { pages: 'leaves' } } });
  assert.deepEqual(renamed.map(c => c.id), ['breaking-api:Volume.path', 'breaking-api:Volume.pages.renamed']);
});
