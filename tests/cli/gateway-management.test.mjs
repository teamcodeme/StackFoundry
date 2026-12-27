// The managed gateway (ADR 0059): what gateway.management adds to a topology, what its catalog leaves out, and that the
// check of definitions at runtime agrees with the CLI's check of composition files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { run } from '../../packages/core/cli/dist/index.js';

const fixture = new URL('../fixtures/generator/micro-store/', import.meta.url);
const CONFIG = 'config/stackfoundry.config.yaml';
const generate = dir => run(['generate'], '0.0.0', { cwd: dir });
const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const readJson = (dir, path) => JSON.parse(read(dir, path));

/** Runs check(dir) on a copy of micro-store, changed by edits: { path: text => text }. */
async function project(edits, check) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-gateway-'));
  try {
    cpSync(fixture, dir, { recursive: true });
    for (const [path, edit] of Object.entries(edits)) writeFileSync(join(dir, path), edit(read(dir, path)));
    await check(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const generated = (edits, check) => project(edits, async dir => {
  const out = generate(dir);
  assert.equal(out.exitCode, 0, out.stderr);
  await check(dir);
});
const refused = (edits, message) => project(edits, dir => {
  const out = generate(dir);
  assert.notEqual(out.exitCode, 0);
  assert.match(out.stderr, message);
});

test('managed gateway: the composer gets its modules, store and recovery; regenerating changes nothing', () => generated({}, dir => {
  for (const m of ['index', 'http', 'live', 'router', 'definitions', 'copies', 'apis', 'clients', 'blocks', 'plans', 'usage', 'store', 'keycloak', 'migrate', 'console', 'discovery', 'services']) assert.ok(existsSync(join(dir, `apps/composer/src/management/${m}.generated.mjs`)), m);
  for (const script of ['infrastructure/docker/composer-db-init.generated.sh', 'disaster-recovery/gateway/backup/backup.generated.sh', 'disaster-recovery/gateway/restore/restore-database.generated.sh', 'disaster-recovery/gateway/drills/restore-drill.generated.sh']) {
    assert.ok(statSync(join(dir, script)).mode & 0o100, `${script} is executable`);
  }
  const drill = read(dir, 'disaster-recovery/gateway/drills/restore-drill.generated.sh');
  for (const table of ['gateway_api', 'gateway_block', 'gateway_client', 'gateway_plan', 'gateway_quota', 'gateway_usage', 'gateway_revision', 'gateway_service', 'gateway_state', 'audit_log', 'migrations']) assert.match(drill, new RegExp(`for t in .*\\b${table}\\b`), table);
  assert.match(read(dir, 'disaster-recovery/gateway/runbook.generated.md'), /RPO 1h, RTO 4h/);
  const pkg = readJson(dir, 'apps/composer/package.json');
  assert.match(pkg.dependencies.pg, /^\d+\.\d+\.\d+$/);
  assert.match(generate(dir).stdout, /Nothing changed\./);
}));

test('managed gateway: the store is reachable by the composer only, in Compose and on Kubernetes', () => generated({}, dir => {
  const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
  const service = name => compose.slice(compose.indexOf(`\n  ${name}:\n`) + 1).split(/\n(?= {2}\S|\S)/)[0];
  assert.doesNotMatch(service('composer-db'), /ports:|edge/);
  assert.match(service('composer-db'), /networks: \[gateway-store\]/);
  assert.match(service('composer'), /networks: \[edge, gateway-store\]/);
  assert.match(compose, /gateway-store:\n.*\n {4}internal: true/);
  // The composer runs with the role that cannot change the schema; only the migration has the owner's password.
  assert.match(service('composer'), /DATABASE_URL: postgres:\/\/app:/);
  assert.doesNotMatch(service('composer'), /OWNER/);
  assert.match(service('composer-migrate'), /DATABASE_URL: postgres:\/\/postgres:/);
  for (const name of ['composer', 'composer-db', 'composer-migrate']) for (const line of ['read_only: true', '- ALL', 'no-new-privileges:true']) assert.ok(service(name).includes(line), `${name}: ${line}`);
  for (const key of ['GATEWAY_DB_OWNER_PASSWORD', 'GATEWAY_DB_APP_PASSWORD', 'COMPOSER_ADMIN_CLIENT_SECRET']) assert.match(read(dir, '.env.example'), new RegExp(`^${key}=$`, 'm'));

  const nginx = read(dir, 'apps/gateway/nginx/gateway.generated.conf.template');
  assert.match(nginx, /location \^~ \/api\/gateway\/ \{\n {4}limit_req zone=api/);
  assert.match(nginx, /zone=open:10m rate=300r\/m;/);

  const values = read(dir, 'deploy/helm/micro-store/values.yaml');
  const composer = values.slice(values.indexOf('\n  composer:\n'), values.indexOf('\n  catalog-api:\n'));
  assert.match(composer, /migrateSecretName: composer-migrate-secrets/);
  assert.match(composer, /migrateCommand:\n\s+- node\n\s+- src\/management\/migrate\.generated\.mjs/);
  assert.match(composer, /TRUST_PROXY: "?2"?/);
  assert.match(read(dir, 'deploy/kind/cluster-loss-drill.generated.sh'), /DATABASES=".*composer:composer:single"/);
}));

test('managed gateway: the realm gives the composer the right to manage clients, and nothing else', () => generated({}, dir => {
  const realm = readJson(dir, 'infrastructure/keycloak/realm.generated.json');
  assert.ok(realm.roles.realm.some(r => r.name === 'gateway:admin'));
  const client = realm.clients.find(c => c.clientId === 'composer-admin');
  assert.equal(client.secret, '${COMPOSER_ADMIN_CLIENT_SECRET}');
  assert.equal(client.fullScopeAllowed, false);
  assert.deepEqual(realm.clientScopeMappings, { 'realm-management': [{ client: 'composer-admin', roles: ['manage-clients'] }] });
  const user = realm.users.find(u => u.serviceAccountClientId === 'composer-admin');
  assert.deepEqual([user.clientRoles, user.realmRoles], [{ 'realm-management': ['manage-clients'] }, undefined]);
  // No machine holds the admin role.
  assert.ok(realm.users.every(u => !(u.realmRoles ?? []).includes('gateway:admin')));
}));

test('managed gateway: people sign in to the admin screen with PKCE, and its tokens hold one role at most', () => generated({}, dir => {
  const realm = readJson(dir, 'infrastructure/keycloak/realm.generated.json');
  const client = realm.clients.find(c => c.clientId === 'gateway-console');
  assert.deepEqual([client.publicClient, client.secret, client.standardFlowEnabled, client.implicitFlowEnabled, client.directAccessGrantsEnabled, client.serviceAccountsEnabled, client.fullScopeAllowed], [true, undefined, true, false, false, false, false]);
  assert.equal(client.attributes['pkce.code.challenge.method'], 'S256');
  assert.deepEqual(client.redirectUris, ['${GATEWAY_PUBLIC_URL:http://localhost:8080}/gateway/']);
  assert.deepEqual(realm.scopeMappings.filter(m => m.client === 'gateway-console'), [{ client: 'gateway-console', roles: ['gateway:admin'] }]);
  assert.match(read(dir, 'apps/gateway/nginx/gateway.generated.conf.template'), /location \^~ \/gateway\/ \{/);
}));

test('managed gateway: the form of a combined API gives back every definition it can show, and declines the others', () => generated({}, async dir => {
  const { toDefinition, toForm } = await import(pathToFileURL(join(dir, 'apps/composer/src/console/model.generated.mjs')));
  const definition = {
    kind: 'composition', name: 'overview', path: '/products/{productId}/overview', exposure: 'authenticated',
    request: { path: { productId: { type: 'uuid' } }, query: { minimum: { type: 'integer', min: 1, default: 1 } } },
    steps: {
      product: { service: 'catalog', call: 'GET /api/products/{path.productId}' },
      orderLines: { service: 'orders', call: 'GET /api/order-lines', query: { 'productId.equals': '{path.productId}', 'quantity.gte': '{query.minimum}', size: 100 }, optional: true },
    },
    response: { product: { id: '{product.id}', title: '{product.name}' }, orderLinesCount: '{orderLines.total}', orderLines: { forEach: '{orderLines.items}', fields: { id: '{item.id}' } } },
  };
  const form = toForm(definition);
  assert.ok(form, 'the form shows it');
  assert.deepEqual(toDefinition(form, definition), definition);
  assert.equal(toForm({ ...definition, response: { nested: { deeper: { id: '{product.id}' } } } }), undefined, 'what the form cannot show is edited as text');
}));

test('managed gateway: the catalog leaves out excluded entities, owner-scoped ones and fields with a read policy', async () => {
  const catalog = dir => readJson(dir, 'apps/composer/src/catalog.generated.json').services;
  await generated({}, dir => {
    assert.deepEqual(Object.keys(catalog(dir).orders), ['order-lines'], 'PurchaseOrder is excluded in the fixture');
    const { category, sku } = catalog(dir).catalog.products.fields;
    assert.deepEqual(category, { filters: ['equals', 'in', 'specified'], sortable: false, parameter: 'categoryId' });
    assert.equal(sku.sortable, true);
    // What is not in the catalog, the composer's account may not read either.
    const policies = read(dir, 'services/orders/apps/api/src/security/policies/policies.generated.ts');
    assert.match(policies, /'order-line:read'.*service:order-line:read/);
    assert.doesNotMatch(policies, /service:purchase-order:read/);
  });
  const policies = '\n    OrderLine:\n      rows: owner\n    Product:\n      fields:\n        stock: { read: [ROLE_ADMIN] }\n';
  await generated({ [CONFIG]: s => s.replace('\n    Product:\n', policies) }, dir => {
    assert.equal(catalog(dir).orders, undefined);
    assert.deepEqual(Object.keys(catalog(dir).catalog.products.fields), ['id', 'sku', 'name', 'price', 'category']);
  });
});

const DISCOVERY = '  discover: [micro-store]\n  discoverableBy: [micro-store]\n';

test('service discovery: a service offers its catalog in the cluster, and only the named gateway may see and call it', () => generated({ [CONFIG]: s => s.replace(DISCOVERY, '  discover: [finance]\n  discoverableBy: [platform]\n') }, dir => {
  const { components, gatewayAccess, networkPolicy } = parse(read(dir, 'deploy/helm/micro-store/values.yaml'));
  assert.deepEqual(JSON.parse(components['catalog-api'].gatewayCatalog), readJson(dir, 'apps/composer/src/catalog.generated.json').services.catalog);
  assert.deepEqual(Object.keys(JSON.parse(components['orders-api'].gatewayCatalog)), ['order-lines'], 'gateway.exclude holds here too');
  assert.deepEqual(gatewayAccess, { namespaces: ['platform'] });
  assert.deepEqual(components.composer.discovery, { namespaces: ['finance'] });
  assert.deepEqual(networkPolicy.kubernetesApi.ports, [443, 6443]);
  assert.match(read(dir, 'deploy/helm/micro-store/values.yaml'), /composer-secrets: .*COMPOSER_DISCOVERY_CLIENT_SECRET/);
  // Listing Services is all the role allows.
  assert.match(read(dir, 'deploy/helm/micro-store/templates/gateway-access.yaml'), /resources: \[services\]\n {4}verbs: \[list\]\n---/);
  assert.doesNotMatch(read(dir, 'deploy/helm/micro-store/templates/gateway-access.yaml'), /ClusterRole/);

  const realm = readJson(dir, 'infrastructure/keycloak/realm.generated.json');
  const client = realm.clients.find(c => c.clientId === 'composer-discovery');
  assert.deepEqual([client.secret, client.fullScopeAllowed, client.standardFlowEnabled], ['${COMPOSER_DISCOVERY_CLIENT_SECRET}', false, false]);
  assert.ok(!realm.users.some(u => u.serviceAccountClientId === 'composer-discovery' && u.realmRoles?.length), 'it starts with no right');
  const script = 'infrastructure/keycloak/allow-gateway.generated.sh';
  assert.ok(statSync(join(dir, script)).mode & 0o100);
  assert.match(read(dir, script), /^allow catalog service:category:read service:product:read\nallow orders service:order-line:read$/m);
}));

test('service discovery: a project without a gateway of its own can offer services, and nothing is offered unasked', async () => {
  await generated({ [CONFIG]: s => s.replace('management: true', 'management: false').replace('  discover: [micro-store]\n', '') }, dir => {
    // The entity rule lives in the service: without it a token with the right role would still get 403.
    assert.match(read(dir, 'services/catalog/apps/api/src/security/policies/policies.generated.ts'), /'category:read'.*service:category:read/);
    assert.ok(parse(read(dir, 'deploy/helm/micro-store/values.yaml')).components['catalog-api'].gatewayCatalog);
  });
  await generated({ [CONFIG]: s => s.replace(DISCOVERY, '') }, dir => {
    const values = parse(read(dir, 'deploy/helm/micro-store/values.yaml'));
    assert.deepEqual([values.gatewayAccess, values.networkPolicy.kubernetesApi, values.components.composer.discovery, values.components['catalog-api'].gatewayCatalog], [undefined, undefined, undefined, undefined]);
    assert.ok(!existsSync(join(dir, 'infrastructure/keycloak/allow-gateway.generated.sh')));
    assert.ok(!readJson(dir, 'infrastructure/keycloak/realm.generated.json').clients.some(c => c.clientId === 'composer-discovery'));
  });
});

test('service discovery: refused where it cannot work', async () => {
  await refused({ [CONFIG]: s => s.replace('management: true', 'management: false') }, /gateway\.discover.*managed gateway/);
  await refused({ [CONFIG]: s => s.replace('kubernetes: true', 'kubernetes: false') }, /gateway\.discover.*Kubernetes/);
  await refused({ [CONFIG]: s => s.replace('discover: [micro-store]', 'discover: ["shop, *"]') }, /gateway\.discover.*namespace/);
  await refused({ [CONFIG]: s => s.replace('management: true', 'management: false').replace('  discover: [micro-store]\n', '').replace('  exclude: [PurchaseOrder]\n', ''), 'jdl/store.jdl': () => 'entity Product {\n  name String required\n}\n' }, /offers the services of a topology/);
});

test('managed gateway: works without composition files, and is refused where it cannot work', async () => {
  await project({}, dir => {
    rmSync(join(dir, 'compositions'), { recursive: true });
    const out = generate(dir);
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(read(dir, 'apps/gateway/nginx/gateway.generated.conf.template'), /location \^~ \/open\//);
    assert.match(read(dir, 'tests/generated/gateway/partial-failure.generated.sh'), /probe="\$URL\/api\/gateway\/apis"/);
  });
  await refused({ [CONFIG]: s => s.replace('mode: keycloak', 'mode: oidc') }, /gateway\.management.*Keycloak/);
  await refused({ [CONFIG]: s => s.replace('[PurchaseOrder]', '[Invoice]') }, /gateway\.exclude: there is no entity Invoice/);
  await refused({ 'jdl/store.jdl': () => 'entity Product {\n  name String required\n}\n' }, /manages the gateway of a topology/);
});

test('managed gateway: a definition passes at runtime exactly when the same composition file passes the CLI', () => generated({}, async dir => {
  const { compile } = await import(pathToFileURL(join(dir, 'apps/composer/src/management/definitions.generated.mjs')).href);
  const catalog = readJson(dir, 'apps/composer/src/catalog.generated.json');
  rmSync(join(dir, 'compositions/product-card.composition.yaml'));
  const products = { service: 'catalog', call: 'GET /api/products', as: 'service' };
  const base = {
    name: 'product-sales', path: '/p/{id}/sales',
    steps: {
      product: { service: 'catalog', call: 'GET /api/products/{path.id}', as: 'service' },
      lines: { service: 'orders', call: 'GET /api/order-lines', query: { 'productId.equals': '{product.id}', size: 50 }, optional: true, as: 'service' },
    },
    response: { sku: '{product.sku}', n: '{count(lines.items)}', lines: { forEach: '{lines.items}', fields: { q: '{item.quantity}', text: 'x{item.id}y' } }, fixed: 3 },
  };
  const steps = change => ({ steps: { ...base.steps, ...change } });
  const response = r => ({ response: r });
  const query = q => steps({ lines: { ...base.steps.lines, query: q } });
  const accepted = {
    base: {},
    'open with a limit': { exposure: 'open', rateLimit: { perMinute: 5 } },
    'a relation filter by its parameter': { steps: { products: { ...products, query: { 'categoryId.in': 'a,b', sort: 'name,asc' } } }, response: { n: '{products.total}' }, path: '/x' },
    'declared input': {
      request: { path: { id: { type: 'uuid' } }, query: { state: { values: ['A', 'B'], default: 'A' }, n: { type: 'integer', min: 1, max: 9, default: 3 }, on: { type: 'date', required: true }, flag: { type: 'boolean', default: false } } },
      ...steps({ lines: { ...base.steps.lines, query: { 'productId.equals': '{product.id}', page: '{query.n}' } } }), ...response({ state: '{query.state}' }),
    },
    'nested response': response({ a: { b: { c: '{product.name}' } }, none: null }),
  };
  const rejected = {
    'open without a limit': { exposure: 'open' },
    'a path parameter that is not there': response({ x: '{path.nope}' }),
    'an unknown field': response({ x: '{product.nope}' }),
    'an unknown step': response({ x: '{nope.id}' }),
    'item outside forEach': response({ x: '{item.id}' }),
    'an unknown field of item': response({ x: { forEach: '{lines.items}', fields: { a: '{item.nope}' } } }),
    'forEach over one record': response({ x: { forEach: '{product.items}', fields: { a: 1 } } }),
    'forEach without fields': response({ x: { forEach: '{lines.items}' } }),
    'an unknown service': steps({ product: { service: 'billing', call: 'GET /api/products/{path.id}', as: 'service' } }),
    'an unknown resource': steps({ product: { service: 'catalog', call: 'GET /api/nopes/{path.id}', as: 'service' } }),
    'a write': steps({ product: { service: 'catalog', call: 'DELETE /api/products/{path.id}', as: 'service' } }),
    'a query on a get': steps({ product: { ...base.steps.product, query: { size: 1 } } }),
    'a page that is too big': query({ size: 101 }),
    'an unknown operator': query({ 'productId.like': 'x' }),
    'an operator the field does not take': query({ 'productId.contains': 'x' }),
    'a filter on a relation by its name': { steps: { products: { ...products, query: { 'category.equals': 'a' } } }, response: { n: 1 }, path: '/x' },
    'a filter on an unknown field': query({ 'nope.equals': 'x' }),
    'a step that uses itself': query({ 'productId.equals': '{lines.total}' }),
    'a cycle': steps({ product: { service: 'catalog', call: 'GET /api/products/{lines.total}', as: 'service' } }),
    'a reserved step name': steps({ item: products }),
    'a bad step name': steps({ 'Bad-Name': products }),
    'an unknown key': { extra: 1 },
    'input that is not declared': response({ x: '{query.state}' }),
    'input for a parameter the path lacks': { request: { path: { other: {} } } },
    'an unknown input type': { request: { query: { a: { type: 'regex' } } } },
    'an unknown input key': { request: { query: { a: { pattern: 'x' } } } },
    'values for a number': { request: { query: { a: { type: 'integer', values: ['1'] } } } },
    'a range for text': { request: { query: { a: { min: 1 } } } },
    'min above max': { request: { query: { a: { type: 'integer', min: 2, max: 1 } } } },
    'a default outside the values': { request: { query: { a: { values: ['x'], default: 'y' } } } },
    'a default that is no date': { request: { query: { a: { type: 'date', default: '2027-02-30' } } } },
    'a default for a required input': { request: { query: { a: { required: true, default: 'x' } } } },
    'a default in the path': { request: { path: { id: { default: 'x' } } } },
    'a bad input name': { request: { query: { 'a-b': {} } } },
    'a step named query': steps({ query: products }),
    'a bad path': { path: '/Bad Path' },
    'a bad timeout': { timeoutMs: 5 },
    'a bad response name': response({ 'a-b': 1 }),
    'no steps': { steps: {} },
  };
  for (const [cases, passes] of [[accepted, true], [rejected, false]]) for (const [what, change] of Object.entries(cases)) {
    const composition = { ...base, ...change };
    // YAML reads JSON.
    writeFileSync(join(dir, 'compositions/product-sales.composition.yaml'), JSON.stringify(composition));
    const out = generate(dir);
    const { errors, api } = compile({ kind: 'composition', ...composition }, catalog);
    assert.equal(out.exitCode === 0, passes, `CLI, ${what}: ${out.stderr}`);
    assert.equal(errors.length === 0, passes, `runtime, ${what}: ${errors.join('; ')}`);
    if (!passes) continue;
    const [{ fields: _, ...file }] = readJson(dir, 'apps/composer/src/compositions.generated.json').compositions;
    assert.deepEqual(api, file, `${what}: both run the same`);
  }
}));
