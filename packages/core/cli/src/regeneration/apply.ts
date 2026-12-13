/**
 * Applying a plan: the only place the regeneration pipeline writes. Order matters for recovery: your overwritten
 * versions are backed up first, then files, baselines and snapshots are written, the manifest last, so an
 * interrupted apply converges when it is rerun. Every apply that changes something gets a changelog entry.
 */
import { BASELINE_DIR, MANIFEST_PATH, baselinePath } from '@teamcodeme/stackfoundry-generator-core';
import type { ProjectFs } from '../utils/write-files.js';
import { isBlocked, type RegenerationPlan } from './pipeline.js';
import { BACKUPS_DIR, CHANGELOG_DIR } from './state.js';

export interface Applied {
  /** Changelog entry written, e.g. .stackfoundry/changelog/0003.json (undefined when nothing changed). */
  readonly changelog?: string;
  /** Where your overwritten versions were saved (--force). */
  readonly backups?: string;
  readonly changed: boolean;
}

export function applyPlan(fs: ProjectFs, plan: RegenerationPlan, meta: { readonly now: Date; readonly version: string }): Applied {
  if (isBlocked(plan)) throw new Error('refusing to apply a blocked plan');
  const w = plan.writes;
  const changes = w.writes.filter(x => x.content !== undefined || x.action === 'delete');
  const referenced = new Set(w.baselines.keys());
  const staleBaselines = fs.list(BASELINE_DIR).filter(n => n.endsWith('.baseline') && !referenced.has(n.slice(0, -'.baseline'.length)));
  const missingBaselines = [...w.baselines].filter(([hash]) => fs.read(baselinePath(hash)) === undefined);
  const changed = changes.length > 0 || plan.manifestChanged || staleBaselines.length > 0 || missingBaselines.length > 0;
  if (!changed) return { changed: false };

  const seq = String(fs.list(CHANGELOG_DIR).filter(n => /^\d{4,}\.json$/.test(n)).length + 1).padStart(4, '0');
  const overwritten = w.writes.filter(x => x.overwritten !== undefined);
  const backups = overwritten.length ? `${BACKUPS_DIR}/${seq}` : undefined;
  for (const x of overwritten) fs.write(`${backups}/${x.path}`, x.overwritten!);

  for (const x of changes) {
    if (x.action === 'delete') fs.remove(x.path);
    else fs.write(x.path, x.content!, x.executable);
  }
  for (const [hash, text] of missingBaselines) fs.write(baselinePath(hash), text);
  for (const name of staleBaselines) fs.remove(`${BASELINE_DIR}/${name}`);
  if (plan.manifestChanged) fs.write(MANIFEST_PATH, plan.manifestText);

  const count = (a: string) => w.writes.filter(x => x.action === a).length;
  const changelog = `${CHANGELOG_DIR}/${seq}.json`;
  fs.write(changelog, JSON.stringify({
    changelogVersion: 1,
    seq: Number(seq),
    appliedAt: meta.now.toISOString(),
    generator: { name: 'stackfoundry', version: meta.version },
    inputs: w.manifest.inputs,
    fingerprint: plan.fingerprint,
    files: Object.fromEntries(['create', 'update', 'merge', 'delete', 'orphan'].map(a => [a, count(a)])),
    migration: plan.migration.added ? { file: plan.migration.added.path, steps: plan.migration.steps.map(s => ({ id: s.id, safety: s.safety })) } : null,
    approvals: plan.approvals.map(a => a.id),
    security: plan.security,
    securityAccepted: plan.security.some(s => s.effect === 'weaker') ? plan.securityAccepted : undefined,
    breakingApi: plan.contract.filter(c => c.breaking).map(c => c.id),
    forced: overwritten.map(x => x.path),
    ...(backups ? { backups } : {}),
  }, null, 2) + '\n');
  return { changelog, changed: true, ...(backups ? { backups } : {}) };
}
