import { readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { canonicalize } from '@teamcodeme/stackfoundry-compiler';
import {
  MANIFEST_PATH, PROJECT_LAYOUT_VERSION, planWrites, sha256,
  type GeneratedFile, type Manifest, type PlannedWrite,
} from '@teamcodeme/stackfoundry-generator-core';
import { generateNest } from '@teamcodeme/stackfoundry-generator-nest';
import { COMMON, load } from '../utils/load.js';
import { diagText, format, hasErrors, result, UsageError, type CommandResult, type Host } from '../utils/result.js';
import { ProjectFs } from '../utils/write-files.js';

const CONFIG_IN_PROJECT = 'config/stackfoundry.config.yaml';

export function generate(args: readonly string[], host: Host, version: string): CommandResult {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { ...COMMON, out: { type: 'string' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  });
  const fmt = format(values.format, ['human', 'json'], 'human');
  if (values['no-config']) throw new UsageError('generate needs a stackfoundry.config.yaml (it decides the stack, security and DR settings).');
  const l = load(positionals, values, host);
  if (hasErrors(l.diagnostics) || !l.ir) return result(1, '', diagText(l.diagnostics));
  if (!l.config || !l.configPath) throw new UsageError('generate needs a stackfoundry.config.yaml: pass --config or run it in the project directory.');
  const report = l.capabilities!;
  const blocking = report.findings.filter(f => f.status !== 'supported' && f.status !== 'not-applicable');
  if (blocking.length) {
    const lines = blocking.map(f => `  ${f.capability}: ${f.status}${f.phase ? ` (${f.phase})` : ''}${f.note ? ` — ${f.note}` : ''} — needed by ${f.reasons[0]}`);
    return result(1, '', [diagText(l.diagnostics), `Cannot generate yet: the selected provider does not support everything this project asks for.`, ...lines].filter(Boolean).join('\n'));
  }
  const generated = generateNest(l.ir, l.config, { generatorVersion: version });
  if (!generated.ok) return result(1, '', ['Cannot generate:', ...generated.errors.map(e => `  ${e}`)].join('\n'));

  const configDir = dirname(l.configPath);
  const outDir = values.out !== undefined ? resolve(host.cwd, values.out) : basename(configDir) === 'config' ? dirname(configDir) : configDir;
  const fs = new ProjectFs(outDir);
  const configText = readFileSync(l.configPath, 'utf8');
  const irJson = JSON.stringify(canonicalize(l.ir), null, 2) + '\n';
  const files: GeneratedFile[] = [
    ...generated.files,
    { path: CONFIG_IN_PROJECT, ownership: 'custom', content: configText },
    { path: '.stackfoundry/snapshots/ir.json', ownership: 'state', content: irJson },
  ];
  const previous = readManifest(fs.read(MANIFEST_PATH));
  const plan = planWrites(files, p => fs.read(p), previous, {
    layoutVersion: PROJECT_LAYOUT_VERSION,
    generator: { name: 'stackfoundry', version },
    inputs: { irSha256: sha256(irJson), configSha256: sha256(configText) },
  }, { force: values.force === true });

  const count = (a: PlannedWrite['action']) => plan.writes.filter(w => w.action === a).length;
  const changed = plan.writes.filter(w => w.content !== undefined);
  const manifestText = JSON.stringify(plan.manifest, null, 2) + '\n';
  const manifestChanged = fs.read(MANIFEST_PATH) !== manifestText;
  const where = relative(host.cwd, outDir) || '.';
  if (fmt === 'json') {
    const body = { out: where, dryRun: values['dry-run'] === true, writes: plan.writes.map(({ content: _c, ...w }) => w), orphaned: plan.orphaned, conflicts: plan.conflicts.map(c => ({ path: c.path, reason: c.reason })) };
    if (plan.conflicts.length || values['dry-run']) return result(plan.conflicts.length ? 1 : 0, JSON.stringify(body, null, 2));
    apply(fs, changed, manifestChanged ? manifestText : undefined);
    return result(0, JSON.stringify(body, null, 2));
  }
  if (plan.conflicts.length) {
    return result(1, '', [
      `Nothing was written: ${plan.conflicts.length} file(s) changed outside what StackFoundry may overwrite.`,
      ...plan.conflicts.map(c => `  ${c.path}: ${c.reason}`),
      'Move your changes into a custom file or a stackfoundry-custom zone, or rerun with --force to overwrite them.',
    ].join('\n'));
  }
  const summary = `${count('create')} created, ${count('update')} updated, ${count('merge')} merged, ${count('unchanged')} unchanged, ${count('keep')} kept (yours)`;
  const notes = [
    ...(plan.orphaned.length ? [`${plan.orphaned.length} previously generated file(s) are no longer produced and were left in place: ${plan.orphaned.join(', ')}`] : []),
    ...l.diagnostics.length ? [diagText(l.diagnostics)] : [],
  ].join('\n');
  if (values['dry-run']) {
    return result(0, [`Dry run for ${where}: ${summary}.`, ...changed.map(w => `  ${w.action.padEnd(6)} ${w.path}`)].join('\n'), notes);
  }
  apply(fs, changed, manifestChanged ? manifestText : undefined);
  const next = count('create') && !previous ? '\nNext: cp .env.example .env, fill in the secrets, then npm install && npm run build && npm test.' : '';
  return result(0, `Generated ${where} (NestJS, ${PROJECT_LAYOUT_VERSION}): ${summary}.${changed.length === 0 && !manifestChanged ? ' Nothing changed.' : ''}${next}`, notes);
}

function apply(fs: ProjectFs, writes: readonly PlannedWrite[], manifest: string | undefined): void {
  for (const w of writes) fs.write(w.path, w.content!, w.executable);
  if (manifest !== undefined) fs.write(MANIFEST_PATH, manifest);
}

function readManifest(text: string | undefined): Manifest | undefined {
  if (text === undefined) return undefined;
  try {
    const m = JSON.parse(text) as Manifest;
    if (m && m.manifestVersion === 1 && typeof m.files === 'object' && m.files !== null) return m;
  } catch { /* fall through */ }
  throw new UsageError(`${MANIFEST_PATH} is not a StackFoundry manifest; restore it from version control or delete it to start over.`);
}
