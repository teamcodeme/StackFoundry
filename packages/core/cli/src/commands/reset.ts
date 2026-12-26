/**
 * stackfoundry reset <path>... (P5, go-duck `--reset`): put files back exactly as the generator writes them now.
 * Generated and shared files lose your edits (merge zones included), your own files go back to their scaffold.
 * Everything else regenerates as usual, so a reset never skips a pending migration or approval. Your versions are
 * saved under .stackfoundry/backups/<n>/ first. --dry-run shows what would be reset.
 */
import { posix } from 'node:path';
import { resetMatches } from '@teamcodeme/stackfoundry-generator-core';
import { isPrepared, parse, prepare, type Prepared } from '../regeneration/command.js';
import { UsageError, result, type CommandResult, type Host } from '../utils/result.js';
import { applyPrepared, showPlan } from './generate.js';

/** A project-relative path: forward slashes, no '..', not absolute, not the project root. */
export function normalizeResetPath(raw: string): string {
  const slash = raw.replace(/\\/g, '/');
  const dir = slash.endsWith('/');
  const n = posix.normalize(slash).replace(/^\.\//, '');
  if (!n || n === '.' || n === './' || n === '/') throw new UsageError('reset needs files or folders inside the project, not the whole project.');
  if (posix.isAbsolute(n) || n === '..' || n.startsWith('../')) throw new UsageError(`reset path '${raw}' must be inside the project.`);
  if (n === '.stackfoundry' || n.startsWith('.stackfoundry/')) throw new UsageError('reset never touches .stackfoundry/ (the regeneration state).');
  return dir && !n.endsWith('/') ? `${n}/` : n;
}

export function reset(args: readonly string[], host: Host, version: string): CommandResult {
  const { values, positionals } = parse(args, { 'dry-run': { type: 'boolean' } });
  if (!positionals.length) throw new UsageError('reset needs at least one file or folder (for example apps/api/src/product/).');
  if (values.force || values.rename?.length) throw new UsageError('reset takes no --force or --rename; run generate for those.');
  const paths = positionals.map(normalizeResetPath);
  // A folder may be named without its trailing slash.
  const p = prepare([], { ...values, reset: paths.flatMap(x => (x.endsWith('/') ? [x] : [x, `${x}/`])) }, host, version, 'reset');
  if (!isPrepared(p)) return p;
  const unmatched = positionals.filter((raw, i) => !touched(p).some(path => resetMatches([paths[i]!, `${paths[i]!.replace(/\/$/, '')}/`], path)));
  if (unmatched.length) throw new UsageError(`reset: StackFoundry does not generate ${unmatched.map(u => `'${u}'`).join(', ')} (or it no longer exists on disk).`);
  return values['dry-run'] ? showPlan(p, { dryRun: true, diff: values.diff === true }) : applyPrepared(p, host, version, values.diff === true);
}

/** Every file a part of the plan produces that exists now, with service files under services/<service>/. */
function touched(p: Prepared): string[] {
  return [
    ...p.plan.writes.writes.filter(w => w.action !== 'create').map(w => w.path),
    ...p.services.flatMap(s => s.plan.writes.writes.filter(w => w.action !== 'create').map(w => `${s.where}/${w.path}`)),
  ];
}
