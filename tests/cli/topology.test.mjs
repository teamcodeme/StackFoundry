// Gateway topologies (P5, ADR 0028): one NestJS project per service under services/<service>/, the gateway and the
// workflows at the root, one plan/apply for all of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const fixture = new URL('../fixtures/generator/micro-store/', import.meta.url);
const goFixture = new URL('../fixtures/generator/go-micro-store/', import.meta.url);
const javaFixture = new URL('../fixtures/generator/java-micro-store/', import.meta.url);
const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(from = fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-topo-'));
  cpSync(from, dir, { recursive: true });
  // The managed gateway is optional: these tests are about topologies without it (gateway-management.test.mjs has the rest).
  const config = join(dir, 'config/stackfoundry.config.yaml');
  writeFileSync(config, readFileSync(config, 'utf8').replace(/^gateway:\n(?: .*\n)+/m, ''));
  return dir;
}

test('topology: generates the gateway, one project per service, and changes nothing the second time', () => {
  const dir = project();
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /^Generated \. \(gateway \+ 2 NestJS services, stackfoundry-project-v1\)/);
    for (const f of [
      'apps/gateway/Dockerfile.generated', 'apps/gateway/nginx/gateway.generated.conf.template', 'infrastructure/docker/compose.generated.yaml',
      'infrastructure/docker/topology.generated.sh', 'tests/generated/gateway/smoke.generated.sh', 'tests/generated/gateway/partial-failure.generated.sh', 'docs/topology.generated.md',
      '.github/workflows/gateway.generated.yml', '.github/workflows/catalog-ci.generated.yml', '.github/workflows/orders-dr-drill.generated.yml',
      '.stackfoundry/manifest.json',
    ]) assert.ok(existsSync(at(dir, f)), f);
    for (const s of ['catalog', 'orders']) {
      for (const f of ['apps/api/src/main.ts', 'security/SECURITY.md', 'disaster-recovery/dr-plan.md', '.stackfoundry/manifest.json', '.stackfoundry/snapshots/schema.json']) {
        assert.ok(existsSync(at(dir, `services/${s}/${f}`)), `${s}/${f}`);
      }
      // Workflows run from the repository root, so none stay inside the service.
      assert.equal(existsSync(at(dir, `services/${s}/.github`)), false);
    }
    // Each service has only its own entities.
    assert.ok(existsSync(at(dir, 'services/catalog/apps/api/src/modules/core/entities/product')));
    assert.equal(existsSync(at(dir, 'services/catalog/apps/api/src/modules/core/entities/purchase-order')), false);
    assert.ok(existsSync(at(dir, 'services/orders/apps/api/src/modules/core/entities/order-line')));
    assert.doesNotMatch(read(dir, 'services/orders/.stackfoundry/snapshots/ir.json'), /"Product"/);

    const again = cli(dir, 'generate');
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, /Nothing changed\./);
    assert.doesNotMatch(again.stdout, / [1-9]\d* (created|updated|merged)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: routes, edge network and service workflows', () => {
  const dir = project();
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const nginx = read(dir, 'apps/gateway/nginx/gateway.generated.conf.template');
    for (const [r, s] of [['categories', 'CATALOG'], ['products', 'CATALOG'], ['order-lines', 'ORDERS'], ['purchase-orders', 'ORDERS']]) {
      assert.match(nginx, new RegExp(`location ~ \\^/api/${r}\\(/\\|\\$\\) \\{[^}]*set \\$up_\\w+ \\$\\{${s}_UPSTREAM\\};`), r);
    }
    assert.match(nginx, /return 404 '\{"type":"about:blank"/);
    assert.match(nginx, /resolver \$\{GATEWAY_RESOLVER\}/);
    // Partial failure (ADR 0043): an unreachable service answers 503 problem+json with Retry-After; its own errors pass through.
    assert.match(nginx, /error_page 502 504 = @service_unavailable;/);
    assert.match(nginx, /location @service_unavailable \{[\s\S]*?add_header Retry-After 5 always;[\s\S]*?return 503 '\{"type":"about:blank","title":"Service Unavailable"/);
    assert.match(nginx, /proxy_intercept_errors off;/);
    const pf = read(dir, 'tests/generated/gateway/partial-failure.generated.sh');
    assert.match(pf, /check 'products answers 503 quickly while catalog is down' 503/);
    assert.match(pf, /check 'orders stays healthy through the gateway' 200/);
    assert.match(pf, /check 'purchase-orders is still routed to orders' 401/);
    const compose = read(dir, 'services/catalog/infrastructure/docker/compose.generated.yaml');
    assert.match(compose, /aliases: \[catalog-api\]/);
    assert.match(compose, /name: micro-store-edge\n    external: true/);
    assert.doesNotMatch(compose, /127\.0\.0\.1:(3000|5432)/, 'services publish no host ports');
    assert.match(read(dir, 'infrastructure/docker/compose.generated.yaml'), /name: micro-store-edge/);
    const ci = read(dir, '.github/workflows/catalog-ci.generated.yml');
    assert.match(ci, /^name: catalog CI$/m);
    assert.match(ci, /defaults:\n  run:\n    working-directory: services\/catalog\n/);
    assert.match(ci, /group: catalog-ci-/);
    assert.match(read(dir, 'services/orders/.env.example'), /OIDC_ISSUER_URL=http:\/\/localhost:8080\/realms\/micro-store/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: unsupported combinations are refused before anything is written', () => {
  const dir = project();
  try {
    const cfg = at(dir, 'config/stackfoundry.config.yaml');
    const original = readFileSync(cfg, 'utf8');
    writeFileSync(cfg, original.replace('mode: keycloak', 'mode: jwt'));
    const jwt = cli(dir, 'generate');
    assert.equal(jwt.exitCode, 1);
    assert.match(jwt.stderr, /needs auth.mode keycloak or oidc/);
    writeFileSync(cfg, `${original}tenancy:\n  mode: shared\n`);
    const shared = cli(dir, 'generate');
    assert.equal(shared.exitCode, 1);
    assert.match(shared.stderr, /tenancy.mode single/);
    assert.equal(existsSync(at(dir, 'services')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: a plan saved for all services applies only while every part is unchanged', () => {
  const dir = project();
  try {
    const plan = cli(dir, 'plan', '--save', 'plan.json');
    assert.equal(plan.exitCode, 0, plan.stderr);
    assert.match(plan.stdout, /Plan for service catalog \(services\/catalog\)/);
    writeFileSync(at(dir, 'jdl/store.jdl'), read(dir, 'jdl/store.jdl').replace('stock Integer required min(0)', 'stock Integer required min(0)\n  weight Float'));
    const stale = cli(dir, 'apply', '--plan', 'plan.json');
    assert.equal(stale.exitCode, 1);
    assert.match(stale.stderr, /stale/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: a reference to another service is stored as an id and checked through its API (ADR 0035)', () => {
  const dir = project();
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    const orders = 'services/orders/';
    for (const f of [
      'apps/api/src/federation/remote-references.generated.ts', 'apps/api/src/federation/federation.module.generated.ts',
      'disaster-recovery/federation/check-references.generated.sh', 'disaster-recovery/runbooks/cross-service-references.md',
      'tests/generated/federation/references.test.ts',
    ]) assert.ok(existsSync(at(dir, orders + f)), f);
    // Only the referencing service gets the client; the referenced one is unchanged.
    assert.equal(existsSync(at(dir, 'services/catalog/apps/api/src/federation')), false);
    const client = read(dir, orders + 'apps/api/src/federation/remote-references.generated.ts');
    // micro-store has api.grpc: the check calls catalog's GetProduct over gRPC (ADR 0046).
    assert.match(client, /'OrderLine\.productId': \{ service: 'catalog', resource: 'products', target: 'Product', rpc: 'catalog\.v1\.CatalogReadService', method: 'GetProduct' \}/);
    assert.match(client, /\{ deadline \}/);
    assert.match(client, /class Breaker/);
    const service = read(dir, orders + 'apps/api/src/modules/core/entities/order-line/services/order-line.service.generated.ts');
    assert.match(service, /await this\.remote\.require\('OrderLine\.productId', dto\.productId\)/);
    // The check runs before the transaction, in create, replace and update.
    assert.equal(service.match(/await this\.checkRemoteReferences\(dto\);\n    (const id = )?await this\.uow\.run/g)?.length, 3);
    // A uuid column without a foreign key: the record lives in the catalog database.
    const entity = read(dir, orders + 'apps/api/src/modules/core/entities/order-line/models/order-line.entity.generated.ts');
    assert.match(entity, /productId!?: string/);
    assert.doesNotMatch(entity, /product\.entity|ManyToOne\(\(\) => Product/);
    // The caller's token is kept for the forward only where references exist.
    assert.match(read(dir, orders + 'apps/api/src/security/guards/authentication.guard.generated.ts'), /ctx\.credentials = match\[1\]/);
    assert.doesNotMatch(read(dir, 'services/catalog/apps/api/src/security/guards/authentication.guard.generated.ts'), /credentials/);
    assert.match(read(dir, orders + 'infrastructure/docker/compose.generated.yaml'), /REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK: "true"/);
    // Kubernetes: orders may call catalog's API, and only catalog lets orders in.
    const values = read(dir, 'deploy/helm/micro-store/values.yaml');
    assert.match(values, /env: REFERENCE_CATALOG_URL\s+component: catalog-api\s+port: 3000/);
    assert.match(values, /env: REFERENCE_CATALOG_GRPC_ADDR\s+component: catalog-api\s+port: 50051\s+grpc: true/);
    assert.match(values, /grpcClient: true/);
    // The composer reads products too (its compositions), so it is a caller of catalog as well (ADR 0046 build 5).
    assert.match(values, /callers:\s+- gateway\s+- composer\s+- orders-api/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: service accounts and the Keycloak realm import (ADR 0046)', () => {
  const dir = project();
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    // catalog accepts orders' service account for product reads, and for nothing else.
    const policies = read(dir, 'services/catalog/apps/api/src/security/policies/policies.generated.ts');
    assert.match(policies, /'product:read': \{ public: false, roles: \['ROLE_ADMIN', 'ROLE_USER', 'service:product:read'\] \}/);
    assert.doesNotMatch(policies, /'(product:(create|update|delete)|category:read)': .*service:/);
    assert.ok(existsSync(at(dir, 'services/orders/apps/api/src/federation/service-account.generated.ts')));
    const realm = JSON.parse(read(dir, 'infrastructure/keycloak/realm.generated.json'));
    assert.equal(realm.realm, 'micro-store');
    assert.deepEqual(realm.roles.realm.map(r => r.name), ['ROLE_ADMIN', 'ROLE_USER', 'api:product-sales', 'service:order-line:read', 'service:product:read']);
    const byId = Object.fromEntries(realm.clients.map(c => [c.clientId, c]));
    assert.deepEqual(Object.keys(byId).sort(), ['catalog-api', 'composer-api', 'composer-service', 'orders-api', 'orders-service', 'partner-portal']);
    for (const c of Object.values(byId)) {
      assert.equal(c.publicClient, false);
      assert.equal(c.standardFlowEnabled, false);
      assert.equal(c.directAccessGrantsEnabled, false);
      assert.equal(c.implicitFlowEnabled, false);
    }
    const svc = byId['orders-service'];
    assert.equal(svc.serviceAccountsEnabled, true);
    assert.equal(svc.fullScopeAllowed, false);
    // The secret is a placeholder Keycloak fills from its environment, never a value in the repository.
    assert.equal(svc.secret, '${ORDERS_SERVICE_CLIENT_SECRET}');
    assert.deepEqual(svc.protocolMappers.map(m => m.config['included.client.audience']), ['catalog-api']);
    assert.deepEqual(realm.scopeMappings, [
      { client: 'orders-service', roles: ['service:product:read'] },
      { client: 'composer-service', roles: ['service:order-line:read', 'service:product:read'] },
      { client: 'partner-portal', roles: ['api:product-sales'] },
    ]);
    assert.deepEqual(realm.users.map(u => [u.serviceAccountClientId, u.realmRoles]), [
      ['orders-service', ['service:product:read']], ['composer-service', ['service:order-line:read', 'service:product:read']], ['partner-portal', ['api:product-sales']],
    ]);
    // API clients carry the composer audience; the composer's own account carries the services it reads.
    assert.deepEqual(byId['partner-portal'].protocolMappers.map(m => m.config['included.client.audience']), ['composer-api']);
    assert.equal(byId['partner-portal'].secret, '${PARTNER_PORTAL_CLIENT_SECRET}');
    assert.deepEqual(byId['composer-service'].protocolMappers.map(m => m.config['included.client.audience']), ['catalog-api', 'orders-api']);
    // orders accepts the composer's account for order-line reads only.
    assert.match(read(dir, 'services/orders/apps/api/src/security/policies/policies.generated.ts'), /'order-line:read': \{ public: false, roles: \['ROLE_ADMIN', 'ROLE_USER', 'service:order-line:read'\] \}/);
    assert.match(read(dir, 'docs/topology.generated.md'), /\| `orders-service` \| catalog \| `service:product:read` \|/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: Go services check references too, and the program of each has only what it needs (ADR 0097)', () => {
  const app = (dir, service) => read(dir, `services/${service}/apps/api/internal/app/app.generated.go`);
  const line = 'services/orders/apps/api/internal/modules/core/orderline/order-line.generated.go';
  const dir = project(goFixture);
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /^Generated \. \(gateway \+ 2 Go services, /);
    for (const f of ['disaster-recovery/federation/check-references.generated.sh', 'disaster-recovery/runbooks/cross-service-references.md']) {
      assert.ok(existsSync(at(dir, `services/orders/${f}`)), f);
      assert.equal(existsSync(at(dir, `services/catalog/${f}`)), false, f);
    }
    assert.match(app(dir, 'orders'), /ReferenceDefaults\{Services: \[\]string\{"catalog"\}, GRPC: true\}[^]*References: +rpc\.NewReader/);
    assert.doesNotMatch(app(dir, 'catalog'), /Reference/);
    assert.match(read(dir, line), /\{Property: "productId", Service: "catalog", Resource: "products", Method: "\/catalog\.v1\.CatalogReadService\/GetProduct"\}/);
    const contract = JSON.parse(read(dir, 'services/orders/apps/api/internal/contract/openapi.generated.json'));
    for (const [path, method, answers] of [['', 'post', true], ['/{id}', 'patch', true], ['/{id}', 'put', true], ['/bulk', 'post', true], ['', 'get', false], ['/{id}', 'delete', false]]) {
      assert.equal('503' in contract.paths[`/api/order-lines${path}`][method].responses, answers, `${method} ${path}`);
    }
    assert.match(cli(dir, 'generate').stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const rest = project(goFixture);
  try {
    const cfg = join(rest, 'config/stackfoundry.config.yaml');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/api:\n(  .*\n)+/, ''));
    const out = cli(rest, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(app(rest, 'orders'), /ReferenceDefaults\{Services: \[\]string\{"catalog"\}\}[^]*References: +reference\.OverHTTP/);
    assert.doesNotMatch(app(rest, 'orders'), /platform\/rpc/);
    assert.match(read(rest, line), /Resource: "products"\}/);
  } finally { rmSync(rest, { recursive: true, force: true }); }
});

test('topology: Java services check references too, and the program of each has only what it needs (ADR 0117)', () => {
  const source = service => `services/${service}/apps/api/src/main/java/${service}/api`;
  const definition = (dir, service) => read(dir, `${source(service)}/app/ServiceDefinition.java`);
  const line = `${source('orders')}/modules/core/orderline/OrderLineDescription.java`;
  const has = (dir, service, path) => existsSync(at(dir, `${source(service)}/platform/${path}`));
  const dir = project(javaFixture);
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /^Generated \. \(gateway \+ 2 Java services, /);
    for (const f of ['disaster-recovery/federation/check-references.generated.sh', 'disaster-recovery/runbooks/cross-service-references.md']) {
      assert.ok(existsSync(at(dir, `services/orders/${f}`)), f);
      assert.equal(existsSync(at(dir, `services/catalog/${f}`)), false, f);
    }
    assert.match(definition(dir, 'orders'), /\.references\(true, "catalog"\)[^]*\.references\(settings -> new Checker\(settings, new OverGrpc\(settings\)\)\)/);
    assert.doesNotMatch(definition(dir, 'catalog'), /references/);
    assert.deepEqual(['reference/Checker.java', 'rpc/OverGrpc.java', 'rpc/Rpc.java'].map(f => [has(dir, 'orders', f), has(dir, 'catalog', f)]), [[true, false], [true, false], [true, true]]);
    assert.match(read(dir, line), /\.foreign\(\s+new ForeignReference\("productId", "catalog", "products", "catalog\.v1\.CatalogReadService\/GetProduct"\)\)/);
    for (const f of ['docs/topology.generated.md', 'services/orders/.env.example']) assert.match(read(dir, f), /only inside `?Request\.current\(\)\.asService\(\)\.run\(\.\.\.\)/, f);
    assert.ok('503' in JSON.parse(read(dir, 'services/orders/apps/api/src/main/resources/contract/openapi.generated.json')).paths['/api/order-lines'].post.responses);
    assert.match(cli(dir, 'generate').stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const rest = project(javaFixture);
  try {
    const cfg = join(rest, 'config/stackfoundry.config.yaml');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/api:\n(  .*\n)+/, ''));
    const out = cli(rest, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(definition(rest, 'orders'), /\.references\(false, "catalog"\)[^]*new Checker\(settings, new OverHttp\(settings\)\)/);
    assert.equal(has(rest, 'orders', 'rpc/OverGrpc.java'), false);
    assert.match(read(rest, line), /"products", ""\)/);
  } finally { rmSync(rest, { recursive: true, force: true }); }
});

test('topology: without api.grpc the reference checks use REST (ADR 0035)', () => {
  const dir = project();
  try {
    const cfg = join(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/api:\n(  .*\n)+/, ''));
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const client = read(dir, 'services/orders/apps/api/src/federation/remote-references.generated.ts');
    assert.match(client, /'OrderLine\.productId': \{ service: 'catalog', resource: 'products', target: 'Product' \}/);
    assert.match(client, /redirect: 'error', signal: AbortSignal\.timeout/);
    assert.doesNotMatch(client, /grpc-js/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: a cross-service relationship with an inverse side is refused (ADR 0035)', () => {
  const dir = project();
  try {
    const jdl = at(dir, 'jdl/store.jdl');
    writeFileSync(jdl, readFileSync(jdl, 'utf8').replace('OrderLine{product required} to Product', 'OrderLine{product required} to Product{orderLines}'));
    const r = cli(dir, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr + r.stdout, /NK3019[\s\S]*inverse field Product\.orderLines/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: composed APIs become the composer, with a role each in the realm (ADR 0046 build 3)', () => {
  const dir = project();
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    for (const f of ['package.json', 'Dockerfile.generated', 'src/engine.generated.mjs', 'src/server.generated.mjs', 'src/config.generated.mjs', 'src/main.generated.mjs', 'tests/compositions.test.generated.mjs']) {
      assert.ok(existsSync(at(dir, 'apps/composer/' + f)), f);
    }
    const [card, c] = JSON.parse(read(dir, 'apps/composer/src/compositions.generated.json')).compositions;
    // The open API: no role, its steps use the composer's own account.
    assert.equal(card.name, 'product-card');
    assert.equal(card.exposure, 'open');
    assert.deepEqual(card.steps.map(s => s.as), ['service']);
    assert.deepEqual(c.clients, ['partner-portal']);
    assert.equal(c.path, '/products/:productId/sales');
    assert.equal(c.role, 'api:product-sales');
    // lines uses product.id, so it runs after product; it is optional.
    assert.deepEqual(c.steps.map(s => [s.name, s.service, s.kind, s.resource, s.after, s.optional]), [
      ['product', 'catalog', 'get', 'products', [], false],
      ['lines', 'orders', 'list', 'order-lines', ['product'], true],
    ]);
    const realm = JSON.parse(read(dir, 'infrastructure/keycloak/realm.generated.json'));
    assert.ok(realm.roles.realm.some(r => r.name === 'api:product-sales'));
    assert.ok(!realm.roles.realm.some(r => r.name === 'api:product-card'), 'an open API has no role');
    assert.ok(realm.clients.some(x => x.clientId === 'composer-api' && x.standardFlowEnabled === false));
    assert.match(read(dir, 'apps/composer/package.json'), /"fastify": "\d+\.\d+\.\d+"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: the gateway routes composed APIs to the composer, in Compose and on Kubernetes (ADR 0046 build 5)', () => {
  const dir = project();
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const nginx = read(dir, 'apps/gateway/nginx/gateway.generated.conf.template');
    assert.match(nginx, /location \^~ \/api\/compose\/ \{\n    limit_req zone=api burst=20 nodelay;[\s\S]*?set \$up_composer \$\{COMPOSER_UPSTREAM\};/);
    // Open APIs have their own edge limit (product-card: 30 a minute).
    assert.match(nginx, /limit_req_zone \$binary_remote_addr zone=open:10m rate=30r\/m;/);
    assert.match(nginx, /location \^~ \/open\/ \{\n    limit_req zone=open burst=10 nodelay;/);
    assert.match(read(dir, 'apps/gateway/Dockerfile.generated'), /COMPOSER_UPSTREAM=http:\/\/composer:3000/);
    // Compose: on the edge network only (no host port), hardened, secrets from the root .env, which git ignores.
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    const composer = compose.slice(compose.indexOf('  composer:'), compose.indexOf('\nnetworks:'));
    assert.doesNotMatch(composer, /ports:/);
    for (const line of ['read_only: true', '- ALL', 'no-new-privileges:true', 'TRUST_PROXY: "true"', 'CATALOG_URL: http://catalog-api:3000', 'ORDERS_URL: http://orders-api:3000']) assert.ok(composer.includes(line), line);
    assert.match(composer, /COMPOSER_CLIENT_SECRET: \$\{COMPOSER_CLIENT_SECRET:\?/);
    assert.match(read(dir, '.env.example'), /^COMPOSER_CLIENT_SECRET=$/m);
    assert.match(read(dir, '.gitignore'), /^\.env$/m);
    // The smoke and partial-failure scripts cover the composed routes.
    assert.match(read(dir, 'tests/generated/gateway/smoke.generated.sh'), /product-sales is routed to the composer, which requires a token' 401 "\$URL\/api\/compose\/products\/00000000-0000-4000-8000-000000000000\/sales"/);
    const partial = read(dir, 'tests/generated/gateway/partial-failure.generated.sh');
    assert.match(partial, /    composer\)\n      check 'product-card answers 503 quickly while the composer is down' 503 "\$URL\/open\/products\//);
    // Kubernetes: the gateway calls the composer, the composer calls the services it composes and the identity provider.
    const values = read(dir, 'deploy/helm/micro-store/values.yaml');
    const block = values.slice(values.indexOf('\n  composer:\n'), values.indexOf('\n  catalog-api:\n'));
    assert.match(block, /role: composer/);
    assert.match(block, /secretName: composer-secrets/);
    assert.match(block, /identityProvider: true/);
    assert.match(block, /callers:\n      - gateway\n/);
    assert.match(block, /env: CATALOG_URL\n        component: catalog-api/);
    assert.match(values, /env: COMPOSER_UPSTREAM\n        component: composer/);
    assert.match(read(dir, 'deploy/kind/up.generated.sh'), /secret composer-secrets OIDC_ISSUER_URL=.* COMPOSER_CLIENT_SECRET="\$\(rand 24\)"/);
    // The runbook for running without the composer.
    assert.match(read(dir, 'docs/topology.generated.md'), /### When the composer is down/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: a composition is checked against the services before anything is written', () => {
  const cases = [
    [s => s.replace('service: catalog', 'service: billing'), /the billing service has no resource \/api\/products/],
    [s => s.replace('{product.sku}', '{product.secret}'), /product has no field 'secret'/],
    [s => s.replace('{item.quantity}', '{item.password}'), /no field 'password'/],
    [s => s.replace('{path.productId}', '{path.other}'), /\{path\.other\} is not a path parameter/],
    [s => s.replace('"{product.id}", quantity', '"{lines.page}", quantity'), /a step cannot use its own value/],
    [s => s.replace('productId.equals', 'productId.like'), /expected <field>\.<op>/],
    [s => s.replace('exposure: authenticated', 'exposure: open').replace('rateLimit: { perMinute: 60 }\n', ''), /an open API needs rateLimit/],
    [s => s.replace('exposure: authenticated', 'exposure: open').replace('optional: true\n    as: service', 'optional: true\n    as: caller'), /an open API has no caller/],
    [s => s.replace('optional: true\n    as: service', 'optional: true'), /an API with clients reads with the composer's own account/],
    [s => s.replace('exposure: authenticated', 'exposure: open'), /an open API needs no client/],
    [s => s.replace('name: product-sales', 'name: other-name'), /must be named other-name\.composition\.yaml/],
    [s => s.replace('optional: true', 'optional: true\n    extra: 1'), /steps\.lines: Unrecognized key/],
  ];
  for (const [edit, expected] of cases) {
    const dir = project();
    try {
      const file = join(dir, 'compositions/product-sales.composition.yaml');
      writeFileSync(file, edit(readFileSync(file, 'utf8')));
      const out = cli(dir, 'generate');
      assert.notEqual(out.exitCode, 0, String(expected));
      assert.match(out.stderr, expected);
      assert.equal(existsSync(at(dir, 'apps/composer')), false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
