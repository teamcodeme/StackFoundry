/** stackfoundry plan: what generate would do, for review. --save writes the plan so apply can check it is still current. */
import { relative, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { isPrepared, parse, prepare } from '../regeneration/command.js';
import { planJson } from '../regeneration/render.js';
import type { CommandResult, Host } from '../utils/result.js';
import { showPlan } from './generate.js';

export function plan(args: readonly string[], host: Host, version: string): CommandResult {
  const { values, positionals } = parse(args, { save: { type: 'string' } });
  const p = prepare(positionals, values, host, version, 'plan');
  if (!isPrepared(p)) return p;
  let saved: string | undefined;
  if (values.save !== undefined) {
    const path = resolve(host.cwd, values.save);
    writeFileSync(path, planJson(p.plan, { stackfoundryPlan: 1, out: p.where, renames: values.rename ?? [], force: values.force === true }) + '\n', { mode: 0o600 });
    saved = relative(host.cwd, path) || path;
  }
  return showPlan(p, { dryRun: false, diff: values.diff === true, ...(saved ? { saved } : {}) });
}
