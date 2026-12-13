/** Human and JSON views of a regeneration plan. */
import type { PlannedWrite } from '@teamcodeme/stackfoundry-generator-core';
import { isBlocked, pendingApprovals, type RegenerationPlan } from './pipeline.js';

const count = (p: RegenerationPlan, a: PlannedWrite['action']) => p.writes.writes.filter(w => w.action === a).length;

export function fileSummary(p: RegenerationPlan): string {
  const parts = [`${count(p, 'create')} created`, `${count(p, 'update')} updated`, `${count(p, 'merge')} merged`];
  if (count(p, 'delete')) parts.push(`${count(p, 'delete')} deleted`);
  parts.push(`${count(p, 'unchanged')} unchanged`, `${count(p, 'keep')} kept (yours)`);
  return parts.join(', ');
}

/** Everything a reviewer needs: files, migration, security, API contract, and what still blocks the plan. */
export function planDetails(p: RegenerationPlan, opts: { readonly files: boolean; readonly diff?: boolean }): string[] {
  const out: string[] = [];
  if (opts.files) {
    for (const w of p.writes.writes) {
      if (w.action === 'unchanged' || w.action === 'keep' || w.action === 'conflict') continue;
      out.push(`  ${w.action.padEnd(6)} ${w.path}${w.reason ? `  (${w.reason})` : ''}${w.overwritten !== undefined ? '  (your version is backed up)' : ''}`);
    }
  }
  const m = p.migration;
  if (m.added && !p.firstGeneration) {
    out.push(`Database migration ${m.added.path.split('/').pop()} (${m.steps.length} step(s)):`);
    for (const s of m.steps) {
      const a = p.approvals.find(x => x.id === s.id);
      out.push(`  [${s.safety}] ${s.id}: ${s.summary}${a ? (a.approved ? '  (approved)' : `  (needs --approve ${s.id})`) : ''}`);
    }
    if (m.steps.some(s => s.safety !== 'safe')) out.push('  Apply it with disaster-recovery/migrations/safe-migrate.generated.sh: it takes and verifies a backup first and restores it if the migration fails.');
  }
  for (const h of p.hints) out.push(`  hint: ${h}`);
  for (const e of m.markedForDeletion ?? []) out.push(`Marked @Delete: ${e} leaves the model; this plan removes its generated files and proposes dropping its table (destructive, needs approval). Remove it from the schema once applied.`);
  if (p.security.length) {
    out.push(`Security and disaster recovery: ${p.security.length} change(s)`);
    for (const s of p.security) out.push(`  ${s.effect.padEnd(8)} ${s.setting}: ${JSON.stringify(s.from)} -> ${JSON.stringify(s.to)}${s.effect !== 'weaker' ? '' : s.approval ? `  (wider access: needs --approve ${s.approval} or --approve access)` : p.securityAccepted ? '  (accepted by security.acceptReducedSecurity)' : '  (blocked)'}`);
  }
  const breaking = p.contract.filter(c => c.breaking);
  if (p.contract.length) {
    out.push(`API contract: ${p.contract.length} change(s), ${breaking.length} breaking`);
    for (const c of p.contract) {
      const a = p.approvals.find(x => x.id === c.id);
      out.push(`  ${c.breaking ? 'breaking  ' : 'compatible'} ${c.message}${a ? (a.approved ? '  (approved)' : `  (needs --approve ${c.id})`) : ''}`);
    }
  }
  for (const a of p.approvals.filter(x => x.category === 'layout-move')) out.push(`Layout: ${a.message}${a.approved ? '  (approved)' : `  (needs --approve ${a.id})`}`);
  if (p.writes.conflicts.length) {
    out.push(`Conflicts: ${p.writes.conflicts.length} file(s) changed outside what StackFoundry may overwrite.`);
    for (const c of p.writes.conflicts) {
      out.push(`  ${c.path}: ${c.reason}`);
      if (opts.diff) for (const h of c.hunks ?? []) out.push(`    at line ${h.line}:`, ...h.ours.map(l => `    yours        | ${l}`), ...h.theirs.map(l => `    regenerated  | ${l}`));
    }
    out.push('  Move your changes into a custom file or a stackfoundry-custom zone, or rerun with --force (your versions are backed up under .stackfoundry/backups/).');
  }
  for (const e of p.errors) out.push(`Blocked: ${e}`);
  const pending = pendingApprovals(p);
  if (pending.length) {
    const groups = [...new Set(pending.map(a => a.category))];
    out.push(`Needs approval (${pending.length}): after reviewing, rerun with ${pending.length <= 3 ? pending.map(a => `--approve ${a.id}`).join(' ') : 'one --approve <id> per item above'}, or approve a whole group with ${groups.map(g => `--approve ${g}`).join(' ')}.`);
  }
  for (const u of p.unusedApprovals) out.push(`Note: --approve ${u} matches nothing in this plan.`);
  return out;
}

export function planJson(p: RegenerationPlan, extra: Record<string, unknown>): string {
  return JSON.stringify({
    ...extra,
    fingerprint: p.fingerprint,
    blocked: isBlocked(p),
    writes: p.writes.writes.map(({ content: _c, overwritten, ...w }) => ({ ...w, ...(overwritten !== undefined ? { backedUp: true } : {}) })),
    orphaned: p.writes.orphaned,
    conflicts: p.writes.conflicts.map(c => ({ path: c.path, reason: c.reason, ...(c.hunks ? { hunks: c.hunks } : {}) })),
    migration: { file: p.migration.added?.path ?? null, steps: p.migration.steps, hints: p.hints },
    security: { changes: p.security, accepted: p.securityAccepted },
    contract: p.contract,
    approvals: p.approvals,
    unusedApprovals: p.unusedApprovals,
    errors: p.errors,
  }, null, 2);
}
