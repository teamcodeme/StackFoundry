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

const parts = (p: Prepared) => [{ name: '', where: p.where, fs: p.fs, plan: p.plan }, ...p.services.map(s => ({ ...s, where: p.where === '.' ? s.where : `${p.where}/${s.where}` }))];
const label = (x: { name: string; where: string }) => (x.name ? `service ${x.name} (${x.where})` : x.where);
/** Paths are shown relative to the project root; service files carry their services/<service>/ prefix. */
const prefix = (x: { name: string; where: string }) => (x.name ? `${x.where}/` : '');

/** Print a plan without writing. Exit 1 only when something other than a missing approval blocks it. */
export function showPlan(p: Prepared, opts: { readonly dryRun: boolean; readonly diff: boolean; readonly saved?: string }): CommandResult {
  const all = parts(p);
  const hard = all.some(x => x.plan.writes.conflicts.length > 0 || x.plan.errors.length > 0);
  if (p.fmt === 'json') {
    const root = planJson(p.plan, { out: p.where, dryRun: opts.dryRun });
    if (!p.services.length) return result(hard ? 1 : 0, root);
    const services = Object.fromEntries(p.services.map(s => [s.name, JSON.parse(planJson(s.plan, { out: s.where, dryRun: opts.dryRun })) as unknown]));
    return result(hard ? 1 : 0, JSON.stringify({ ...JSON.parse(root) as object, services }, null, 2));
  }
  const body = [
    ...all.flatMap(x => [`${opts.dryRun ? 'Dry run' : 'Plan'} for ${label(x)}: ${fileSummary(x.plan)}.`, ...planDetails(x.plan, { files: true, diff: opts.diff })]),
    ...(opts.saved ? [`Plan saved to ${opts.saved}: apply it with stackfoundry apply --plan ${opts.saved}`] : []),
  ].join('\n');
  const notes = p.loaded.diagnostics.length ? diagText(p.loaded.diagnostics) : '';
  return hard ? result(1, '', body) : result(0, body, notes);
}

export function applyPrepared(p: Prepared, host: Host, version: string, diff: boolean): CommandResult {
  const all = parts(p);
  const blocked = all.filter(x => isBlocked(x.plan));
  if (blocked.length) {
    if (p.fmt === 'json') return result(1, planJson(p.plan, { out: p.where, dryRun: false, applied: false, blockedParts: blocked.map(x => x.where) }));
    const conflicts = blocked.reduce((n, x) => n + x.plan.writes.conflicts.length, 0);
    const lead = conflicts ? `Nothing was written: ${conflicts} file(s) changed outside what StackFoundry may overwrite.` : 'Nothing was written: the plan is blocked.';
    return result(1, '', [lead, ...blocked.flatMap(x => [`${label(x)}:`, ...planDetails(x.plan, { files: false, diff })])].join('\n'));
  }
  // Services first, the root (gateway, workflows, manifest) last: an interrupted apply converges when rerun.
  const outcomes = [...all.slice(1), all[0]!].map(x => ({ x, applied: applyPlan(x.fs, x.plan, { now: new Date(), version }) }));
  const rootApplied = outcomes[outcomes.length - 1]!.applied;
  if (p.fmt === 'json') return result(0, planJson(p.plan, { out: p.where, dryRun: false, applied: true, changelog: rootApplied.changelog ?? null }));
  const plan = p.plan;
  const changed = outcomes.some(o => o.applied.changed);
  const next = plan.firstGeneration
    ? (p.services.length
      ? '\nNext: for each service, cp services/<service>/.env.example services/<service>/.env and fill in the secrets; then bash infrastructure/docker/topology.generated.sh up (see docs/topology.generated.md).'
      : '\nNext: cp .env.example .env, fill in the secrets, then npm install && npm run build && npm test.')
    : '';
  const migrate = all.filter(x => x.plan.migration.added && !x.plan.firstGeneration).map(x => `\nNew migration ${prefix(x)}${x.plan.migration.added!.path}: review it, then run disaster-recovery/migrations/safe-migrate.generated.sh${x.name ? ` in ${x.where}` : ''}.`).join('');
  const backups = outcomes.filter(o => o.applied.backups).map(o => `\nYour overwritten versions are in ${prefix(o.x)}${o.applied.backups}/.`).join('');
  const notes = [
    ...all.flatMap(x => x.plan.writes.writes.filter(w => w.action === 'orphan').map(w => `Left in place: ${prefix(x)}${w.path} (${w.reason})`)),
    ...p.loaded.diagnostics.length ? [diagText(p.loaded.diagnostics)] : [],
  ].join('\n');
  const api = ({ golang: 'Go', java: 'Java' } as Record<string, string>)[p.loaded.config?.backend.language ?? ''] ?? 'NestJS';
  const stack = p.services.length
    ? `gateway + ${p.services.length} ${api} service${p.services.length > 1 ? 's' : ''}`
    : p.loaded.config?.mode === 'fullstack' ? `${api} + ${({ react: 'React', nextjs: 'Next.js' } as Record<string, string>)[p.loaded.config.frontend?.framework ?? ''] ?? 'Angular'}` : api;
  const summary = p.services.length ? all.map(x => `${label(x)}: ${fileSummary(x.plan)}`).join('; ') : fileSummary(plan);
  return result(0, [
    `Generated ${p.where} (${stack}, ${PROJECT_LAYOUT_VERSION}): ${summary}.${changed ? '' : ' Nothing changed.'}${next}${migrate}${backups}`,
    ...all.flatMap(x => planDetails(x.plan, { files: false })),
  ].join('\n'), notes);
}
