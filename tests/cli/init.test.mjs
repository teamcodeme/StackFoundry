import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });

function inTemp(fn) {
  return () => {
    const dir = mkdtempSync(join(tmpdir(), 'sf-init-'));
    try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

test('init writes a starter that validates and generates, with security and DR on', inTemp(dir => {
  const out = cli(dir, 'init', 'shop', '--frontend', 'react', '--tenancy', 'shared');
  assert.equal(out.exitCode, 0, out.stderr);
  const config = readFileSync(join(dir, 'shop/config/stackfoundry.config.yaml'), 'utf8');
  assert.match(config, /name: shop\n/);
  assert.match(config, /mode: fullstack\n/);
  assert.match(config, /framework: react\n/);
  assert.match(config, /tenancy:\n  mode: shared\n/);
  assert.match(config, /disasterRecovery:\n  tier: standard\n  restoreDrill: weekly\n/);
  assert.ok(existsSync(join(dir, 'shop/schema/model.jdl')));
  assert.equal(cli(join(dir, 'shop'), 'validate').exitCode, 0);
  const gen = cli(join(dir, 'shop'), 'generate');
  assert.equal(gen.exitCode, 0, gen.stderr);
  assert.ok(existsSync(join(dir, 'shop/security/SECURITY.md')));
  assert.ok(existsSync(join(dir, 'shop/disaster-recovery/dr-plan.md')));
}));

test('init defaults to an API project named after the folder', inTemp(dir => {
  const target = join(dir, 'billing-api');
  mkdirSync(target);
  const out = cli(target, 'init');
  assert.equal(out.exitCode, 0, out.stderr);
  const config = readFileSync(join(target, 'config/stackfoundry.config.yaml'), 'utf8');
  assert.match(config, /name: billing-api\n/);
  assert.match(config, /mode: api\n/);
  assert.doesNotMatch(config, /frontend:|tenancy:/);
}));

test('init never overwrites and refuses bad input', inTemp(dir => {
  assert.equal(cli(dir, 'init', 'app').exitCode, 0);
  const again = cli(dir, 'init', 'app');
  assert.equal(again.exitCode, 1);
  assert.match(again.stderr, /already exists/);
  const busy = join(dir, 'busy');
  mkdirSync(busy);
  writeFileSync(join(busy, 'package.json'), '{}');
  assert.equal(cli(busy, 'init', '--name', 'busy').exitCode, 1, 'a folder with other files is refused');
  assert.equal(cli(dir, 'init', 'x', '--name', 'Bad Name').exitCode, 2);
  assert.equal(cli(dir, 'init', 'x', '--name', '../escape').exitCode, 2);
  assert.equal(cli(dir, 'init', 'x', '--frontend', 'vue').exitCode, 2);
  assert.equal(cli(dir, 'init', 'x', '--tenancy', 'none').exitCode, 2);
  assert.equal(cli(dir, 'init', 'a', 'b').exitCode, 2);
  assert.equal(existsSync(join(dir, 'x')), false, 'nothing is written for a usage error');
}));
