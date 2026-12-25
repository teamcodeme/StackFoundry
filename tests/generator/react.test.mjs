import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planEntityLayout, planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { WEB_CATALOG, deriveWebDependencies, renderReactApp } from '../../packages/generators/react/dist/index.js';

const options = { generatorVersion: '0.0.0' };
const base = new URL('../fixtures/generator/react-store/', import.meta.url);
const read = path => readFileSync(new URL(path, base), 'utf8');

function generate(configText = read('config/stackfoundry.config.yaml'), sources = [{ file: 'jdl/store.jdl', source: read('jdl/store.jdl') }, { file: 'gdl/content.gdl', source: read('gdl/content.gdl') }]) {
  const parsed = parseConfig(configText, 'stackfoundry.config.yaml');
  const compiled = compile(sources);
  assert.ok(parsed.ok && compiled.ok);
  const r = generateNest(compiled.ir, parsed.config, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  return { api: r.files, web: renderReactApp(r.model), model: r.model };
}
const small = extra => generate(`configVersion: 1\nproject: { name: shop }\nschema: [x]\nmode: fullstack\nfrontend: { framework: react, provider: native }\n${extra}`,
  [{ file: 's.jdl', source: 'entity Book { title String required maxlength(80), published Boolean }\nentity Author { name String required }\nrelationship ManyToOne { Book{author(name)} to Author }' }]);
const byPath = files => Object.fromEntries(files.map(f => [f.path, f]));

test('react-store (API + React) output matches the golden file list and hashes', () => {
  const goldenFile = new URL('../fixtures/golden/react/react-store.files.json', import.meta.url);
  const { api, web } = generate();
  const actual = Object.fromEntries([...api, ...web].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
  if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
  const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
  for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
  assert.deepEqual(generate().web, web, 'deterministic');
});

test('the React app follows the feature layout the planners define, and nothing else', () => {
  const { web, model } = generate();
  const selection = { mode: 'fullstack', frontend: 'react', frontendGenerator: 'native', auth: 'jwt', tenancy: 'shared' };
  const planned = [...planProjectLayout(selection), ...model.entities.flatMap(e => planEntityLayout(model.domain, e.kebab, selection))]
    .filter(p => p.path.startsWith('apps/web/') && !p.path.endsWith('/'));
  const files = byPath(web);
  for (const p of planned) assert.equal(files[p.path]?.ownership, p.ownership, p.path);
  const plannedPaths = new Set(planned.map(p => p.path));
  for (const f of web) {
    assert.ok(f.path.startsWith('apps/web/') || f.path.startsWith('tests/generated/e2e/'), f.path);
    if (f.path.startsWith('apps/web/src/')) assert.ok(plannedPaths.has(f.path), `unplanned ${f.path}`);
  }
  for (const role of ['presentation/list', 'presentation/detail', 'presentation/card', 'forms/form', 'forms/form-page', 'interaction/actions', 'interaction/filter']) {
    const name = role.split('/')[1];
    assert.ok(files[`apps/web/src/features/core/entities/product/components/${role}/product-${name}.generated.tsx`], role);
  }
  assert.equal(files['apps/web/src/features/core/entities/product/custom/product-extensions.tsx'].ownership, 'custom');
  assert.equal(files['apps/web/src/app/routes.tsx'].ownership, 'shared');
  assert.equal(files['apps/web/vite.config.ts'].ownership, 'custom');
});

test('the typed SDK lives in packages/contracts, one client per entity, and stays on this origin\'s /api', () => {
  const { api } = generate();
  const files = byPath(api);
  const client = files['packages/contracts/src/sdk/client.generated.ts'].content;
  assert.match(client, /credentials: 'same-origin'/);
  assert.match(client, /redirect: 'error'/);
  assert.match(client, /API paths must stay under \/api/);
  assert.match(client, /encodeURIComponent/);
  assert.match(client, /MAX_PAGE_SIZE/);
  const index = files['packages/contracts/src/sdk/index.generated.ts'].content;
  for (const name of ['ProductClient', 'AuthClient', 'AccountClient', 'createSdk']) assert.match(index, new RegExp(name), name);
  assert.ok(files['packages/contracts/src/sdk/core/product.client.generated.ts']);
  assert.match(files['packages/contracts/src/index.generated.ts'].content, /sdk\/index\.generated\.js/);
  // API-only projects get the SDK too, without the account and sign-in clients of a web app.
  const apiOnly = generateNest(compile([{ file: 's.jdl', source: 'entity Book { title String }' }]).ir,
    parseConfig('configVersion: 1\nproject: { name: shop }\nschema: [x]\nmode: api\n', 'c.yaml').config, options);
  const apiIndex = byPath(apiOnly.files)['packages/contracts/src/sdk/index.generated.ts'].content;
  assert.match(apiIndex, /BookClient/);
  assert.doesNotMatch(apiIndex, /AccountClient/);
});

test('tokens stay in memory, no raw HTML, and only the tenant choice uses sessionStorage', () => {
  const { web } = generate();
  const app = web.filter(f => f.path.startsWith('apps/web/src/') && !/\.spec\.tsx?$/.test(f.path));
  for (const f of app) {
    assert.doesNotMatch(f.content, /localStorage/, f.path);
    assert.doesNotMatch(f.content, /dangerouslySetInnerHTML|innerHTML|eval\(|new Function/, f.path);
    if (/sessionStorage/.test(f.content)) assert.match(f.path, /tenant-store/, f.path);
  }
  const auth = byPath(web)['apps/web/src/core/auth/auth-client.generated.ts'].content;
  assert.doesNotMatch(auth, /Storage\.setItem/);
});

test('nginx serves a strict CSP with a per-request nonce and Trusted Types locked down for React', () => {
  const files = byPath(generate().web);
  const conf = files['apps/web/nginx/default.generated.conf.template'].content;
  const script = files['apps/web/nginx/runtime-config.generated.sh'].content;
  assert.match(conf, /sub_filter "__CSP_NONCE__" "\$request_id"/);
  const locations = conf.split(/\n\s*location /).slice(1).filter(l => !l.startsWith('/api/') && !l.startsWith('= /api/'));
  for (const l of locations) assert.match(l, /security-headers\.conf;[\s\S]*csp\.conf;/, l.split('\n')[0]);
  for (const d of ["object-src 'none'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'", "script-src 'self' 'nonce-"]) assert.ok(script.includes(d), d);
  assert.doesNotMatch(script, /unsafe-inline|unsafe-eval|angular#bundler/);
  const dockerfile = files['apps/web/Dockerfile.generated'].content;
  assert.match(dockerfile, /nginx-unprivileged/);
  assert.match(dockerfile, /apps\/web\/dist /);
  assert.match(files['apps/web/vite.config.generated.ts'].content, /cspNonce: '__CSP_NONCE__'/);
});

test('jwt uses built-in sign-in with the refresh cookie; keycloak gets an OIDC (PKCE) client and no tenant switcher', () => {
  const jwt = byPath(small('auth: { mode: jwt }\n').web);
  assert.match(jwt['apps/web/src/core/auth/login-page.generated.tsx'].content, /autoComplete="current-password"/);
  assert.doesNotMatch(jwt['apps/web/src/core/auth/auth-client.generated.ts'].content, /oidc-client-ts/);
  const kc = small('auth: { mode: keycloak }\n');
  assert.equal(byPath(kc.api)['apps/api/src/identity/identity.controller.generated.ts'], undefined);
  const web = byPath(kc.web);
  assert.match(web['apps/web/src/core/auth/auth-client.generated.ts'].content, /oidc-client-ts/);
  assert.match(web['apps/web/src/core/auth/auth-client.generated.ts'].content, /InMemoryWebStorage/);
  assert.match(web['apps/web/nginx/runtime-config.generated.sh'].content, /WEB_OIDC_ISSUER_URL/);
  assert.ok(web['apps/web/package.json'].content.includes('"oidc-client-ts"'));
  assert.equal(web['apps/web/src/core/tenancy/tenant-store.generated.ts'], undefined);
});

test('web dependencies come from imports and the version catalog only', () => {
  const { web } = small('auth: { mode: jwt }\n');
  const pkg = JSON.parse(byPath(web)['apps/web/package.json'].content);
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) assert.equal(version, WEB_CATALOG[name], name);
  assert.equal(pkg.dependencies['oidc-client-ts'], undefined, 'jwt needs no OIDC client');
  assert.ok(pkg.dependencies.react && pkg.dependencies['react-dom'] && pkg.dependencies['react-router']);
  assert.ok(pkg.devDependencies.vite && pkg.devDependencies.vitest && pkg.devDependencies['@playwright/test']);
  assert.equal(pkg.dependencies['@angular/core'], undefined);
  assert.throws(() => deriveWebDependencies([{ path: 'apps/web/src/x.tsx', content: "import 'left-pad';" }]), /left-pad/);
});

test('read-only entities get no create or edit routes', () => {
  const { web } = generate();
  const routes = byPath(web)['apps/web/src/features/core/entities/country/routing/country.routes.generated.tsx'].content;
  assert.doesNotMatch(routes, /'new'|:id\/edit/);
});
