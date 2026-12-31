import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planEntityLayout, planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { go, nest } from '../../packages/core/templates/dist/index.js';
import { generateGo } from '../../packages/generators/go/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const fixtures = new URL('../fixtures/generator/', import.meta.url);
const runtime = new URL('../../packages/generators/go/runtime/', import.meta.url);
const read = (path, root) => readFileSync(new URL(path, root), 'utf8');
const FIXTURES = ['go-store', 'go-tenant-store', 'go-schema-store', 'go-db-store', 'go-hybrid-store', 'go-doc-store', 'go-fullstack-store'];
const options = { generatorVersion: '0.0.0' };
const BACKEND = 'backend: { language: golang, framework: gin, provider: native }\n';

function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${BACKEND}${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
function project(name) {
  const base = new URL(`${name}/`, fixtures);
  const parsed = parseConfig(read('config/stackfoundry.config.yaml', base), 'stackfoundry.config.yaml');
  const gdl = readdirSync(base, { recursive: true }).filter(f => /^gdl\/.*\.gdl$/.test(f)).map(f => f.slice(4)).sort();
  const compiled = compile([{ file: 'jdl/store.jdl', source: read('jdl/store.jdl', base) }, ...gdl.map(f => ({ file: `gdl/${f}`, source: read(`gdl/${f}`, base) }))]);
  assert.ok(parsed.ok && compiled.ok);
  return { ir: compiled.ir, config: parsed.config };
}
function generated(schema, extra = '') {
  const r = generateGo(ok('m.jdl', schema), config(extra), options);
  assert.ok(r.ok, r.errors?.join('\n'));
  return Object.fromEntries(r.files.map(f => [f.path, f.content]));
}
const errorsOf = (schema, extra = '') => generateGo(ok('m.jdl', schema), config(extra), options).errors ?? [];

for (const name of FIXTURES) test(`${name} output matches the golden file list and hashes`, () => {
  const goldenFile = new URL(`../fixtures/golden/go/${name}.files.json`, import.meta.url);
  const { ir, config: cfg } = project(name);
  const r = generateGo(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const actual = Object.fromEntries([...r.files].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
  if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
  const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
  for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
  assert.deepEqual(generateGo(ir, cfg, options).files, r.files, 'a second run is byte-identical');
});

for (const name of FIXTURES) test(`${name} has the contract, the suites and the tables of the NestJS service`, () => {
  const { ir, config: cfg } = project(name);
  const files = r => Object.fromEntries(r.files.map(f => [f.path, f.content]));
  const own = files(generateGo(ir, cfg, options));
  const nest = files(generateNest(ir, { ...cfg, backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options));
  const shared = Object.keys(own).filter(p => p.startsWith('packages/contracts/openapi/') || p.startsWith('packages/contracts/src/') || p.startsWith('packages/contracts/proto/') || p.startsWith('tests/conformance/') || p === 'disaster-recovery/runbooks/access-rules.md');
  assert.equal(shared.includes('packages/contracts/src/sdk/messagepack.generated.ts'), cfg.api?.messagepack === true);
  assert.equal(shared.includes('disaster-recovery/runbooks/access-rules.md'), cfg.security?.accessRules === true);
  assert.ok(shared.length > 20);
  const start = 'tests/conformance/model.generated.json';
  for (const path of shared.filter(p => p !== start)) assert.equal(own[path], nest[path], path);
  const withoutStart = text => { const model = JSON.parse(text); for (const command of ['start', 'provision', 'files', 'users']) delete model.service[command]; return model; };
  assert.deepEqual(withoutStart(own[start]), withoutStart(nest[start]), 'the suites expect the same of both services');
  // NestJS writes what runs for every tenant apart, so the same tables can stand in another order, or twice.
  const tables = text => [...new Set([...text.matchAll(/CREATE TABLE "(\w+)"/g)].map(x => x[1]))].sort();
  assert.deepEqual(tables(own['apps/api/internal/database/migrations/0001-initial-schema.generated.sql']), tables(nest['apps/api/src/database/migrations/0001-initial-schema.generated.ts']));
  assert.deepEqual(Object.keys(own).filter(p => p.startsWith('apps/api/') && p.endsWith('.ts')), [], 'no TypeScript in the service');
});

const EVERYTHING = { graphql: true, ask: true, grpc: true, messagePack: true, accessRules: true, jobs: true, metering: true, tracing: true, search: true, offline: true };
for (const [name, selected] of [
  ['go-store', { tenancy: 'single', messaging: 'nats', ...EVERYTHING }],
  ['go-tenant-store', { tenancy: 'shared', broadcast: true, messaging: 'mqtt', storage: true, ...EVERYTHING }],
  ['go-schema-store', { tenancy: 'schema', messagePack: true, accessRules: true, jobs: true, metering: true }],
  ['go-db-store', { tenancy: 'database', messagePack: true, accessRules: true, jobs: true, metering: true }],
  ['go-hybrid-store', { tenancy: 'hybrid', broadcast: true, messagePack: true, accessRules: true, jobs: true, metering: true, kubernetes: true }],
  ['go-doc-store', { tenancy: 'shared', messaging: 'nats', documents: true, graphql: true, ask: true, grpc: true, search: true, kubernetes: true }],
  ['go-fullstack-store', { mode: 'fullstack', frontend: 'angular', frontendGenerator: 'native', auth: 'jwt', tenancy: 'shared' }],
  ['go-lambda-store', { tenancy: 'shared', storage: true, graphql: true, messagePack: true, accessRules: true, offline: true, tracing: true, serverless: true }],
  ['go-run-store', { tenancy: 'shared', messaging: 'nats', storage: true, jobs: true, cloudRun: true }],
]) test(`${name} holds exactly the files that the layout plans`, () => {
  const { ir, config: cfg } = project(name);
  const { files } = generateGo(ir, cfg, options);
  const selection = { mode: 'api', ...selected, backend: { language: 'golang', framework: 'gin', provider: 'native' } };
  const planned = planProjectLayout(selection);
  const unplanned = files.map(f => f.path).filter(p => /^(apps\/api|tests|disaster-recovery|infrastructure\/serverless)\//.test(p) && !p.startsWith('apps/api/internal/modules/') && !p.startsWith('apps/api/internal/enums/')
    && !planned.some(x => x.path === p || (x.path.endsWith('/') && p.startsWith(x.path))));
  assert.deepEqual(unplanned, []);
  const [kebab, goPackage] = ir.entities.some(e => e.name === 'ProductOrder') ? ['product-order', 'productorder'] : ['clinic', 'clinic'];
  const entity = planEntityLayout('core', kebab, selection, { goPackage }).map(x => x.path).filter(p => p.startsWith('apps/api/'));
  assert.ok(entity.length > 0 && entity.every(p => files.some(f => f.path === p)), entity.join(', '));
  for (const f of files) assert.ok(!f.path.split('/').includes('..') && !f.path.startsWith('/'), f.path);
});

test('a migration says which statements run for every tenant with a schema of its own', () => {
  const step = (id, scope, up, down) => ({ id, kind: 'x', safety: 'safe', summary: id, scope, up, down });
  const text = go.migrationFile({ seq: 2, slug: 'schema-update' }, [
    step('one', undefined, ['A1', '/* every tenant schema */ A2'], ['a']),
    step('two', 'tenant', ['B1', 'B2;'], ['b']),
    step('three', undefined, ['C'], ['c']),
  ], 'schema');
  assert.match(text, /^-- \[safe\] \[tenant\] two: two$/m);
  const [, up, down] = /\n-- up\n([^]*)\n\n-- down\n([^]*)$/.exec(text);
  assert.equal(up, 'A1;\n\n-- in every tenant schema:\n\nA2;\n\nB1;\n\nB2;\n\n-- once:\n\nC;');
  assert.equal(down, 'c;\n\n-- in every tenant schema:\n\nb;\n\n-- once:\n\na;\n');
  for (const tenancy of ['database', 'hybrid']) {
    assert.match(go.migrationFile({ seq: 2, slug: 'schema-update' }, [step('one', 'tenant', ['A'], ['a'])], tenancy), /\n-- up\n-- in every tenant database:\n\nA;\n\n-- down\n-- in every tenant database:\n\na;\n$/);
  }
});

test('tenants with databases of their own: the service gets the tables that can move, and operators the commands of its program', () => {
  const schema = 'entity Shelf { code String }\nentity Item { name String }\nentity Label { text String }\nrelationship ManyToOne { Item{shelf(code)} to Shelf }\nrelationship ManyToMany { Item{labels(text)} to Label{items} }';
  const files = mode => generated(schema, `tenancy: { mode: ${mode} }\ndeployment: { kubernetes: true }\nsecurity: { secrets: { provider: kubernetes } }\n`);
  const [database, hybrid] = [files('database'), files('hybrid')];
  const app = own => own['apps/api/internal/app/app.generated.go'];
  assert.match(app(database), /Tenancy: +database\.OwnDatabases,/);
  assert.doesNotMatch(app(database), /TenantTables/);
  assert.match(app(hybrid), /Tenancy: +database\.SomeOwnDatabases,/);
  const [, moved] = /TenantTables: +\[\]string\{([^}]*)\}/.exec(app(hybrid));
  const order = moved.replaceAll('"', '').split(/,\s*/).filter(Boolean);
  assert.ok(order.indexOf('shelf') < order.indexOf('item') && order.indexOf('item') < order.findIndex(x => /label.*item|item.*label/.test(x)), moved);
  const cycle = generated('entity Node { name String }\nrelationship ManyToOne { Node{parent(name)} to Node }', 'tenancy: { mode: hybrid }\n');
  assert.doesNotMatch(app(cycle), /TenantTables/, 'tables whose keys form a circle cannot be moved');
  assert.match(database['infrastructure/docker/compose.generated.yaml'], /command: \[\/app\/api, tenants, watch, "5"\]/);
  assert.ok(hybrid['disaster-recovery/runbooks/tenant-move.md'].includes('apps/api/bin/api tenants move <tenant-id> dedicated'));
  for (const own of [database, hybrid]) for (const [path, text] of Object.entries(own).filter(([p]) => !p.startsWith('tests/conformance/'))) {
    assert.doesNotMatch(text, /tenants\.generated\.js|tenants:(move|migrate|status|watch)/, path);
  }
  const answers = own => Object.keys(JSON.parse(own['apps/api/internal/contract/openapi.generated.json']).paths['/api/items'].get.responses);
  assert.ok(answers(database).includes('503') && answers(hybrid).includes('503') && !answers(files('shared')).includes('503'), 'the contract names the answer for a tenant whose database is not ready');
  assert.deepEqual(JSON.parse(database['tests/conformance/model.generated.json']).service.provision, ['./bin/api', 'tenants', 'provision']);
});

test('the runtime arrives complete, with its tests, under the module path of the project', () => {
  const files = generated('entity A { name String }');
  const sources = readdirSync(new URL('internal/platform/', runtime), { recursive: true }).filter(p => p.endsWith('.go'));
  assert.ok(sources.some(p => p.endsWith('_test.go')));
  for (const path of sources) assert.ok(files[`apps/api/internal/platform/${path}`], path);
  assert.match(files['apps/api/go.mod'], /^module shop\/api$/m);
  assert.deepEqual(Object.entries(files).filter(([p, text]) => p.startsWith('apps/api/') && text.includes('stackfoundry/api')).map(([p]) => p), []);
});

test('the tests of the runtime use the tables that the generated migrations make', () => {
  const tables = text => Object.fromEntries([...text.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\s*\)/g)].map(x => [x[1], x[2].replace(/\s+/g, ' ').trim()]));
  const schema = read('internal/platform/dbtest/schema.sql', runtime);
  const { note, ...own } = tables(schema);
  assert.ok(note, 'an entity for tests of records');
  const migration = generated('@Searchable\n@Federated\nentity A { name String unique }', 'mode: fullstack\nfrontend: { framework: react }\ntenancy: { mode: shared, federation: true }\nintegrations: { messaging: nats, search: elasticsearch }\nsecurity: { accessRules: true }\njobs: true\noffline: { entities: all }\nobservability: { metering: true, tracing: true }\n')['apps/api/internal/database/migrations/0001-initial-schema.generated.sql'];
  const made = tables(migration);
  assert.deepEqual(Object.keys(own).sort(), ['access_rule', 'app_session', 'app_user', 'audit_log', 'broadcast', 'broadcast_delivery', 'event_ticket', 'inbox_event', 'job_run', 'outbox_event', 'saga_instance', 'scheduled_job', 'search_queue', 'sync_change', 'sync_state', 'tenant', 'tenant_member', 'usage_counter']);
  for (const [name, columns] of Object.entries(own)) assert.equal(columns, made[name], name);
  const trigger = text => /FUNCTION "sync_record"\(\) RETURNS trigger LANGUAGE plpgsql(?: SET search_path = [\w, ]+)? (AS \$fn\$[^]*?\$fn\$)/.exec(text)[1];
  assert.equal(trigger(schema), trigger(migration));
});

test('the service loads the gRPC contract that its .proto file shows', () => {
  const files = generated('entity Item { name String, price BigDecimal, count Integer }\nentity Shelf { code String }\nrelationship ManyToOne { Item{shelf(code)} to Shelf }', 'api: { grpc: true }\n');
  const file = JSON.parse(files['apps/api/internal/contract/grpc.generated.json']);
  const proto = files['packages/contracts/proto/api.generated.proto'];
  const short = name => name.replace(`.${file.package}.`, '');
  const scalar = { TYPE_STRING: 'string', TYPE_INT32: 'int32', TYPE_INT64: 'int64', TYPE_DOUBLE: 'double', TYPE_BOOL: 'bool' };
  const messages = file.messageType.map(m => `message ${m.name} {\n${m.field.map(f => `  ${f.label === 'LABEL_REPEATED' ? 'repeated ' : f.proto3Optional ? 'optional ' : ''}${scalar[f.type] ?? short(f.typeName)} ${f.name} = ${f.number};\n`).join('')}}\n`);
  const methods = file.service[0].method.map(m => `  rpc ${m.name}(${short(m.inputType)}) returns (${short(m.outputType)});\n`);
  assert.equal(proto.slice(proto.indexOf('package ')), `package ${file.package};\n\nservice ${file.service[0].name} {\n${methods.join('')}}\n\n${messages.join('\n')}`);
  assert.deepEqual([...files['apps/api/internal/app/grpc.generated.go'].matchAll(/"(\w+)": +"\//g)].map(x => x[1]), file.service[0].method.map(m => m.name));
  assert.equal(generated('entity A { name String }')['apps/api/internal/app/grpc.generated.go'], undefined);
});

test('the service answers GraphQL with the schema that its documentation shows, and only where a project asks for it', () => {
  const files = generated('/** Written "by" people. */ entity Item { name String, count Integer }', 'api: { graphql: true }\n');
  const schema = files['apps/api/internal/contract/graphql.generated.graphql'];
  assert.match(schema, /^ {2}item\(id: ID!\): Item\n {2}items\(page: Int, size: Int, sort: String\): ItemPage!$/m);
  assert.ok(files['docs/api/graphql.generated.md'].includes(schema.slice(schema.indexOf('"""')).trim()));
  assert.match(files['apps/api/internal/app/app.generated.go'], /GraphQL: +true,[^]*GraphQL: +questions,/);
  assert.match(files['apps/api/internal/security/policies.generated.go'], /"graphql:query"/);
  assert.match(errorsOf('entity Reference { name String }', 'api: { graphql: true }\n').join('\n'), /Reference: the name is taken in the GraphQL schema/);
  const without = generated('entity Item { name String }');
  assert.deepEqual(Object.keys(without).filter(p => /graphql/.test(p) && !/internal\/platform|conformance/.test(p)), []);
  assert.doesNotMatch(without['apps/api/internal/app/app.generated.go'], /GraphQL/);
});

test('the service sends the instructions that every language sends, and holds the client of its own provider only', () => {
  const schema = '/** What we sell. */ entity Item { name String, /** Before `tax`. */ price BigDecimal }\nentity Shelf { code String }';
  const claude = generated(schema, 'ai: { provider: anthropic }\n');
  const nest = Object.fromEntries(generateNest(ok('m.jdl', schema), { ...config('ai: { provider: anthropic }\n'), backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options).files.map(f => [f.path, f.content]));
  const between = (text, start) => text.slice(text.indexOf(start) + start.length).split('`')[0];
  assert.equal(between(claude['apps/api/internal/contract/ask.generated.go'], 'const AskInstructions = `'), between(nest['apps/api/src/ask/ask.plan.generated.ts'], 'export const INSTRUCTIONS = `'));
  const app = claude['apps/api/internal/app/ask.generated.go'];
  assert.match(app, /"Item": \{About: "What we sell\.", Fields: map\[string\]string\{"price": "Before `tax`\."\}\}/);
  assert.doesNotMatch(app, /"Shelf"/);
  assert.match(app, /platform\/ask\/claude"[^]*claude\.New\(settings\)/);
  assert.match(claude['apps/api/internal/app/app.generated.go'], /Ask: +config\.Claude,[^]*Ask: +plainQuestions,/);
  assert.match(claude['apps/api/internal/security/policies.generated.go'], /"ask:query"/);
  const own = generated(schema, 'ai: { provider: openai-compatible }\n')['apps/api/internal/app/ask.generated.go'];
  assert.match(own, /chat\.New\(settings\)/);
  assert.doesNotMatch(own, /claude/);
  assert.equal(generated(schema)['apps/api/internal/app/ask.generated.go'], undefined);
});

test('devices may keep the named entities only, and their role may ask what changed', () => {
  const schema = 'entity Item { name String }\nentity Secret { code String }';
  const files = generated(schema, 'offline: { entities: [Item] }\n');
  const code = name => files[Object.keys(files).find(p => p.endsWith(`/${name}.generated.go`))];
  assert.match(code('item'), /Offline: +"[0-9a-f]{12}"/);
  assert.doesNotMatch(code('secret'), /Offline/);
  assert.match(files['apps/api/internal/app/app.generated.go'], /Offline: +true/);
  assert.match(files['apps/api/internal/security/policies.generated.go'], /"sync:pull"/);
  for (const path of ['packages/contracts/src/sdk/offline.generated.ts', 'disaster-recovery/runbooks/offline-clients.md']) assert.ok(files[path], path);
  assert.match(files['apps/api/internal/database/migrations/0001-initial-schema.generated.sql'], /CREATE TRIGGER "sync_item"/);
  const without = generated(schema);
  assert.doesNotMatch(without['apps/api/internal/app/app.generated.go'] + without['apps/api/internal/security/policies.generated.go'], /Offline|sync:pull/);
});

test('the client of the cache is only in the program of a project that has a cache', () => {
  const app = extra => generated('entity A { name String }', extra)['apps/api/internal/app/app.generated.go'];
  assert.match(app('integrations: { cache: valkey }\n'), /config\.CacheDefaults\{Server: "valkey", Encrypted: true\}[^]*Cache: +redis\.New/);
  assert.doesNotMatch(app(''), /cache/i);
});

test('a full-stack service with its own sign-in has the account, the users and what operators need; others have less', () => {
  const files = extra => generated('entity Item { name String }', extra);
  const app = own => own['apps/api/internal/app/app.generated.go'];
  const paths = own => Object.keys(JSON.parse(own['apps/api/internal/contract/openapi.generated.json']).paths);
  const web = 'mode: fullstack\nfrontend: { framework: react }\n';
  const own = files(web);
  assert.match(app(own), /Identity:/);
  assert.match(app(own), /Account:/);
  assert.ok(['/api/account', '/api/auth/login', '/api/auth/refresh', '/api/auth/logout'].every(p => paths(own).includes(p)), paths(own).join(' '));
  const workflow = own['.github/workflows/ci.generated.yml'];
  assert.match(workflow, /apps\/api\/bin\/api users create "\$E2E_USERNAME" ROLE_ADMIN/);
  assert.match(own['README.md'], /apps\/api\/bin\/api users create/);
  for (const [path, text] of Object.entries(own).filter(([p]) => !p.startsWith('tests/conformance/'))) assert.doesNotMatch(text, /user:create|manage-users|test:keycloak/, path);

  const keycloak = files(`${web}auth: { mode: keycloak }\n`);
  assert.match(app(keycloak), /Account:/);
  assert.doesNotMatch(app(keycloak), /Identity:/, 'Keycloak keeps the users');
  assert.ok(!paths(keycloak).includes('/api/auth/login'));
  assert.doesNotMatch(keycloak['.github/workflows/ci.generated.yml'], /test:keycloak/, 'no call of a script that a Go project does not have');

  const api = files('');
  assert.doesNotMatch(app(api), /Identity:|Account:/);
});

test('only a project for AWS Lambda has its client in the program, and there it has no live status', () => {
  const files = extra => generated('entity A { name String }', extra);
  const lambda = files('deployment: { serverless: aws-lambda }\nsecurity: { secrets: { provider: aws-secrets-manager } }\n');
  assert.match(lambda['apps/api/internal/app/app.generated.go'], /Host: +awslambda\.Lambda\{\}/);
  assert.doesNotMatch(lambda['apps/api/internal/contract/openapi.generated.json'], /\/admin\/status/);
  const other = files('');
  assert.doesNotMatch(other['apps/api/internal/app/app.generated.go'], /awslambda|Host:/);
  assert.match(other['apps/api/internal/contract/openapi.generated.json'], /\/admin\/status/);
});

test('names that Go cannot hold are refused; keywords and clashing names are not a problem', () => {
  assert.match(errorsOf('entity Type { a String }\nentity TypeEntity { a String }\n').join('\n'), /same Go package/);
  assert.match(errorsOf('entity Descriptor { a String }').join('\n'), /taken in the generated Go code/);
  const files = generated('entity Type { func String required, range Integer, error TextBlob, nil Boolean }\nrelationship ManyToOne { Type{parent(func)} to Type }');
  assert.ok(Object.keys(files).some(p => /\/internal\/modules\/core\/\w+\/type\.generated\.go$/.test(p)));
});

test('patterns keep their JavaScript meaning in RE2, or are refused', () => {
  for (const source of ['^[A-Z0-9-]+$', '^[^@\\s]+@[^@\\s]+$', '^\\d{3}$', 'a|b']) assert.equal(go.goPattern(source).error, undefined, source);
  for (const source of ['^(?=.*\\d).+$', '^(?!x)', '(a)\\1', '(?<=a)b']) assert.ok(go.goPattern(source).error, source);
  assert.match(errorsOf('entity A { code String pattern(/^(?=.*\\d).+$/) }').join('\n'), /A\.code/);
});

test('text of the schema cannot leave its comment or string', () => {
  const files = generated('/** Ends here */\n/** one\n * func init() { panic("x") } */\nentity A {\n  /** two\n   * lines `x` */\n  name String pattern(/^"`[a-z]+$/)\n}');
  const path = Object.keys(files).find(p => p.endsWith('/a/a.generated.go'));
  for (const line of files[path].split('\n').filter(l => l.includes('panic(') || l.includes('lines `x`'))) assert.match(line, /^\s*\/\//);
  assert.ok(files[path].includes('"^\\"`[a-z]+'), 'the pattern is one quoted string');
});

test('security settings of the project reach the service', () => {
  const app = extra => generated('entity A { name String }', extra)['apps/api/internal/app/app.generated.go'];
  assert.match(app(''), /Offered:\s+true/);
  assert.match(app('auth: { mode: keycloak }\n'), /AuthKeycloak/);
  assert.match(app('auth: { mode: oidc }\n'), /AuthOIDC/);
  assert.doesNotMatch(app('security: { level: standard, acceptReducedSecurity: true, rateLimiting: false }\n'), /Offered:\s+true/);
  const docker = generated('entity A { name String }')['apps/api/Dockerfile.generated'];
  assert.match(docker, /^USER 65532:65532$/m);
  assert.match(docker, /distroless\/static-debian12:nonroot/);
});

test('the examples in your own files call functions that exist', () => {
  const files = generated('entity A { name String }');
  const known = new Set([...files['apps/api/internal/platform/problem/problem.go'].matchAll(/^func ([A-Z]\w*)\(/gm)].map(x => x[1]));
  const used = Object.entries(files).filter(([p]) => p.startsWith('apps/api/') && p.endsWith('.go') && !p.includes('/platform/'))
    .flatMap(([p, text]) => [...text.matchAll(/\bproblem\.([A-Z]\w*)\(/g)].map(x => [p, x[1]]));
  assert.ok(used.length > 0);
  for (const [path, name] of used) assert.ok(known.has(name), `${path}: problem.${name} does not exist`);
});

test('Go: files are described apart from fields, and only their projects get the S3 client', () => {
  const schema = 'entity Shop { name String required, logo ImageBlob maxbytes(1000), priceList Blob }';
  const [kept, inline] = ['integrations: { storage: s3 }\n', ''].map(config => generated(schema, config));
  const app = files => files['apps/api/internal/app/app.generated.go'];
  assert.match(app(kept), /Storage: +s3\.New/);
  assert.doesNotMatch(app(inline), /s3/);
  const shop = files => Object.entries(files).find(([path]) => /shop.*\.go$/.test(path) && !path.includes('platform'))[1];
  assert.match(shop(kept), /Files: \[\]record\.File\{[^]*Path: "logo"[^]*Image: true, MaxBytes: 1000[^]*Path: "price-list"[^]*MaxBytes: 10485760/);
  assert.doesNotMatch(shop(inline), /record\.File\{/);
  assert.ok(kept['disaster-recovery/runbooks/object-storage-recovery.md'].includes('api files'));
});

test('Go: a search looks through the texts that every reader may see, in the entities that ask for it', () => {
  const schema = '@Searchable\nentity Person { name String required, notes TextBlob, secret String, age Integer }\nentity Place { name String }';
  const files = generated(schema, 'integrations: { search: elasticsearch }\nsecurity: { policies: { Person: { fields: { secret: { read: [ROLE_ADMIN] } } } } }\n');
  const own = name => Object.entries(files).find(([path]) => path.endsWith(`/${name}.generated.go`) && path.includes('modules'))[1];
  assert.match(own('person'), /Search: +\[\]string\{"name", "notes"\}/);
  assert.doesNotMatch(own('place'), /Search:/);
  assert.match(files['disaster-recovery/search/reindex.generated.sh'], /^all=\(Person\)$/m);
  assert.doesNotMatch(files['package.json'], /-w apps\/api/, 'a Go service is no npm workspace');
});

test('tenants: the platform is out of reach of their administrators, and a service without tenants has none of it', () => {
  const schema = '@tenancy(global)\nentity Currency { code String }\nentity Order { note String }';
  const policies = generated(schema, 'tenancy: { mode: shared }\n')['apps/api/internal/security/policies.generated.go'];
  const [, own] = /Permissions: \[\]string\{([^}]*)\}/.exec(policies);
  assert.deepEqual(own.replaceAll('"', '').split(', ').sort(), ['currency:create', 'currency:delete', 'currency:update', 'platform:status', 'platform:tenants']);
  const files = generated('entity Order { note String }');
  assert.doesNotMatch(files['apps/api/internal/security/policies.generated.go'], /Platform|platform:/);
  assert.doesNotMatch(files['apps/api/internal/app/app.generated.go'], /MultiTenant/);
});

test('tenants: @Federated opens reads where tables are shared, and broadcasts wherever a unique field says which record is meant', () => {
  const schema = '@Federated\nentity Item { code String unique, name String }\nentity Shelf { code String unique }\n@Federated\nentity Note { text String }\nrelationship ManyToOne { Item{shelf(code)} to Shelf }';
  const files = mode => generated(schema, `tenancy: { mode: ${mode}, federation: true }\n`);
  const own = (all, name) => Object.entries(all).find(([path]) => path.endsWith(`/${name}.generated.go`) && path.includes('modules'))[1];
  const shared = files('shared');
  assert.match(own(shared, 'item'), /Federated: +true/);
  assert.match(own(shared, 'note'), /Federated: +true/);
  assert.doesNotMatch(own(shared, 'shelf'), /Federated/);
  assert.match(shared['apps/api/internal/app/app.generated.go'], /Broadcasts: \[\]broadcast\.Target\{\s*\{Entity: "Item", Matches: \[\]string\{"code"\}, Refused: \[\]string\{"shelfId"\}\},\s*\}/);
  const platform = all => /Permissions: \[\]string\{([^}]*)\}/.exec(all['apps/api/internal/security/policies.generated.go'])[1];
  assert.match(platform(shared), /"platform:federated", "platform:broadcast"/);
  assert.match(shared['apps/api/internal/database/migrations/0001-initial-schema.generated.sql'], /FOR SELECT USING \(current_setting\('app\.federated', true\) = 'on'/);
  assert.ok(shared['disaster-recovery/runbooks/broadcasts.md'].includes('/api/platform/broadcasts'));
  const hybrid = generated('@Federated\nentity Item { code String unique }', 'tenancy: { mode: hybrid, federation: true }\n');
  assert.doesNotMatch(own(hybrid, 'item'), /Federated/);
  assert.match(platform(hybrid), /"platform:broadcast"/);
  assert.doesNotMatch(platform(hybrid), /platform:federated/);
  const without = generated('entity Item { code String unique }', 'tenancy: { mode: shared }\n');
  assert.doesNotMatch(without['apps/api/internal/app/app.generated.go'], /roadcast/);
  assert.equal(without['disaster-recovery/runbooks/broadcasts.md'], undefined);
});

const CLINIC = '/** Of one visit. */ @Embed\nentity Vital { pulse Integer min(20) max(250) }\n@Document @SoftDelete\nentity Visit { note String required maxlength(40), clinicName String }\nentity Clinic { name String }\nrelationship OneToOne { Visit{vital} to Vital }\nrelationship ManyToOne { Visit{clinic} to Clinic }';
const MONGO = 'persistence: { document: mongodb }\n';

test('Go: a document is described with what is inside it, and only projects with documents get the MongoDB client', () => {
  const files = generated(CLINIC, `${MONGO}tenancy: { mode: shared }\n`);
  const visit = files['apps/api/internal/modules/core/documents/visit/visit.generated.go'];
  assert.match(visit, /func Descriptor\(\) \*document\.Entity/);
  assert.match(visit, /Name: "vital", Kind: document\.Object\},\s*Fields: \[\]document\.Field\{\s*\{Field: record\.Field\{Name: "pulse", Kind: record\.Integer, Min: "20", Max: "250"\}\}/);
  assert.match(visit, /\{Name: "clinic", Property: "clinicId", Target: "Clinic"\}/);
  assert.match(visit, /SoftDelete: +true/);
  assert.deepEqual(Object.keys(files).filter(p => /modules\/.*vital/.test(p)), [], 'an embedded entity has no records of its own');
  assert.doesNotMatch(files['apps/api/internal/database/migrations/0001-initial-schema.generated.sql'], /"visit"/, 'a document has no table');
  const app = own => own['apps/api/internal/app/app.generated.go'];
  assert.match(app(files), /Documents: document\.Definition\{\s*Contract: contract\.Documents,/);
  const without = generated('entity Item { name String }');
  assert.doesNotMatch(app(without), /document/i);
  assert.deepEqual(Object.keys(without).filter(p => /mongo|documents/.test(p) && !/internal\/platform|conformance/.test(p)), []);
});

test('Go: the collections are those of a NestJS service, so a project can change its language and keep its documents', () => {
  const { ir, config: cfg } = project('go-doc-store');
  const go = Object.fromEntries(generateGo(ir, cfg, options).files.map(f => [f.path, f.content]));
  const nest = Object.fromEntries(generateNest(ir, { ...cfg, backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options).files.map(f => [f.path, f.content]));
  const own = JSON.parse(go['apps/api/internal/contract/documents.generated.json']);
  const other = nest['apps/api/src/documents/collections.generated.ts'];
  for (const { name, validator } of own.collections) assert.ok(other.includes(`name: '${name}', validator: ${JSON.stringify(validator)}`), name);
  for (const path of ['infrastructure/docker/mongo-init.generated.js', 'disaster-recovery/mongodb/backup-mongodb.generated.sh', 'disaster-recovery/mongodb/restore-mongodb.generated.sh']) assert.equal(go[path], nest[path], path);
});

test('Go: the recovery of documents uses the program of the service', () => {
  const files = generated(CLINIC, `${MONGO}tenancy: { mode: shared }\n`);
  assert.match(files['disaster-recovery/mongodb/restore-tenant-documents.generated.sh'], /apps\/api\/bin\/api" documents restore "\$tenant" "\$side"/);
  assert.match(files['disaster-recovery/export/export-tenant.generated.sh'], /apps\/api\/bin\/api" documents export "\$tenant"/);
  assert.equal(files['disaster-recovery/mongodb/tenant-documents.generated.mjs'], undefined);
  assert.match(files['package.json'], /"test:documents": "npm run test:conformance documents"/);
});

test('Go: an entity never takes the name of a package that the generated code imports', () => {
  const imported = new Set();
  for (const name of FIXTURES) {
    const { ir, config: cfg } = project(name);
    for (const { path, content } of generateGo(ir, cfg, options).files) if (path.startsWith('apps/api/internal/app/')) for (const [, used] of content.matchAll(/internal\/platform\/(?:\w+\/)*(\w+)"/g)) imported.add(used);
  }
  assert.ok(imported.has('document') && imported.has('broadcast'));
  assert.deepEqual([...imported].filter(name => nest.goPackage(name) === name), []);
  const files = generated('@Document\nentity Document { name String }', MONGO);
  assert.ok(files['apps/api/internal/modules/core/documents/documententity/document.generated.go']);
});
