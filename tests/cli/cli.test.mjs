import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../../packages/core/cli/dist/index.js';

const fixtures = new URL('../fixtures/dialects/', import.meta.url);
function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-cli-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const cli = (dir, ...args) => run(args, '0.0.0', { cwd: dir });

test('validate: explicit files, human output and exit codes', () => {
  const dir = project({ 'a.jdl': 'entity A { name String }', 'bad.gdl': 'entity B { strng x }' });
  try {
    const good = cli(dir, 'validate', 'a.jdl');
    assert.equal(good.exitCode, 0);
    assert.equal(good.stdout, 'OK: 1 entity, 0 enums, 0 relationships from 1 file.');
    const bad = cli(dir, 'validate', 'bad.gdl');
    assert.equal(bad.exitCode, 1);
    assert.match(bad.stderr, /^bad\.gdl:1:12 error NK3005: Unknown type 'strng'\./);
    assert.equal(cli(dir, 'validate', 'missing.jdl').exitCode, 1);
    assert.equal(cli(dir, 'validate').exitCode, 2); // nothing to validate
    assert.equal(cli(dir, 'validate', '--format', 'xml', 'a.jdl').exitCode, 2);
    assert.equal(cli(dir, 'validate', '--bogus').exitCode, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('validate: config discovery, schema directories and capability errors', () => {
  const dir = project({
    'stackfoundry.config.yaml': 'configVersion: 1\nproject: { name: shop }\nschema: [domain]\nbackend: { language: golang, framework: gin-kratos, provider: go-duck }\n',
    'domain/model.gdl': 'entity Car { string make }',
    'domain/nested/more.jdl': 'entity Owner { name String }',
  });
  try {
    const r = cli(dir, 'validate', '--format', 'json');
    assert.equal(r.exitCode, 1);
    const body = JSON.parse(r.stdout);
    assert.deepEqual(body.files, ['domain/model.gdl', 'domain/nested/more.jdl']);
    assert.deepEqual(body.diagnostics.map(d => d.code), ['NK5101']); // go-duck cannot issue its own JWTs
    writeFileSync(join(dir, 'stackfoundry.config.yaml'), readFileSync(join(dir, 'stackfoundry.config.yaml'), 'utf8') + 'auth: { mode: keycloak }\n');
    const fixed = JSON.parse(cli(dir, 'validate', '--format', 'json').stdout);
    assert.equal(fixed.ok, true);
    assert.equal(fixed.generationReady, false);
    assert.equal(cli(dir, 'validate', '--no-config', 'domain').exitCode, 0);
    assert.equal(cli(dir, 'validate', '--config', 'nope.yaml').exitCode, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inspect: JSON IR, canonical form and human summary', () => {
  const dir = project({ 'a.gdl': '@Audited entity Car { string(10) make required }\nopen Car(read)' });
  try {
    const json = JSON.parse(cli(dir, 'inspect', 'a.gdl').stdout);
    assert.equal(json.ir.irVersion, 1);
    assert.equal(json.ir.entities[0].span.file, 'a.gdl');
    assert.equal(json.capabilities, null);
    const canonical = JSON.parse(cli(dir, 'inspect', '--canonical', 'a.gdl').stdout);
    assert.equal(canonical.ir.entities[0].span, undefined);
    const human = cli(dir, 'inspect', '--format', 'human', 'a.gdl').stdout;
    assert.match(human, /entity Car \[audited, open\(read\)\]\n  make: string required/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('convert: stdout, --out, loss handling and input protection', () => {
  const dir = project({});
  copyFileSync(new URL('gdl/go-duck-showcase.gdl', fixtures), join(dir, 's.gdl'));
  copyFileSync(new URL('equivalent/blog.jdl', fixtures), join(dir, 'blog.jdl'));
  try {
    const out = cli(dir, 'convert', 'blog.jdl', '--to', 'gdl');
    assert.equal(out.exitCode, 0);
    assert.match(out.stdout, /^\/\/ Converted from JDL by stackfoundry convert/);
    assert.match(out.stderr, /NK6002/);
    const lossy = cli(dir, 'convert', 's.gdl', '--to', 'jdl', '--out', 's.jdl');
    assert.equal(lossy.exitCode, 1);
    assert.match(lossy.stderr, /Nothing was written/);
    assert.equal(cli(dir, 'convert', 's.gdl', '--to', 'jdl', '--out', 's.jdl', '--allow-loss').exitCode, 0);
    assert.equal(cli(dir, 'validate', 's.jdl').exitCode, 0);
    assert.equal(cli(dir, 'convert', 'blog.jdl', '--to', 'jdl', '--out', 'blog.jdl').exitCode, 2);
    assert.equal(cli(dir, 'convert', 'blog.jdl').exitCode, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real executable separates stdout and stderr', () => {
  const r = spawnSync(process.execPath, ['packages/core/cli/bin/stackfoundry.mjs', 'validate', 'tests/fixtures/dialects/jdl/store.jdl'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^OK: 4 entities, 2 enums, 3 relationships from 1 file, 1 warning\.\n$/);
  assert.match(r.stderr, /NK4101/);
});
