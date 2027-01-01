import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planEntityLayout, planEnumLayout, planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { java } from '../../packages/core/templates/dist/index.js';
import { generateJava } from '../../packages/generators/java/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const fixtures = new URL('../fixtures/generator/', import.meta.url);
const runtime = new URL('../../packages/generators/java/runtime/', import.meta.url);
const read = (path, root) => readFileSync(new URL(path, root), 'utf8');
const options = { generatorVersion: '0.0.0' };
const BACKEND = { language: 'java', framework: 'spring-boot', provider: 'native' };
const SHOP = 'apps/api/src/main/java/shop/api/';

function config(extra = '', name = 'shop') {
  const r = parseConfig(`configVersion: 1\nproject: { name: ${name} }\nbackend: { language: java, framework: spring-boot, provider: native }\n${extra}`, 'c.yaml');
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
function generated(schema, extra = '', name = 'shop') {
  const r = generateJava(ok('m.jdl', schema), config(extra, name), options);
  assert.ok(r.ok, r.errors?.join('\n'));
  return Object.fromEntries(r.files.map(f => [f.path, f.content]));
}
const errorsOf = (schema, extra = '') => generateJava(ok('m.jdl', schema), config(extra), options).errors ?? [];

for (const name of ['java-store', 'java-tenant-store', 'java-schema-store', 'java-db-store', 'java-hybrid-store', 'java-doc-store', 'java-kube-store', 'java-run-store']) test(`${name} output matches the golden file list and hashes`, () => {
  const goldenFile = new URL(`../fixtures/golden/java/${name}.files.json`, import.meta.url);
  const { ir, config: cfg } = project(name);
  const r = generateJava(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const actual = Object.fromEntries([...r.files].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
  if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
  const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
  for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
  assert.deepEqual(generateJava(ir, cfg, options).files, r.files, 'a second run is byte-identical');
});

for (const name of ['java-store', 'java-tenant-store', 'java-schema-store', 'java-db-store', 'java-hybrid-store', 'java-doc-store']) test(`${name} has the contract, the suites and the tables of the NestJS service`, () => {
  const { ir, config: cfg } = project(name);
  const files = r => Object.fromEntries(r.files.map(f => [f.path, f.content]));
  const own = files(generateJava(ir, cfg, options));
  const nest = files(generateNest(ir, { ...cfg, backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options));
  const shared = Object.keys(own).filter(p => p.startsWith('packages/contracts/openapi/') || p.startsWith('packages/contracts/src/') || p.startsWith('tests/conformance/'));
  assert.ok(shared.length > 20);
  const start = 'tests/conformance/model.generated.json';
  for (const path of shared.filter(p => p !== start)) assert.equal(own[path], nest[path], path);
  const withoutStart = text => { const model = JSON.parse(text); for (const command of ['start', 'provision', 'files']) delete model.service[command]; return model; };
  assert.deepEqual(withoutStart(own[start]), withoutStart(nest[start]), 'the suites expect the same of both services');
  // NestJS writes what runs for every tenant apart, so the same tables can stand in another order, or twice.
  const tables = text => [...new Set([...text.matchAll(/CREATE TABLE "(\w+)"/g)].map(x => x[1]))].sort();
  assert.deepEqual(tables(own['apps/api/src/main/resources/db/migrations/0001-initial-schema.generated.sql']), tables(nest['apps/api/src/database/migrations/0001-initial-schema.generated.ts']));
  assert.deepEqual(Object.keys(own).filter(p => p.startsWith('apps/api/') && p.endsWith('.ts')), [], 'no TypeScript in the service');
});

for (const [name, selected] of [
  ['java-store', { tenancy: 'single', cache: 'redis', search: true, graphql: true, ask: true, offline: true, messaging: 'nats', grpc: true, messagePack: true, accessRules: true, jobs: true, metering: true, tracing: true }],
  ['java-tenant-store', { tenancy: 'shared', cache: 'valkey', search: true, graphql: true, ask: true, offline: true, broadcast: true, messaging: 'mqtt', storage: true, grpc: true, messagePack: true, accessRules: true, jobs: true, metering: true, tracing: true }],
  ['java-schema-store', { tenancy: 'schema', messagePack: true, accessRules: true, jobs: true, metering: true }],
  ['java-db-store', { tenancy: 'database', messagePack: true, accessRules: true, jobs: true, metering: true }],
  ['java-hybrid-store', { tenancy: 'hybrid', broadcast: true, messagePack: true, accessRules: true, jobs: true, metering: true }],
  ['java-doc-store', { tenancy: 'shared', messaging: 'nats', documents: true, graphql: true, ask: true, grpc: true, search: true, kubernetes: true }],
  ['java-kube-store', { tenancy: 'single', cache: 'valkey', messaging: 'nats', grpc: true, tracing: true, kubernetes: true }],
  ['java-run-store', { tenancy: 'shared', cache: 'valkey', messaging: 'nats', storage: true, jobs: true, cloudRun: true }],
]) test(`${name} holds exactly the files that the layout plans`, () => {
  const { ir, config: cfg } = project(name);
  const { files } = generateJava(ir, cfg, options);
  const root = `${name.replaceAll('-', '')}/api`;
  const selection = { mode: 'api', backend: BACKEND, ...selected, javaPackage: root };
  const planned = planProjectLayout(selection);
  const base = `apps/api/src/main/java/${root}/`;
  const unplanned = files.map(f => f.path).filter(p => /^(apps\/api|tests|disaster-recovery|infrastructure\/serverless)\//.test(p) && !p.startsWith(`${base}modules/`) && !p.startsWith(`${base}enums/`)
    && !planned.some(x => x.path === p || (x.path.endsWith('/') && p.startsWith(x.path))));
  assert.deepEqual(unplanned, []);
  const className = ir.entities.some(e => e.name === 'ProductOrder') ? 'ProductOrder' : 'Clinic';
  const entity = planEntityLayout('core', className === 'Clinic' ? 'clinic' : 'product-order', selection, { className }).filter(x => x.path.startsWith('apps/api/'));
  const folder = `${base}modules/core/${className.toLowerCase()}/`;
  assert.deepEqual(entity, [
    { path: `${folder}${className}.java`, ownership: 'generated' },
    { path: `${folder}${className}Description.java`, ownership: 'generated' },
    { path: `${folder}${className}Rules.java`, ownership: 'custom' },
  ]);
  for (const { path, ownership } of entity) assert.equal(files.find(f => f.path === path)?.ownership, ownership, path);
  assert.ok(planEnumLayout('core', 'order-status', selection, { className: 'OrderStatus' }).some(x => x.path === `${base}enums/OrderStatus.java`));
  for (const f of files) assert.ok(!f.path.split('/').includes('..') && !f.path.startsWith('/'), f.path);
});

test('the first line of each Java file says whose it is', () => {
  const { ir, config: cfg } = project('java-store');
  for (const f of generateJava(ir, cfg, options).files.filter(x => x.path.endsWith('.java'))) {
    assert.match(f.content, f.ownership === 'custom' ? /^\/\/ Scaffolded once by StackFoundry\. This file is yours/ : /^\/\/ Code generated by StackFoundry\. DO NOT EDIT\.\n/, f.path);
  }
});

test('the runtime arrives complete, with its tests, in the packages of the project', () => {
  const files = generated('entity A { name String }');
  const sources = readdirSync(new URL('src/', runtime), { recursive: true }).filter(p => p.endsWith('.java'));
  assert.ok(sources.some(p => p.endsWith('Test.java')));
  const optional = path => /messaging\/(nats|mqtt)\/|\/BrokerContract\.java$|platform\/(rpc|reference)\/|tracing\/otlp\/|cache\/redis\/|storage\/s3\/|platform\/(graphql|ask|document)\//.test(path); // only a project with events, gRPC, references between services, tracing, a cache, a bucket, GraphQL, questions in plain language or documents has them
  for (const path of sources) assert.equal(`apps/api/src/${path.replace('stackfoundry/api', 'shop/api')}` in files, !optional(path), path);
  assert.match(files['apps/api/pom.xml'], /<groupId>shop<\/groupId>/);
  assert.match(files['apps/api/pom.xml'], /<start-class>shop\.api\.Application<\/start-class>/);
  assert.deepEqual(Object.entries(files).filter(([p, text]) => p.startsWith('apps/api/') && /stackfoundry[./]api/.test(p + text)).map(([p]) => p), []);
  assert.deepEqual(Object.keys(files).filter(p => p.includes('/target/')), []);
});

test('a project whose name Java keeps for itself gets a package of another name', () => {
  assert.ok(generated('entity A { name String }', '', 'new')['apps/api/src/main/java/newservice/api/Application.java']);
  assert.ok(generated('entity A { name String }', '', 'java')['apps/api/src/main/java/javaservice/api/Application.java']);
  assert.ok(generated('entity A { name String }', '', 'my-shop')['apps/api/src/main/java/myshop/api/Application.java']);
});

test('an entity is a class with getters, and with setters for what your rules may change', () => {
  const files = generated('/** What we sell. */\nentity Item { name String required, count Integer, price BigDecimal, day LocalDate, tags TextBlob }\nenum Size { SMALL, LARGE }\nentity Box { size Size }\nrelationship ManyToOne { Item{box} to Box }');
  const item = files[`${SHOP}modules/core/item/Item.java`];
  assert.match(item, /\/\*\* What we sell\. \*\/\npublic final class Item \{/);
  assert.match(item, /private BigDecimal price;/);
  assert.match(item, /public LocalDate getDay\(\) \{\n {8}return day;/);
  assert.match(item, /public void setBoxId\(UUID boxId\)/);
  assert.match(item, /public UUID getId\(\)/);
  assert.doesNotMatch(item, /setId\(/);
  assert.match(item, /record\.price = values\.get\("price", BigDecimal\.class\);/);
  assert.match(item, /values\.set\("boxId", boxId\);/);
  assert.match(files[`${SHOP}modules/core/box/Box.java`], /import shop\.api\.enums\.Size;/);
  assert.match(files[`${SHOP}modules/core/item/ItemRules.java`], /class ItemRules implements Rules<Item>/);
});

test('a personal text without a length of its own is replaced by one that fits its column', () => {
  const store = project('java-store');
  const files = Object.fromEntries(generateJava(store.ir, store.config, options).files.map(f => [f.path, f.content]));
  assert.match(files['apps/api/src/main/java/javastore/api/modules/core/customer/CustomerDescription.java'], /Personal\.replaced\("firstName", "", 255\)/);
});

test('names of the schema that Java uses too do not clash', () => {
  const files = generated('enum List { native, NEW }\nentity Field { class String, new String, kind List, id2 UUID }\nentity Values { a String }\nentity Package { a String }');
  const field = files[`${SHOP}modules/core/field/Field.java`];
  assert.match(field, /private String classValue;/);
  assert.match(field, /getClassValue\(\)/);
  assert.match(field, /values\.get\("new", String\.class\)/);
  assert.match(files[`${SHOP}modules/core/field/FieldDescription.java`], /shop\.api\.platform\.record\.Field\.of\(/);
  assert.match(files[`${SHOP}modules/core/values/Values.java`], /read\(shop\.api\.platform\.record\.Values values\)/);
  assert.ok(files[`${SHOP}modules/core/packageentity/Package.java`]);
  const list = files[`${SHOP}enums/List.java`];
  assert.match(list, /native_\("native"\)/);
  assert.match(list, /return stored;/, 'toString gives the stored name');
  assert.match(errorsOf('entity Double { a Integer }').join('\n'), /Double: the name is taken in Java/);
  assert.match(errorsOf('entity Package { a String }\nentity PackageEntity { a String }').join('\n'), /same Java package/);
});

test('what the Java backend does not offer yet is refused by name, never left out silently', () => {
  for (const [extra, name] of [
    ['deployment: { serverless: aws-lambda }\nsecurity: { secrets: { provider: aws-secrets-manager } }\n', 'deployment.serverless: aws-lambda'],
    ['mode: fullstack\nfrontend: { framework: react }\n', 'mode: fullstack'],
  ]) {
    const errors = errorsOf('entity A { name String }', extra);
    assert.ok(errors.some(e => e.startsWith(name)), `${name}: ${errors.join('\n')}`);
  }
});

test('MessagePack and access rules are there only when a project asks for them', () => {
  const schema = 'entity Order { note String }';
  const asked = generated(schema, 'api: { messagepack: true }\nsecurity: { accessRules: true }\n');
  assert.match(asked[`${SHOP}app/ServiceDefinition.java`], /\.messagePack\(true\)\n *\.accessRules\(true\)/);
  assert.match(asked[`${SHOP}security/AccessPolicies.java`], /\.permission\("admin:access-rules", "ROLE_ADMIN"\)[^]*\.manageRules\("admin:access-rules"\)/);
  assert.match(generated(schema, 'tenancy: { mode: shared }\nsecurity: { accessRules: true }\n')[`${SHOP}security/AccessPolicies.java`], /\.platform\([^)]*"platform:access-rules"[^)]*\)[^]*\.manageRules\("platform:access-rules"\)/);
  const plain = generated(schema);
  assert.doesNotMatch(plain[`${SHOP}app/ServiceDefinition.java`], /messagePack|accessRules/);
  assert.doesNotMatch(plain[`${SHOP}security/AccessPolicies.java`], /rules/i);
  assert.equal(plain['disaster-recovery/runbooks/access-rules.md'], undefined);
});

test('scheduled jobs: a place for your own, and a permission for those who run the service', () => {
  const schema = 'entity Order { note String }';
  const asked = generated(schema, 'jobs: true\n');
  assert.match(asked[`${SHOP}app/ServiceDefinition.java`], /\.jobs\(true\)/);
  assert.match(asked[`${SHOP}app/OwnJobs.java`], /class OwnJobs \{/);
  assert.doesNotMatch(asked[`${SHOP}app/OwnJobs.java`], /enant/);
  assert.match(asked[`${SHOP}security/AccessPolicies.java`], /\.permission\("admin:jobs", "ROLE_ADMIN"\)/);
  assert.match(asked['disaster-recovery/runbooks/scheduled-jobs.md'], /OwnJobs\.java/);
  const tenants = generated(schema, 'tenancy: { mode: shared }\njobs: true\n');
  assert.match(tenants[`${SHOP}app/OwnJobs.java`], /forEachTenant/);
  assert.match(tenants[`${SHOP}security/AccessPolicies.java`], /\.permission\("platform:jobs", "ROLE_PLATFORM_ADMIN"\)[^]*\.platform\([^)]*"platform:jobs"/);
  const plain = generated(schema);
  assert.doesNotMatch(plain[`${SHOP}app/ServiceDefinition.java`] + plain[`${SHOP}security/AccessPolicies.java`], /jobs/);
  assert.equal(plain[`${SHOP}app/OwnJobs.java`], undefined);
});

test('metering and tracing: reports for administrators, and the library of OpenTelemetry only where spans are sent', () => {
  const schema = 'entity Order { note String }';
  const libraries = files => [...files['apps/api/pom.xml'].matchAll(/<dependency>\n *<groupId>io\.opentelemetry<\/groupId>\n *<artifactId>([^<]+)</g)].map(x => x[1]);
  const collector = `${SHOP}platform/tracing/otlp/Collector.java`;
  const asked = generated(schema, 'observability: { metering: true, tracing: true }\n');
  assert.match(asked[`${SHOP}app/ServiceDefinition.java`], /\.metering\(true\)\n *\.tracing\(true\)[^]*\.tracing\(Collector::new\)/);
  assert.match(asked[`${SHOP}security/AccessPolicies.java`], /\.permission\("admin:usage", "ROLE_ADMIN"\)/);
  assert.deepEqual(libraries(asked), ['opentelemetry-sdk-trace', 'opentelemetry-exporter-otlp', 'opentelemetry-exporter-sender-jdk']);
  assert.ok(asked[collector]);
  const tenants = generated(schema, 'tenancy: { mode: shared }\nobservability: { metering: true }\n');
  assert.match(tenants[`${SHOP}security/AccessPolicies.java`], /\.permission\("admin:usage", "ROLE_ADMIN"\)[^]*\.permission\("platform:usage", "ROLE_PLATFORM_ADMIN"\)[^]*\.platform\([^)]*"platform:usage"/);
  for (const files of [tenants, generated(schema)]) {
    assert.doesNotMatch(files['apps/api/pom.xml'], /opentelemetry/);
    assert.equal(files[collector], undefined);
    assert.doesNotMatch(files[`${SHOP}app/ServiceDefinition.java`], /tracing|Collector/);
  }
  assert.doesNotMatch(generated(schema)[`${SHOP}security/AccessPolicies.java`], /usage/);
});

test('the cache: its server, encrypted where the data at rest is, and the library only where a project has one', () => {
  const schema = 'entity Order { note String }';
  const files = (cache, more = '') => generated(schema, `${cache ? `integrations: { cache: ${cache} }\n` : ''}${more}`);
  const definition = `${SHOP}app/ServiceDefinition.java`;
  const connection = `${SHOP}platform/cache/redis/Redis.java`;
  const [redis, valkey, none] = [files('redis'), files('valkey'), files()];
  assert.match(redis[definition], /\.cache\(CacheKind\.REDIS, true\)[^]*\.cache\(Redis::new\)/);
  assert.match(valkey[definition], /\.cache\(CacheKind\.VALKEY, true\)[^]*\.cache\(Redis::new\)/);
  assert.match(files('redis', 'security: { level: standard, acceptReducedSecurity: true, encryptionAtRest: false }\n')[definition], /\.cache\(CacheKind\.REDIS, false\)/);
  assert.match(redis['apps/api/pom.xml'], /<artifactId>jedis</);
  assert.ok(redis[connection]);
  assert.doesNotMatch(none['apps/api/pom.xml'], /jedis/);
  assert.equal(none[connection], undefined);
  assert.ok(none[`${SHOP}platform/cache/Cache.java`], 'the platform itself does not change');
  assert.doesNotMatch(none[definition], /cache|Redis/i);
});

test('files are described apart from fields, and only a project with a bucket gets its client', () => {
  const schema = 'entity Shop { name String required, logo ImageBlob maxbytes(1000), priceList Blob }';
  const policies = 'security: { policies: { Shop: { fields: { logo: { read: [ROLE_X, ROLE_Y], write: [ROLE_Y] } } } } }\n';
  const [kept, inline] = ['integrations: { storage: s3 }\n', ''].map(config => generated(schema, config + policies));
  const definition = `${SHOP}app/ServiceDefinition.java`;
  const description = `${SHOP}modules/core/shop/ShopDescription.java`;
  const client = `${SHOP}platform/storage/s3/S3.java`;
  assert.match(kept[definition], /\.storage\(true\)[^]*\.storage\(S3::new\)/);
  assert.match(kept[description], /\.files\(\s*new FileField\("logo", "logo", "logo", true, 1000\),\s*new FileField\("priceList", "price-list", "price_list", false, 10485760\)\)/);
  assert.ok(kept[client]);
  assert.match(kept['apps/api/pom.xml'], /<awssdk\.version>[^]*<artifactId>s3<[^]*<artifactId>sts</);
  assert.match(kept['disaster-recovery/runbooks/object-storage-recovery.md'], /api\.jar files/);
  // An object has one address, so its type needs no policy of its own.
  assert.match(kept[`${SHOP}security/AccessPolicies.java`], /\.readField\("shop", "logo", "ROLE_X", "ROLE_Y"\)\n *\.writeField\("shop", "logo", "ROLE_Y"\)/);
  assert.doesNotMatch(kept[`${SHOP}security/AccessPolicies.java`], /logoContentType/);
  assert.match(inline[`${SHOP}security/AccessPolicies.java`], /logoContentType/);
  assert.doesNotMatch(inline[definition] + inline[description], /S3|FileField|\.files\(/);
  assert.doesNotMatch(inline['apps/api/pom.xml'], /awssdk/);
  assert.equal(inline[client], undefined);
  assert.ok(inline[`${SHOP}platform/storage/Files.java`], 'the platform itself does not change');
});

test('tenants: the platform is out of reach of their administrators, and a service without tenants has none of it', () => {
  const schema = '@tenancy(global)\nentity Currency { code String }\nentity Order { note String }';
  const files = generated(schema, 'tenancy: { mode: shared }\n');
  const policies = files[`${SHOP}security/AccessPolicies.java`];
  const [, own] = /\.platform\("ROLE_PLATFORM_ADMIN", ([^)]*)\)/.exec(policies);
  assert.deepEqual(own.replaceAll('"', '').split(', ').sort(), ['currency:create', 'currency:delete', 'currency:update', 'platform:status', 'platform:tenants']);
  assert.match(policies, /\.permission\("platform:tenants", "ROLE_PLATFORM_ADMIN"\)/);
  assert.match(files[`${SHOP}modules/core/currency/CurrencyDescription.java`], /\.global\(\)/);
  assert.doesNotMatch(files[`${SHOP}modules/core/order/OrderDescription.java`], /\.global\(\)/);
  assert.match(files[`${SHOP}app/ServiceDefinition.java`], /\.tenancy\(Tenancy\.SHARED_TABLES\)/);
  assert.match(generated(schema, 'tenancy: { mode: schema }\n')[`${SHOP}app/ServiceDefinition.java`], /\.tenancy\(Tenancy\.OWN_SCHEMAS\)/);
  assert.match(generated(schema, 'tenancy: { mode: database }\n')[`${SHOP}app/ServiceDefinition.java`], /\.tenancy\(Tenancy\.OWN_DATABASES\)/);
  const without = generated('entity Order { note String }');
  assert.doesNotMatch(without[`${SHOP}security/AccessPolicies.java`], /platform\(|platform:/);
  assert.doesNotMatch(without[`${SHOP}app/ServiceDefinition.java`], /enancy/);
});

test('an entity that is open across tenants says so, and a broadcast knows its unique fields and what it may not have', () => {
  const schema = '@Federated\nentity Item { code String unique }\nentity Shelf { name String }\nrelationship ManyToOne { Item{shelf} to Shelf }';
  const files = mode => generated(schema, `tenancy: { mode: ${mode}, federation: true }\n`);
  const shared = files('shared');
  const definition = `${SHOP}app/ServiceDefinition.java`;
  const open = files => Object.keys(files).filter(path => path.includes('/modules/') && /^\s+\.federated\(\)$/m.test(files[path])).map(path => path.split('/').at(-1));
  assert.deepEqual(open(shared), ['ItemDescription.java']);
  assert.match(shared[definition], /\.broadcast\(true\)/);
  assert.match(shared[definition], /\.broadcasts\(\s*new Target\(Item\.class, List\.of\("code"\), List\.of\("shelfId"\)\)\)/);
  assert.match(shared[`${SHOP}security/AccessPolicies.java`], /"platform:federated", "ROLE_PLATFORM_ADMIN"[^]*"platform:broadcast", "ROLE_PLATFORM_ADMIN"/);
  assert.ok(shared['disaster-recovery/runbooks/broadcasts.md']);
  const apart = files('schema');
  assert.deepEqual(open(apart), [], 'records in other schemas are in no list across tenants');
  assert.match(apart[definition], /new Target\(Item\.class/);
  const without = generated('entity Item { code String unique }', 'tenancy: { mode: shared }\n');
  assert.doesNotMatch(without[definition], /broadcast|Target/);
  assert.equal(without['disaster-recovery/runbooks/broadcasts.md'], undefined);
});

test('a service has the connection and the library of its own broker, and your handlers and sagas', () => {
  const schema = 'entity Item { code String }';
  const files = broker => generated(schema, broker ? `integrations: { messaging: ${broker} }\n` : '');
  const connections = files => Object.keys(files).filter(path => /\/main\/.*Broker\.java$/.test(path)).map(path => path.split('/').at(-1)).sort();
  const libraries = files => [...files['apps/api/pom.xml'].matchAll(/<artifactId>(jnats|hivemq-mqtt-client)<|<(jnats|hivemq-mqtt-client)\.version>/g)].map(x => x[1] ?? x[2]);
  const [nats, mqtt, none] = [files('nats'), files('mqtt'), files()];
  assert.deepEqual(connections(nats), ['Broker.java', 'NatsBroker.java']);
  assert.deepEqual(connections(mqtt), ['Broker.java', 'MqttBroker.java']);
  assert.deepEqual(connections(none), ['Broker.java']);
  assert.deepEqual(libraries(nats), ['jnats', 'jnats']);
  assert.deepEqual(libraries(mqtt), ['hivemq-mqtt-client', 'hivemq-mqtt-client']);
  assert.deepEqual(libraries(none), []);
  assert.match(none['apps/api/pom.xml'], /<artifactId>re2j<[^]*<artifactId>prometheus-metrics-core</);
  assert.match(nats[`${SHOP}app/ServiceDefinition.java`], /\.messaging\(BrokerKind\.NATS\)[^]*\.messaging\(NatsBroker::new\)/);
  assert.match(mqtt[`${SHOP}app/ServiceDefinition.java`], /\.messaging\(BrokerKind\.MQTT\)[^]*\.messaging\(MqttBroker::new\)/);
  assert.match(nats[`${SHOP}security/AccessPolicies.java`], /\.permission\("events:read", "ROLE_/);
  assert.match(nats[`${SHOP}app/OwnEventHandlers.java`], /"sf\.other-project\.product\.>"/);
  assert.match(mqtt[`${SHOP}app/OwnEventHandlers.java`], /"sf\/other-project\/product\/#"/);
  assert.ok(nats[`${SHOP}app/OwnSagas.java`]);
  assert.doesNotMatch(none[`${SHOP}app/ServiceDefinition.java`] + none[`${SHOP}security/AccessPolicies.java`], /messaging|events:read/);
  assert.ok(!(`${SHOP}app/OwnSagas.java` in none));
});

test('gRPC: the service loads the contract that its .proto file shows, and others have none of it', () => {
  const schema = 'entity Item { name String, price BigDecimal, count Integer }\nentity Shelf { code String }\nrelationship ManyToOne { Item{shelf(code)} to Shelf }';
  const files = generated(schema, 'api: { grpc: true }\n');
  const { service: [service], messageType } = JSON.parse(files['apps/api/src/main/resources/contract/grpc.generated.json']);
  const proto = files['packages/contracts/proto/api.generated.proto'];
  for (const { name } of messageType) assert.match(proto, new RegExp(`message ${name} \\{`));
  for (const { name } of service.method) assert.match(proto, new RegExp(`rpc ${name}\\(`));
  const methods = files[`${SHOP}app/RemoteMethods.java`];
  assert.deepEqual([...methods.matchAll(/entry\("(\w+)", "\//g)].map(x => x[1]), service.method.map(m => m.name));
  assert.match(methods, /entry\("GetItem", "\/items\/:id"\)/);
  assert.match(files[`${SHOP}app/ServiceDefinition.java`], /\.grpc\(true\)[^]*\.grpc\(api -> new Rpc\(Contract\.ofProgram\(RemoteMethods\.routes\(\)\), api\)\)/);
  assert.ok(files[`${SHOP}platform/rpc/Rpc.java`]);
  const libraries = text => [...text.matchAll(/<artifactId>(grpc-\w+|protobuf-[\w-]+)</g)].map(x => x[1]);
  assert.deepEqual(libraries(files['apps/api/pom.xml']), ['grpc-netty', 'grpc-protobuf', 'grpc-services', 'protobuf-java-util']);
  assert.match(files['apps/api/Dockerfile.generated'], /^EXPOSE 3000$/m);
  const without = generated(schema);
  assert.deepEqual(libraries(without['apps/api/pom.xml']), []);
  assert.deepEqual(Object.keys(without).filter(path => /grpc|\/rpc\/|\.proto$|RemoteMethods/.test(path) && !path.startsWith('tests/conformance/')), []);
  assert.doesNotMatch(without[`${SHOP}app/ServiceDefinition.java`], /grpc/);
});

test('only a service whose tenants move knows their tables, those that others point at first', () => {
  const schema = 'entity Line { note String }\nentity Order { note String }\nrelationship ManyToOne { Line{order required} to Order }';
  const definition = (text, mode) => generated(text, `tenancy: { mode: ${mode} }\n`)[`${SHOP}app/ServiceDefinition.java`];
  assert.match(definition(schema, 'hybrid'), /\.tenancy\(Tenancy\.SOME_OWN_DATABASES\)\s+\.tenantTables\(\s*"order",\s*"line"\)/);
  assert.doesNotMatch(definition(schema, 'database'), /tenantTables/);
  assert.doesNotMatch(definition('entity A { a String }\nentity B { b String }\nrelationship ManyToOne { A{b} to B }\nrelationship ManyToOne { B{a} to A }', 'hybrid'), /tenantTables/, 'tables in a circle have no order');
});

test('the tenant suites start the program with its launcher', () => {
  const files = generated('entity Order { note String }', 'tenancy: { mode: shared }\n');
  assert.match(files['tests/generated/support/service-database.ts'], /execFileSync\('java', \['-jar', program, 'migrate'\]/);
  assert.match(files['tests/generated/tenancy/row-level-security.test.ts'], /spawnSync\('java', \['-jar', program\]/);
  assert.match(generated('entity Order { note String }', 'tenancy: { mode: hybrid }\n')['tests/generated/tenancy/tenant-placement.test.ts'], /spawn\('java', \['-jar', program, 'tenants', 'move', tenant, 'dedicated'\]/);
});

test('patterns without a meaning in RE2 are refused, and the others keep theirs', () => {
  assert.match(errorsOf('entity A { code String pattern(/^(?=.*\\d).+$/) }').join('\n'), /A\.code/);
  assert.match(generated('entity A { code String pattern(/^\\s"\\d{3}$/) }')[`${SHOP}modules/core/a/ADescription.java`], /\.pattern\("\^\[\\\\t[^\n]*\]\\"\\\\d\{3\}\$"\)/);
});

test('text of the schema cannot leave its comment or string', () => {
  assert.equal(java.comment('ends */ here \\u002a/ <b> {@link X}'), 'ends *&#47; here &#92;u002a/ &lt;b&gt; {&#64;link X}');
  assert.equal(java.str('a"b\\u0041\n\u2028'), '"a\\"b\\\\u0041\\n\u2028"');
  const files = generated('/** one\n * static { System.exit(1); } \\u002a/ int x; */\nentity A {\n  /** two\n   * lines */\n  name String\n}');
  const lines = files[`${SHOP}modules/core/a/A.java`].split('\n').filter(l => l.includes('System.exit'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\/\*\* .*&#92;u002a\/ int x;.* \*\/$/);
});

test('security settings of the project reach the service', () => {
  const app = extra => generated('entity A { name String }', extra)[`${SHOP}app/ServiceDefinition.java`];
  assert.match(app(''), /\.rateLimit\(\d+, true\)/);
  assert.match(app('auth: { mode: keycloak }\n'), /AuthMode\.KEYCLOAK/);
  assert.match(app('auth: { mode: oidc }\n'), /AuthMode\.OIDC/);
  assert.doesNotMatch(app('security: { level: standard, acceptReducedSecurity: true, rateLimiting: false }\n'), /rateLimit/);
  const policies = generated('entity A { name String }', 'security: { policies: { A: { read: [ROLE_X], rows: owner, fields: { name: { read: [ROLE_Y] } } } } }\n')[`${SHOP}security/AccessPolicies.java`];
  assert.match(policies, /\.permission\("a:read", "ROLE_X"\)/);
  assert.match(policies, /\.ownRows\("a"/);
  assert.match(policies, /\.readField\("a", "name", "ROLE_Y"\)/);
  const docker = generated('entity A { name String }')['apps/api/Dockerfile.generated'];
  assert.match(docker, /^USER 65532:65532$/m);
  assert.match(docker, /distroless\/java21-debian12:nonroot/);
});

test('a search looks through the texts that every reader may see, in the entities that ask for it', () => {
  const schema = '@Searchable @SoftDelete\nentity Person { name String required, notes TextBlob, secret String, age Integer }\nentity Place { name String }';
  const files = generated(schema, 'integrations: { search: elasticsearch }\nsecurity: { policies: { Person: { fields: { secret: { read: [ROLE_ADMIN] } } } } }\n');
  assert.match(files[`${SHOP}app/ServiceDefinition.java`], /\.search\(true\)/);
  assert.match(files[`${SHOP}modules/core/person/PersonDescription.java`], /\.search\("name", "notes"\)/);
  assert.doesNotMatch(files[`${SHOP}modules/core/place/PlaceDescription.java`], /\.search\(/);
  assert.match(files['disaster-recovery/search/reindex.generated.sh'], /^all=\(Person\)$/m);
  assert.ok(files['disaster-recovery/runbooks/search-recovery.md']);
  assert.doesNotMatch(generated(schema.replace('@Searchable ', ''))[`${SHOP}app/ServiceDefinition.java`], /\.search\(/);
});

test('GraphQL is a schema and a library, in a project that asks for it', () => {
  const schema = '/** Who buys. */\nentity Person { name String required }';
  const [files, without] = ['api: { graphql: true }\n', ''].map(config => generated(schema, config));
  const definition = files[`${SHOP}app/ServiceDefinition.java`];
  assert.match(definition, /\.graphql\(true\)[^]*\.graphql\(Graphql::route\)/);
  assert.match(files['apps/api/src/main/resources/contract/graphql.generated.graphql'], /^# [^]*type Person \{[^]*\(page: Int, size: Int, sort: String\): PersonPage!/);
  assert.ok(Object.values(files).some(text => text.includes('"graphql:query"')), 'a policy says who may ask');
  assert.match(files['apps/api/pom.xml'], /<graphql-java\.version>[^]*<artifactId>graphql-java</);
  assert.ok(files['docs/api/graphql.generated.md']);
  assert.doesNotMatch(without['apps/api/pom.xml'], /graphql/);
  assert.deepEqual(Object.keys(without).filter(p => /graphql/i.test(p) && !p.startsWith('tests/conformance/')), []);
});

test('the service sends the instructions that every language sends, and holds the client of its own provider only', () => {
  const schema = '/** What we sell. */ entity Item { name String, /** Before "tax". */ price BigDecimal }\nentity Shelf { code String }';
  const claude = generated(schema, 'ai: { provider: anthropic }\n');
  const questions = claude[`${SHOP}app/PlainQuestions.java`];
  const sent = questions.split('"""\n')[1].split('"""')[0].replace(/^ {8}/gm, '');
  const nest = Object.fromEntries(generateNest(ok('m.jdl', schema), { ...config('ai: { provider: anthropic }\n'), backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options).files.map(f => [f.path, f.content]));
  assert.equal(sent, nest['apps/api/src/ask/ask.plan.generated.ts'].split('export const INSTRUCTIONS = `')[1].split('`')[0]);
  assert.match(questions, /new Words\(INSTRUCTIONS\)\n +\.about\("Item", "What we sell\."\)\n +\.about\("Item", "price", "Before \\"tax\\"\."\);/);
  assert.match(questions, /settings\.ready\(\) \? new Claude\(settings\) : null/);
  assert.match(claude[`${SHOP}app/ServiceDefinition.java`], /\.ask\(AskProvider\.ANTHROPIC\)[^]*\.ask\(PlainQuestions::route\)/);
  assert.match(claude[`${SHOP}security/AccessPolicies.java`], /"ask:query"/);
  assert.match(claude['apps/api/pom.xml'], /<anthropic-java\.version>[^]*<artifactId>anthropic-java</);
  const clients = files => Object.keys(files).filter(p => /platform\/ask\/(claude|chat)\/[A-Za-z]+(?<!Test)\.java$/.test(p)).map(p => p.split('/').at(-1)).sort();
  assert.deepEqual(clients(claude), ['Bounded.java', 'Claude.java']);
  const own = generated(schema, 'ai: { provider: openai-compatible }\n');
  assert.match(own[`${SHOP}app/PlainQuestions.java`], /new Completions\(settings\)/);
  assert.match(own[`${SHOP}app/ServiceDefinition.java`], /AskProvider\.OPENAI_COMPATIBLE/);
  assert.deepEqual(clients(own), ['Completions.java']);
  assert.doesNotMatch(own['apps/api/pom.xml'], /anthropic/);
  const without = generated(schema);
  assert.equal(without[`${SHOP}app/PlainQuestions.java`], undefined);
  assert.deepEqual(clients(without), []);
});

test('devices may keep the named entities only, and their role may ask what changed', () => {
  const schema = 'entity Item { name String }\nentity Secret { code String }';
  const files = generated(schema, 'offline: { entities: [Item] }\n');
  const code = (name, of = files) => of[Object.keys(of).find(p => p.endsWith(`/${name}.java`))];
  assert.match(code('ItemDescription'), /\.offline\("[0-9a-f]{12}"\)/);
  assert.doesNotMatch(code('SecretDescription'), /offline/);
  assert.match(code('ServiceDefinition'), /\.offline\(true\)/);
  assert.match(code('AccessPolicies'), /\.permission\("sync:pull", "ROLE_/);
  for (const path of ['packages/contracts/src/sdk/offline.generated.ts', 'disaster-recovery/runbooks/offline-clients.md']) assert.ok(files[path], path);
  const without = generated(schema);
  assert.doesNotMatch(code('ServiceDefinition', without) + code('AccessPolicies', without) + code('ItemDescription', without), /offline|sync:pull/);
});

test('the sync tests of the runtime use the tables and the trigger that the generated migrations make', () => {
  const plain = text => text.replaceAll('"', '').replace(/\s+/g, ' ');
  const files = generated('entity A { name String }', 'tenancy: { mode: shared }\noffline: { entities: all }\n');
  const migration = plain(files['apps/api/src/main/resources/db/migrations/0001-initial-schema.generated.sql']);
  const schema = plain(read('src/test/java/stackfoundry/api/platform/offline/SyncTest.java', runtime));
  for (const name of ['sync_change', 'sync_state']) {
    const table = text => new RegExp(`CREATE TABLE ${name} \\( ?(.*?) ?\\);`).exec(text)[1];
    assert.equal(table(schema), table(migration), name);
  }
  const trigger = text => /FUNCTION sync_record\(\) .*?(AS \$fn\$.*?\$fn\$);/.exec(text)[1];
  assert.equal(trigger(schema), trigger(migration));
});

const CLINIC = '/** Of one visit. */ @Embed\nentity Vital { pulse Integer min(20) max(250) }\n@Document @SoftDelete\nentity Visit { note String required maxlength(40), clinicName String }\nentity Clinic { name String }\nrelationship OneToOne { Visit{vital} to Vital }\nrelationship ManyToOne { Visit{clinic} to Clinic }';
const MONGO = 'persistence: { document: mongodb }\n';

test('a document is described with what is inside it, and only projects with documents get the MongoDB client', () => {
  const files = generated(CLINIC, `${MONGO}tenancy: { mode: shared }\n`);
  const visit = files[`${SHOP}modules/core/documents/visit/VisitDescription.java`];
  assert.match(visit, /new DocumentEntity\("Visit", "visit", "visits", "visit"\)/);
  assert.match(visit, /DocumentField\.object\(\s*"vital",\s*DocumentField\.of\(Field\.of\(FieldKind\.INTEGER, "pulse"\)\.least\("20"\)\.most\("250"\)\)\)/);
  assert.match(visit, /new DocumentReference\("clinic", "clinicId", "Clinic", false\)/);
  assert.match(visit, /\.softDelete\(\)/);
  assert.deepEqual(Object.keys(files).filter(p => /modules\/.*vital/i.test(p)), [], 'an embedded entity has no records of its own');
  assert.doesNotMatch(files['apps/api/src/main/resources/db/migrations/0001-initial-schema.generated.sql'], /"visit"/, 'a document has no table');
  assert.match(files[`${SHOP}app/ServiceDefinition.java`], /\.documents\(new DocumentDefinition\(\s*VisitDescription\.entity\(\)\)\)/);
  assert.match(files[`${SHOP}security/AccessPolicies.java`], /"visit:/, 'the policies of documents count too');
  assert.match(files['apps/api/pom.xml'], /mongodb-driver-sync/);
  const without = generated('entity Item { name String }');
  assert.doesNotMatch(without[`${SHOP}app/ServiceDefinition.java`], /document/i);
  assert.doesNotMatch(without['apps/api/pom.xml'], /mongodb/);
  assert.deepEqual(Object.keys(without).filter(p => /mongo|documents|platform\/document\//.test(p) && !/conformance/.test(p)), []);
});

test('the collections are those of a NestJS service, so a project can change its language and keep its documents', () => {
  const { ir, config: cfg } = project('java-doc-store');
  const files = r => Object.fromEntries(r.files.map(f => [f.path, f.content]));
  const own = files(generateJava(ir, cfg, options));
  const nest = files(generateNest(ir, { ...cfg, backend: { language: 'nodejs', framework: 'nestjs', provider: 'native' } }, options));
  const collections = JSON.parse(own['apps/api/src/main/resources/contract/documents.generated.json']).collections;
  assert.ok(collections.length > 1);
  for (const { name, validator } of collections) assert.ok(nest['apps/api/src/documents/collections.generated.ts'].includes(`name: '${name}', validator: ${JSON.stringify(validator)}`), name);
  for (const path of ['infrastructure/docker/mongo-init.generated.js', 'disaster-recovery/mongodb/backup-mongodb.generated.sh', 'disaster-recovery/mongodb/restore-mongodb.generated.sh']) assert.equal(own[path], nest[path], path);
  assert.match(own['disaster-recovery/mongodb/restore-tenant-documents.generated.sh'], /api\.jar" documents restore "\$tenant" "\$side"/);
  assert.match(own['disaster-recovery/export/export-tenant.generated.sh'], /api\.jar" documents export "\$tenant"/);
});

test('names and patterns of documents that Java cannot have are refused', () => {
  const errors = schema => errorsOf(schema, MONGO).join('\n');
  assert.match(errors('@Document\nentity Double { a Integer }'), /Double: the name is taken in Java/);
  assert.match(errors('@Embed\nentity Code { text String pattern(/(a)\\1/) }\n@Document\nentity Parcel { name String }\nrelationship OneToOne { Parcel{code} to Code }'), /Parcel\.code\.text: the pattern .* does not work in a Java service/);
});
