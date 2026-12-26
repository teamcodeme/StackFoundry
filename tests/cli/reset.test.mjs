// stackfoundry reset (P5, go-duck --reset): put files back exactly as generated, with backups of your versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-reset-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  return dir;
}
const GEN = 'apps/api/src/bootstrap/bootstrap.generated.ts';
const MAIN = 'apps/api/src/main.ts';

test('reset: edited generated and scaffolded files go back, with backups; nothing else is touched', () => {
  const dir = project('demo-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const pristineGen = read(dir, GEN);
    const pristineMain = read(dir, MAIN);
    writeFileSync(at(dir, GEN), pristineGen + '\n// my edit\n');
    writeFileSync(at(dir, MAIN), pristineMain + '\n// my main\n');
    // generate refuses the edited generated file; your own file stays yours.
    assert.equal(cli(dir, 'generate').exitCode, 1);
    const dry = cli(dir, 'reset', GEN, '--dry-run');
    assert.equal(dry.exitCode, 0, dry.stderr);
    assert.match(read(dir, GEN), /my edit/, 'a dry run writes nothing');
    const r = cli(dir, 'reset', GEN, 'apps/api/src/main.ts');
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(read(dir, GEN), pristineGen);
    assert.equal(read(dir, MAIN), pristineMain);
    const backups = readdirSync(at(dir, '.stackfoundry/backups'));
    assert.equal(backups.length, 1);
    assert.match(read(dir, `.stackfoundry/backups/${backups[0]}/${GEN}`), /my edit/);
    assert.match(read(dir, `.stackfoundry/backups/${backups[0]}/${MAIN}`), /my main/);
    // After a reset the project regenerates cleanly, and an edit elsewhere is left alone by a folder reset.
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const other = 'apps/api/src/health/health.controller.generated.ts';
    writeFileSync(at(dir, other), read(dir, other) + '\n// keep\n');
    writeFileSync(at(dir, GEN), pristineGen + '\n// again\n');
    assert.equal(cli(dir, 'reset', 'apps/api/src/bootstrap').exitCode, 1, 'the other edit still blocks, as in generate');
    assert.match(read(dir, GEN), /again/, 'a blocked reset writes nothing');
    assert.equal(cli(dir, 'reset', 'apps/api/src/bootstrap/', 'apps/api/src/health/').exitCode, 0);
    assert.equal(read(dir, GEN), pristineGen);
    assert.doesNotMatch(read(dir, other), /keep/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reset: refuses unsafe, unknown and state paths, and migrations are never reset', () => {
  const dir = project('demo-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    for (const [args, why] of [
      [[], /at least one file or folder/],
      [['.'], /not the whole project/],
      [['../outside.ts'], /must be inside the project/],
      [['.stackfoundry/manifest.json'], /never touches \.stackfoundry/],
      [['apps/api/src/nope.ts'], /does not generate 'apps\/api\/src\/nope\.ts'/],
      [['README.md', '--force'], /takes no --force/],
    ]) {
      const r = cli(dir, 'reset', ...args);
      assert.equal(r.exitCode, 2, args.join(' '));
      assert.match(r.stderr, why);
    }
    const migrations = readdirSync(at(dir, 'apps/api/src/database/migrations')).filter(f => /^\d{4}-/.test(f));
    const m = `apps/api/src/database/migrations/${migrations[0]}`;
    writeFileSync(at(dir, m), read(dir, m) + '\n// tampered\n');
    const r = cli(dir, 'reset', 'apps/api/src/database/migrations/');
    assert.notEqual(r.exitCode, 0, 'an edited migration is a conflict, never reset');
    assert.match(read(dir, m), /tampered/);
    assert.ok(existsSync(at(dir, '.stackfoundry/manifest.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
