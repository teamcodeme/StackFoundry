import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCapabilities, parseConfig, PROVIDERS, ruleFor, requiredCapabilities } from '../../packages/core/compiler/dist/index.js';
import { fixture, ok } from '../helpers/compiler.mjs';

const config = extra => {
  const r = parseConfig(`configVersion: 1\nproject: { name: a }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
};
const blog = ok('blog.jdl', fixture('dialects/equivalent/blog.jdl'));
const showcase = ok('s.gdl', fixture('dialects/gdl/go-duck-showcase.gdl'));
const codes = report => report.diagnostics.map(d => d.code);

test('only the native NestJS (P2), Go and Java (P5), Angular, React and Next.js (P4) generators claim support; everything else stays planned', () => {
  for (const p of PROVIDERS) for (const v of p.versions) {
    if (['native-nestjs', 'native-gin', 'native-spring-boot', 'native-angular', 'native-react', 'native-nextjs'].includes(p.id)) continue;
    assert.equal(v.verified, false, p.id);
    for (const [key, rule] of Object.entries(v.rules)) assert.notEqual(rule.status, 'supported', `${p.id} ${key}`);
  }
  const nest = PROVIDERS.find(p => p.id === 'native-nestjs').versions[0];
  assert.equal(nest.verified, true);
  assert.match(nest.source, /generated-app/);
  const go = PROVIDERS.find(p => p.id === 'native-gin').versions[0];
  assert.equal(go.verified, true);
  assert.match(go.source, /generated-go/);
  const java = PROVIDERS.find(p => p.id === 'native-spring-boot').versions[0];
  assert.equal(java.verified, true);
  assert.match(java.source, /generated-java/);
  for (const id of ['native-angular', 'native-react', 'native-nextjs']) {
    const web = PROVIDERS.find(p => p.id === id).versions[0];
    assert.equal(web.verified, true, id);
    assert.match(web.source, /generated-app/, id);
  }
  const r = checkCapabilities(blog, config('tenancy: { mode: shared }\nintegrations: { search: elasticsearch }\n'));
  assert.deepEqual(codes(r), []);
  // Full-text search through Elasticsearch is supported since P5 (ADR 0034).
  assert.equal(r.generationReady, true);
  const planned = Object.fromEntries(r.findings.filter(f => f.status !== 'supported').map(f => [f.capability, f.phase]));
  assert.deepEqual(planned, {});
  for (const c of ['feature.searchable', 'integration.search.elasticsearch', 'entity.crud', 'feature.audited', 'feature.softDelete', 'auth.jwt', 'relationship.ManyToMany', 'type.enum', 'dr.backup.postgresql', 'security.auditLog',
    'tenancy.shared', 'entity.tenancy', 'dr.tenantRestore']) {
    assert.equal(r.findings.find(f => f.capability === c).status, 'supported', c);
  }
});

test('a single-tenant NestJS project with the P2 feature set is generation-ready', () => {
  const simple = ok('s.jdl', 'entity Book { title String required, isbn String unique pattern(/^[0-9-]+$/) }\nentity Author { name String }\nrelationship OneToMany { Author to Book }\nenum Genre { FICTION, SCIENCE }');
  const r = checkCapabilities(simple, config('auth: { mode: oidc }\n'));
  assert.deepEqual(codes(r), []);
  assert.equal(r.generationReady, true);
  const nonNest = checkCapabilities(simple, config('backend: { language: golang, framework: gin-kratos, provider: go-duck }\n'));
  assert.equal(nonNest.generationReady, false);
});

test('requirements come from the schema and the config', () => {
  const caps = requiredCapabilities(showcase, config('persistence: { document: mongodb }\napi: { graphql: true }\n')).map(r => r.capability);
  for (const c of ['type.list', 'type.object', 'storage.document', 'field.default', 'field.version', 'access.public', 'feature.draftable', 'relationship.OneToMany', 'auth.jwt', 'tenancy.single', 'persistence.mongodb', 'api.graphql', 'deployment.docker']) {
    assert.ok(caps.includes(c), c);
  }
  assert.deepEqual(caps, [...caps].sort());
});

test('schema features need the matching config', () => {
  const r = checkCapabilities(blog, config(''));
  assert.deepEqual(codes(r), ['NK5103', 'NK5103']); // @Searchable without search, @tenancy with single tenancy
  assert.equal(r.diagnostics[0].span.file, 'blog.jdl');
});

test('provider limits are errors; not-applicable settings are warnings', () => {
  const goDuck = 'backend: { language: golang, framework: gin-kratos, provider: go-duck }\n';
  const r1 = checkCapabilities(showcase, config(goDuck + 'auth: { mode: keycloak }\ntenancy: { mode: database, federation: true }\npersistence: { document: mongodb }\nintegrations: { search: elasticsearch }\n'));
  assert.deepEqual(codes(r1), []);
  const r2 = checkCapabilities(showcase, config(goDuck + 'tenancy: { mode: shared, federation: true }\npersistence: { document: mongodb }\nintegrations: { search: elasticsearch, messaging: kafka }\n'));
  assert.deepEqual(r2.diagnostics.map(d => d.message.match(/'([^']+)'/)[1]).sort(), ['auth.jwt', 'integration.messaging.kafka', 'tenancy.shared']);
  const jh = 'backend: { language: java, framework: spring-boot, provider: jhipster }\npersistence: { document: mongodb }\ntenancy: { mode: database, federation: true }\nintegrations: { search: elasticsearch }\n';
  const r3 = checkCapabilities(showcase, config(jh));
  for (const c of ['type.json', 'type.list', 'type.object', 'feature.audited', 'access.public', 'tenancy.database']) {
    assert.ok(r3.diagnostics.some(d => d.code === 'NK5101' && d.message.includes(`'${c}'`)), c);
  }
  const dto = ok('d.jdl', 'entity A\ndto A with mapstruct');
  assert.deepEqual(codes(checkCapabilities(dto, config(''))), ['NK5104']);
});

test('provider versions are matched against the registry', () => {
  const v = ver => checkCapabilities(blog, config(`backend: { language: golang, framework: gin-kratos, provider: go-duck, version: "${ver}" }\nauth: { mode: keycloak }\ntenancy: { mode: database }\nintegrations: { search: elasticsearch }\n`));
  assert.deepEqual(codes(v('2.23.1')), []);
  assert.deepEqual(codes(v('2.23.x')), []);
  assert.deepEqual(codes(v('3.0.0')), ['NK5102']);
});

test('rule lookup prefers the most specific key', () => {
  const version = { version: 'x', verified: false, source: 't', rules: { '*': { status: 'planned' }, 'a.*': { status: 'unsupported' }, 'a.b.c': { status: 'not-applicable' } } };
  assert.equal(ruleFor(version, 'a.b.c').status, 'not-applicable');
  assert.equal(ruleFor(version, 'a.b.d').status, 'unsupported');
  assert.equal(ruleFor(version, 'z').status, 'planned');
});

test('every project requires the security baseline and a disaster recovery plan', () => {
  const caps = requiredCapabilities(blog, config('tenancy: { mode: shared }\n')).map(r => r.capability);
  for (const c of ['security.level.high', 'security.encryptionAtRest', 'security.auditLog', 'security.rateLimiting', 'security.secrets.env',
    'dr.backup.postgresql', 'dr.pointInTimeRecovery', 'dr.offsite', 'dr.immutable', 'dr.restore', 'dr.restoreDrill', 'dr.runbooks', 'dr.tenantRestore']) {
    assert.ok(caps.includes(c), c);
  }
  const r = checkCapabilities(blog, config('tenancy: { mode: shared }\nintegrations: { search: elasticsearch }\n'));
  assert.equal(r.findings.find(f => f.capability === 'dr.backup.postgresql').status, 'supported');
  assert.equal(r.findings.find(f => f.capability === 'security.auditLog').status, 'supported');
  assert.equal(r.findings.find(f => f.capability === 'dr.tenantRestore').status, 'supported');
  const schema = checkCapabilities(blog, config('tenancy: { mode: schema }\n'));
  assert.equal(schema.findings.find(f => f.capability === 'tenancy.schema').status, 'supported');
  const database = checkCapabilities(blog, config('tenancy: { mode: database }\n'));
  assert.equal(database.findings.find(f => f.capability === 'tenancy.database').status, 'supported');
  const hybrid = checkCapabilities(blog, config('tenancy: { mode: hybrid }\n'));
  assert.equal(hybrid.findings.find(f => f.capability === 'tenancy.hybrid').status, 'supported');
  const goDuck = checkCapabilities(showcase, config('backend: { language: golang, framework: gin-kratos, provider: go-duck }\nauth: { mode: keycloak }\ntenancy: { mode: database, federation: true }\npersistence: { document: mongodb }\nintegrations: { search: elasticsearch }\ndisasterRecovery: { tier: critical, standby: hot }\n'));
  assert.deepEqual(goDuck.diagnostics, []);
  assert.match(goDuck.findings.find(f => f.capability === 'dr.standby.hot').note, /StackFoundry backup\/restore layer/);
});
