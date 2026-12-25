import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planEntityLayout, planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { generateNest } from '../../packages/generators/nest/dist/index.js';
import { WEB_CATALOG, deriveWebDependencies, renderAngularApp } from '../../packages/generators/angular/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const options = { generatorVersion: '0.0.0' };
const base = new URL('../fixtures/generator/fullstack-store/', import.meta.url);
const read = path => readFileSync(new URL(path, base), 'utf8');

function generate(configText = read('config/stackfoundry.config.yaml'), sources = [{ file: 'jdl/store.jdl', source: read('jdl/store.jdl') }, { file: 'gdl/content.gdl', source: read('gdl/content.gdl') }]) {
  const parsed = parseConfig(configText, 'stackfoundry.config.yaml');
  const compiled = compile(sources);
  assert.ok(parsed.ok && compiled.ok);
  const r = generateNest(compiled.ir, parsed.config, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  return { api: r.files, web: renderAngularApp(r.model), model: r.model };
}
const small = extra => generate(`configVersion: 1\nproject: { name: shop }\nschema: [x]\nmode: fullstack\nfrontend: { framework: angular, provider: native }\n${extra}`,
  [{ file: 's.jdl', source: 'entity Book { title String required maxlength(80), published Boolean }\nentity Author { name String required }\nrelationship ManyToOne { Book{author(name)} to Author }' }]);
const byPath = files => Object.fromEntries(files.map(f => [f.path, f]));

test('fullstack-store (API + Angular) output matches the golden file list and hashes', () => {
  const goldenFile = new URL('../fixtures/golden/angular/fullstack-store.files.json', import.meta.url);
  const { api, web } = generate();
  const actual = Object.fromEntries([...api, ...web].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
  if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
  const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
  for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
  assert.deepEqual(generate().web, web, 'deterministic');
});

test('the web app follows the CRUDForge feature layout the planners define, and nothing else', () => {
  const { web, model } = generate();
  const selection = { mode: 'fullstack', frontend: 'angular', frontendGenerator: 'native', auth: 'jwt', tenancy: 'shared' };
  const planned = [...planProjectLayout(selection), ...model.entities.flatMap(e => planEntityLayout(model.domain, e.kebab, selection))]
    .filter(p => p.path.startsWith('apps/web/') && !p.path.endsWith('/'));
  const files = byPath(web);
  for (const p of planned) assert.equal(files[p.path]?.ownership, p.ownership, p.path);
  for (const f of web) assert.ok(f.path.startsWith('apps/web/') || f.path.startsWith('tests/generated/e2e/'), f.path);
  for (const role of ['presentation/list', 'presentation/detail', 'presentation/card', 'forms/form', 'forms/form-page', 'interaction/actions', 'interaction/filter']) {
    const name = role.split('/')[1];
    for (const ext of ['ts', 'html', 'scss']) assert.ok(files[`apps/web/src/app/features/core/entities/product/components/${role}/product-${name}.component.generated.${ext}`], `${role} ${ext}`);
  }
  assert.equal(files['apps/web/src/app/features/core/entities/product/custom/product-extensions.ts'].ownership, 'custom');
  assert.equal(files['apps/web/src/app/app.routes.ts'].ownership, 'shared');
});

test('tokens stay in memory and go only to this origin\'s /api', () => {
  const { web } = generate();
  const app = web.filter(f => f.path.startsWith('apps/web/src/') && !f.path.endsWith('.spec.ts'));
  for (const f of app) {
    assert.doesNotMatch(f.content, /localStorage/, f.path);
    assert.doesNotMatch(f.content, /innerHTML|bypassSecurityTrust|eval\(/, f.path);
    if (/sessionStorage/.test(f.content)) assert.match(f.path, /tenant\.service|auth\.service/, f.path);
  }
  const files = byPath(web);
  const interceptor = files['apps/web/src/app/core/auth/auth.interceptor.generated.ts'].content;
  assert.match(interceptor, /isApiRequest/);
  assert.match(interceptor, /parsed\.origin === origin/);
  const auth = files['apps/web/src/app/core/auth/auth.service.generated.ts'].content;
  assert.match(auth, /withCredentials: true/);
  assert.doesNotMatch(auth, /sessionStorage\.setItem\([^)]*[Tt]oken/);
});

test('nginx serves a strict CSP with a per-request nonce, security headers and a same-origin /api', () => {
  const files = byPath(generate().web);
  const conf = files['apps/web/nginx/default.generated.conf.template'].content;
  const script = files['apps/web/nginx/runtime-config.generated.sh'].content;
  const headers = files['apps/web/nginx/security-headers.generated.conf'].content;
  assert.match(conf, /proxy_pass \$\{API_UPSTREAM\}/);
  assert.match(conf, /sub_filter "__CSP_NONCE__" "\$request_id"/);
  // Live events WebSocket (ADR 0041): the upgrade passes through to the API.
  assert.match(conf, /location = \/api\/events\/ws \{[\s\S]*?proxy_set_header Upgrade \$http_upgrade;\s+proxy_set_header Connection "upgrade";/);
  // add_header is not inherited by locations that set their own: every location includes both header files.
  const locations = conf.split(/\n\s*location /).slice(1).filter(l => !l.startsWith('/api/') && !l.startsWith('= /api/'));
  for (const l of locations) assert.match(l, /security-headers\.conf;[\s\S]*csp\.conf;/, l.split('\n')[0]);
  for (const d of ["object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "require-trusted-types-for 'script'", "script-src 'self' 'nonce-"]) assert.ok(script.includes(d), d);
  assert.doesNotMatch(script, /unsafe-inline|unsafe-eval/);
  for (const h of ['X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"', 'Referrer-Policy "no-referrer"']) assert.ok(headers.includes(h), h);
  const dockerfile = files['apps/web/Dockerfile.generated'].content;
  assert.match(dockerfile, /nginx-unprivileged/);
  assert.match(dockerfile, /USER 101/);
  assert.match(files['apps/web/src/index.html'].content, /ngCspNonce="__CSP_NONCE__"/);
});

test('jwt full-stack gets built-in sign-in on the API; keycloak gets an OIDC (PKCE) client and no identity tables', () => {
  const jwt = small('auth: { mode: jwt }\n');
  const api = byPath(jwt.api);
  assert.ok(api['apps/api/src/identity/identity.controller.generated.ts']);
  assert.match(api['apps/api/src/database/migrations/0001-initial-schema.generated.ts'].content, /app_session/);
  assert.match(byPath(jwt.web)['apps/web/src/app/core/auth/login.component.generated.html'].content, /autocomplete="current-password"/);
  const kc = small('auth: { mode: keycloak }\n');
  assert.equal(byPath(kc.api)['apps/api/src/identity/identity.controller.generated.ts'], undefined);
  assert.doesNotMatch(byPath(kc.api)['apps/api/src/database/migrations/0001-initial-schema.generated.ts'].content, /app_user/);
  const web = byPath(kc.web);
  assert.match(web['apps/web/src/app/core/auth/auth.service.generated.ts'].content, /oidc-client-ts/);
  assert.match(web['apps/web/src/app/core/auth/auth.service.generated.ts'].content, /InMemoryWebStorage/);
  assert.match(web['apps/web/nginx/runtime-config.generated.sh'].content, /WEB_OIDC_ISSUER_URL/);
  assert.ok(web['apps/web/package.json'].content.includes('"oidc-client-ts"'));
  // Single tenancy: no tenant switcher.
  assert.equal(web['apps/web/src/app/core/tenancy/tenant.service.generated.ts'], undefined);
});

test('web dependencies come from imports and the version catalog only', () => {
  const { web } = small('auth: { mode: jwt }\n');
  const pkg = JSON.parse(byPath(web)['apps/web/package.json'].content);
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) assert.equal(version, WEB_CATALOG[name], name);
  assert.equal(pkg.dependencies['oidc-client-ts'], undefined, 'jwt needs no OIDC client');
  assert.ok(pkg.dependencies['@angular/material']);
  assert.ok(pkg.devDependencies['@playwright/test']);
  assert.throws(() => deriveWebDependencies([{ path: 'apps/web/src/x.ts', content: "import 'left-pad';" }]), /left-pad/);
});

test('read-only entities get no create or edit routes', () => {
  const { web } = generate();
  const routes = byPath(web)['apps/web/src/app/features/core/entities/country/routing/country.routes.generated.ts'].content;
  assert.doesNotMatch(routes, /'new'|:id\/edit/);
  assert.ok(ok('x.jdl', 'entity X { a String }'));
});
