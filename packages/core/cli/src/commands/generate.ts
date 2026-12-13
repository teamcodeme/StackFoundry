/**
 * generate = plan + apply in one step (P2 behaviour, P3 engine). `--dry-run` stops after the plan. `plan` and
 * `apply` split the two steps for review: `plan --save plan.json`, then `apply --plan plan.json`.
 */
import { PROJECT_LAYOUT_VERSION } from '@teamcodeme/stackfoundry-generator-core';
import { applyPlan } from '../regeneration/apply.js';
import { isPrepared, parse, prepare, type Prepared } from '../regeneration/command.js';
import { isBlocked } from '../regeneration/pipeline.js';
import { fileSummary, planDetails, planJson } from '../regeneration/render.js';
import { diagText, result, type CommandResult, type Host } from '../utils/result.js';

export function generate(args: readonly string[], host: Host, version: string): CommandResult {
  const { values, positionals } = parse(args, { 'dry-run': { type: 'boolean' } });
  const p = prepare(positionals, values, host, version, 'generate');
  if (!isPrepared(p)) return p;
  if (values['dry-run']) return showPlan(p, { dryRun: true, diff: values.diff === true });
  return applyPrepared(p, host, version, values.diff === true);
}

/** Print a plan without writing. Exit 1 only when something other than a missing approval blocks it. */
export function showPlan(p: Prepared, opts: { readonly dryRun: boolean; readonly diff: boolean; readonly saved?: string }): CommandResult {
  const { plan, where } = p;
  const hard = plan.writes.conflicts.length > 0 || plan.errors.length > 0;
  if (p.fmt === 'json') return result(hard ? 1 : 0, planJson(plan, { out: where, dryRun: opts.dryRun }));
  const head = `${opts.dryRun ? 'Dry run' : 'Plan'} for ${where}: ${fileSummary(plan)}.`;
  const body = [head, ...planDetails(plan, { files: true, diff: opts.diff }), ...(opts.saved ? [`Plan saved to ${opts.saved}: apply it with stackfoundry apply --plan ${opts.saved}`] : [])].join('\n');
  const notes = p.loaded.diagnostics.length ? diagText(p.loaded.diagnostics) : '';
  return hard ? result(1, '', body) : result(0, body, notes);
}

export function applyPrepared(p: Prepared, host: Host, version: string, diff: boolean): CommandResult {
  const { plan, where, fs } = p;
  if (isBlocked(plan)) {
    if (p.fmt === 'json') return result(1, planJson(plan, { out: where, dryRun: false, applied: false }));
    const lead = plan.writes.conflicts.length ? `Nothing was written: ${plan.writes.conflicts.length} file(s) changed outside what StackFoundry may overwrite.` : 'Nothing was written: the plan is blocked.';
    return result(1, '', [lead, ...planDetails(plan, { files: false, diff })].join('\n'));
  }
  const applied = applyPlan(fs, plan, { now: new Date(), version });
  if (p.fmt === 'json') return result(0, planJson(plan, { out: where, dryRun: false, applied: true, changelog: applied.changelog ?? null }));
  const next = plan.firstGeneration ? '\nNext: cp .env.example .env, fill in the secrets, then npm install && npm run build && npm test.' : '';
  const details = planDetails(plan, { files: false });
  const migrate = plan.migration.added && !plan.firstGeneration ? `\nNew migration ${plan.migration.added.path}: review it, then run disaster-recovery/migrations/safe-migrate.generated.sh.` : '';
  const backups = applied.backups ? `\nYour overwritten versions are in ${applied.backups}/.` : '';
  const notes = [
    ...plan.writes.writes.filter(w => w.action === 'orphan').map(w => `Left in place: ${w.path} (${w.reason})`),
    ...p.loaded.diagnostics.length ? [diagText(p.loaded.diagnostics)] : [],
  ].join('\n');
  return result(0, [
    `Generated ${where} (${p.loaded.config?.mode === 'fullstack' ? `NestJS + ${({ react: 'React', nextjs: 'Next.js' } as Record<string, string>)[p.loaded.config.frontend?.framework ?? ''] ?? 'Angular'}` : 'NestJS'}, ${PROJECT_LAYOUT_VERSION}): ${fileSummary(plan)}.${applied.changed ? '' : ' Nothing changed.'}${next}${migrate}${backups}`,
    ...details,
  ].join('\n'), notes);
}
