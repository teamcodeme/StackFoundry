/**
 * stackfoundry apply: run the regeneration and write it. With --plan, the saved plan must still match: if the
 * schema, the config, the project files or StackFoundry itself changed since `plan --save`, nothing is written.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isPrepared, parse, prepare } from '../regeneration/command.js';
import { UsageError, result, type CommandResult, type Host } from '../utils/result.js';
import { applyPrepared } from './generate.js';

interface SavedPlan { readonly stackfoundryPlan: 1; readonly fingerprint: string; readonly renames: readonly string[]; readonly force: boolean }

export function apply(args: readonly string[], host: Host, version: string): CommandResult {
  const { values, positionals } = parse(args, { plan: { type: 'string' } });
  let saved: SavedPlan | undefined;
  if (values.plan !== undefined) {
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(resolve(host.cwd, values.plan), 'utf8')); } catch { throw new UsageError(`--plan ${values.plan} is not a readable plan file (stackfoundry plan --save).`); }
    const s = parsed as SavedPlan;
    if (s?.stackfoundryPlan !== 1 || typeof s.fingerprint !== 'string' || !Array.isArray(s.renames)) throw new UsageError(`--plan ${values.plan} is not a StackFoundry plan file.`);
    if (values.rename?.length || values.force) throw new UsageError('--rename and --force come from the saved plan; plan again to change them.');
    saved = s;
  }
  const p = prepare(positionals, { ...values, ...(saved ? { rename: saved.renames, force: saved.force } : {}) }, host, version, 'apply');
  if (!isPrepared(p)) return p;
  if (saved && saved.fingerprint !== p.plan.fingerprint) {
    return result(1, '', 'Nothing was written: the saved plan is stale (the schema, config, project files or StackFoundry changed since it was made). Run stackfoundry plan again and review it.');
  }
  return applyPrepared(p, host, version, values.diff === true);
}
