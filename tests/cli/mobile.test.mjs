// Ionic apps (P5, ADR 0056): an Angular SDK package and the Capacitor app origins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-mobile-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');

test('mobile: Angular SDK package, workspace, typecheck and Capacitor origins', () => {
  const dir = project('tenant-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const pkg = JSON.parse(read(dir, 'packages/sdk-angular/package.json'));
    assert.equal(pkg.name, '@tenant-store/sdk-angular');
    assert.equal(pkg.dependencies['@tenant-store/contracts'], '0.1.0');
    assert.ok(pkg.peerDependencies['@angular/core']);
    const root = JSON.parse(read(dir, 'package.json'));
    assert.ok(root.workspaces.includes('packages/sdk-angular'));
    assert.match(root.scripts.build, /npm run typecheck -w packages\/sdk-angular/);
    const provider = read(dir, 'packages/sdk-angular/src/provider.generated.ts');
    assert.match(provider, /from '@tenant-store\/contracts'/);
    assert.match(provider, /if \(url\.protocol !== 'https:' && !\(options\.allowHttpForDevelopment === true/);
    assert.match(read(dir, 'packages/sdk-angular/src/observe.generated.ts'), /export function observe</);
    const cfg = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(cfg, /const DEFAULT_CORS: readonly string\[\] = \["https:\/\/shop\.example\.com","capacitor:\/\/localhost","https:\/\/localhost"\];/);
    assert.match(cfg, /if \(origin !== 'capacitor:\/\/localhost'\) httpsUrl\(origin, 'CORS_ORIGINS', !production\);/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mobile: off by default, refused with built-in sign-in and in gateway topologies', () => {
  const off = project('demo-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'packages/sdk-angular/package.json')), false);
    assert.doesNotMatch(read(off, 'package.json'), /sdk-angular/);
  } finally { rmSync(off, { recursive: true, force: true }); }
  const jwt = project('demo-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8') + 'mobile:\n  framework: ionic\n'));
  try {
    const r = cli(jwt, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /mobile apps \(ADR 0056\) sign in with OIDC and PKCE/);
  } finally { rmSync(jwt, { recursive: true, force: true }); }
  const micro = project('micro-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8') + 'mobile:\n  framework: ionic\n'));
  try {
    const r = cli(micro, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /mobile \(ADR 0056\)/);
  } finally { rmSync(micro, { recursive: true, force: true }); }
});
