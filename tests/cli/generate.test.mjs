import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const demo = new URL('../fixtures/generator/demo-store/', import.meta.url);
const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });

/** A copy of the demo-store fixture: config/, jdl/, gdl/ in a temp project root. */
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-gen-'));
  cpSync(demo, dir, { recursive: true });
  return dir;
}
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');

test('generate: writes the project in place, then regenerating changes nothing', () => {
  const dir = project();
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /^Generated \. \(NestJS, stackfoundry-project-v1\): \d+ created, 0 updated/);
    for (const f of ['apps/api/src/main.ts', 'security/SECURITY.md', 'disaster-recovery/dr-plan.md', '.stackfoundry/manifest.json', '.stackfoundry/snapshots/ir.json']) {
      assert.ok(existsSync(at(dir, f)), f);
    }
    assert.ok(statSync(at(dir, 'disaster-recovery/backup/backup.generated.sh')).mode & 0o100, 'scripts are executable');
    const manifest = JSON.parse(read(dir, '.stackfoundry/manifest.json'));
    assert.equal(manifest.layoutVersion, 'stackfoundry-project-v1');
    assert.equal(manifest.files['config/stackfoundry.config.yaml'].ownership, 'custom');

    const again = cli(dir, 'generate');
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, / 0 created, 0 updated, 0 merged, \d+ unchanged, \d+ kept \(yours\)\. Nothing changed\.$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generate: the summary names the language of the service and the web framework', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-go-web-'));
  try {
    cpSync(new URL('../fixtures/generator/go-fullstack-store/', import.meta.url), dir, { recursive: true });
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(r.stdout, /^Generated \. \(Go \+ Angular, stackfoundry-project-v1\)/);
    assert.ok(!existsSync(at(dir, 'apps/api/package.json')));
    for (const f of ['apps/web/Dockerfile.generated', '.github/workflows/ci.generated.yml']) assert.doesNotMatch(read(dir, f), /apps\/api\/package\.json/, f);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generate: your files and merge zones survive; edits to generated files are conflicts', () => {
  const dir = project();
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const custom = 'apps/api/src/app.module.ts';
    writeFileSync(at(dir, custom), read(dir, custom) + '// my change\n');
    const readme = read(dir, 'README.md').replace(/(<!-- stackfoundry-custom-start readme -->\n)/, '$1My notes.\n');
    writeFileSync(at(dir, 'README.md'), readme);
    const pkg = JSON.parse(read(dir, 'package.json'));
    pkg.scripts.seed = 'node seed.js';
    writeFileSync(at(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

    const kept = cli(dir, 'generate');
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.match(read(dir, custom), /\/\/ my change\n$/);
    assert.match(read(dir, 'README.md'), /stackfoundry-custom-start readme -->\nMy notes\.\n/);
    assert.equal(JSON.parse(read(dir, 'package.json')).scripts.seed, 'node seed.js');

    const generated = 'apps/api/src/app.module.generated.ts';
    const original = read(dir, generated);
    writeFileSync(at(dir, generated), original + '// hand edit\n');
    const conflict = cli(dir, 'generate');
    assert.equal(conflict.exitCode, 1);
    assert.match(conflict.stderr, /Nothing was written: 1 file\(s\)/);
    assert.match(conflict.stderr, /app\.module\.generated\.ts: edited since it was generated/);
    assert.match(read(dir, generated), /hand edit/);

    const dry = cli(dir, 'generate', '--dry-run', '--force');
    assert.equal(dry.exitCode, 0);
    assert.match(dry.stdout, /update +apps\/api\/src\/app\.module\.generated\.ts/);
    assert.match(read(dir, generated), /hand edit/, 'dry run writes nothing');

    assert.equal(cli(dir, 'generate', '--force').exitCode, 0);
    assert.equal(read(dir, generated), original);
    assert.match(read(dir, custom), /\/\/ my change\n$/, '--force never touches your files');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generate: json output, --out and the capability gate', () => {
  const dir = project();
  const out = mkdtempSync(join(tmpdir(), 'stackfoundry-out-'));
  try {
    const json = cli(dir, 'generate', '--dry-run', '--format', 'json');
    assert.equal(json.exitCode, 0);
    const body = JSON.parse(json.stdout);
    assert.equal(body.dryRun, true);
    assert.deepEqual([...new Set(body.writes.map(w => w.action))].sort(), ['create', 'keep']);
    assert.ok(!existsSync(at(dir, 'apps')));

    assert.equal(cli(dir, 'generate', '--out', out).exitCode, 0);
    assert.ok(existsSync(join(out, 'apps/api/src/main.ts')));

    writeFileSync(at(dir, 'config/stackfoundry.config.yaml'), read(dir, 'config/stackfoundry.config.yaml').replace(/^auth:\n  mode: \w+\n/m, 'auth:\n  mode: local\n'));
    const gated = cli(dir, 'generate');
    assert.equal(gated.exitCode, 1);
    assert.match(gated.stderr, /auth\.local/);
    assert.equal(cli(dir, 'generate', '--no-config', 'jdl').exitCode, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('generate: refuses to write through symlinks', () => {
  const dir = project();
  const elsewhere = mkdtempSync(join(tmpdir(), 'stackfoundry-elsewhere-'));
  try {
    mkdirSync(at(dir, 'apps'));
    symlinkSync(elsewhere, at(dir, 'apps/api'));
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /Refusing to write: refusing to follow symlink at 'apps\/api'/);
    assert.ok(!existsSync(join(elsewhere, 'src')), 'nothing written outside the project');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});
