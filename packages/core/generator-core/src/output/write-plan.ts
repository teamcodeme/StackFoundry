import { createHash } from 'node:crypto';
import type { Ownership } from '../layout/entity-layout.js';
import { threeWayMerge, type MergeConflict } from '../merge/three-way.js';
import { mergeZones, readZones, stripZones } from './merge-zones.js';
import { mergePackageJson } from './package-json.js';

/** One file a generator wants on disk. Paths are project-relative, POSIX, already validated against the layout. */
export interface GeneratedFile {
  readonly path: string;
  readonly ownership: Exclude<Ownership, 'external-provider'>;
  readonly content: string;
  readonly executable?: boolean;
  /**
   * Written once, then never changed (applied database migrations). Regenerating must reproduce it byte for byte;
   * a different content, or an edit on disk, is a conflict that --force does not override.
   */
  readonly immutable?: boolean;
}

export const MANIFEST_PATH = '.stackfoundry/manifest.json';
/** Content-addressed copies of what StackFoundry last generated for each shared file: the base of the 3-way merge. */
export const BASELINE_DIR = '.stackfoundry/baselines';
export const baselinePath = (hash: string): string => `${BASELINE_DIR}/${hash}.baseline`;

export interface ManifestEntry {
  readonly ownership: GeneratedFile['ownership'];
  /** sha256 of the content the generator wrote (for shared files: with merge zones emptied). */
  readonly sha256: string;
  /** Shared files: sha256 of the full generated text, stored under .stackfoundry/baselines/ (manifest v2). */
  readonly baseline?: string;
  readonly immutable?: true;
  /** Custom files: StackFoundry created this file from its scaffold (sha256 is the scaffold's hash). */
  readonly scaffolded?: true;
}

export interface Manifest {
  /** 1: Phase 2 (no baselines). 2: Phase 3 (baselines for shared files, immutable entries). Both are read. */
  readonly manifestVersion: 1 | 2;
  readonly layoutVersion: string;
  readonly generator: { readonly name: string; readonly version: string };
  readonly inputs: { readonly irSha256: string; readonly configSha256: string };
  readonly files: Readonly<Record<string, ManifestEntry>>;
}

/**
 * create: new file. update: generated file changed (and you had not edited it). merge: shared file regenerated with
 * your edits merged in (3-way). unchanged: identical. keep: custom file you own, never touched. delete: a generated
 * file the model no longer produces (or an unedited scaffold), unedited. orphan: no longer produced but yours or edited, so left in place.
 * conflict: you edited bytes the generator owns, or both sides changed the same lines; nothing is written while
 * conflicts remain unless forced.
 */
export type WriteAction = 'create' | 'update' | 'merge' | 'unchanged' | 'keep' | 'delete' | 'orphan' | 'conflict';

export interface PlannedWrite {
  readonly path: string;
  readonly ownership: GeneratedFile['ownership'];
  readonly action: WriteAction;
  /** Final content to write (absent for keep/unchanged/delete/orphan/conflict). */
  readonly content?: string;
  readonly executable: boolean;
  readonly reason?: string;
  /** Conflicting regions of a shared file (3-way merge). */
  readonly hunks?: readonly MergeConflict[];
  /** With --force: your version of a file that is about to be overwritten (saved under .stackfoundry/backups/). */
  readonly overwritten?: string;
}

export interface WritePlan {
  readonly writes: readonly PlannedWrite[];
  readonly manifest: Manifest;
  /** Baseline texts by sha256, for every shared file of this generation. */
  readonly baselines: ReadonlyMap<string, string>;
  /** Paths of delete and orphan writes. */
  readonly orphaned: readonly string[];
  readonly conflicts: readonly PlannedWrite[];
}

export interface PlanOptions {
  /** Overwrite edited generated files and resolve shared-file conflicts in the generator's favour (zones still kept). */
  readonly force?: boolean;
  /** Read a baseline by hash (undefined when missing: the merge then falls back to the merge-zone rules). */
  readonly readBaseline?: (hash: string) => string | undefined;
  /**
   * stackfoundry reset (P5): files, or folders ending in '/', put back exactly as the generator writes them now:
   * generated and shared files lose your edits (zones too), your own files go back to their scaffold. Your versions
   * are saved under .stackfoundry/backups/. Immutable files (migrations) and state files are never reset.
   */
  readonly reset?: readonly string[];
}

/** Whether a path is named by one of the reset paths (a file, or a folder ending in '/'). */
export function resetMatches(reset: readonly string[], path: string): boolean {
  // '' (internal only: a whole service of a topology) matches everything.
  return reset.some(r => r === '' || r === path || (r.endsWith('/') && path.startsWith(r)));
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Hash of what the generator owns in a file. */
function ownedHash(ownership: GeneratedFile['ownership'], content: string, path: string): string {
  if (ownership !== 'shared') return sha256(content);
  if (path.endsWith('package.json')) return 'json';
  return sha256(stripZones(content));
}

const byPath = <T extends { readonly path: string }>(a: T, b: T) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * Decide, without touching the disk, what happens to every file. `read` returns the current content or undefined.
 * Pure and deterministic: the same inputs give the same plan. This is the only create/update pipeline: a first
 * generation is a plan against an empty project and no previous manifest.
 */
export function planWrites(
  files: readonly GeneratedFile[],
  read: (path: string) => string | undefined,
  previous: Manifest | undefined,
  meta: Omit<Manifest, 'files' | 'manifestVersion'>,
  options: PlanOptions = {},
): WritePlan {
  const writes: PlannedWrite[] = [];
  const entries: Record<string, ManifestEntry> = {};
  const baselines = new Map<string, string>();
  const seen = new Set<string>();
  const force = options.force === true;
  for (const f of [...files].sort(byPath)) {
    if (seen.has(f.path)) throw new Error(`generator produced ${f.path} twice`);
    seen.add(f.path);
    const executable = f.executable === true;
    const current = read(f.path);
    const before = previous?.files[f.path];
    const w = (action: WriteAction, extra: Partial<Pick<PlannedWrite, 'content' | 'reason' | 'hunks' | 'overwritten'>> = {}): void => {
      writes.push({ path: f.path, ownership: f.ownership, action, executable, ...extra });
    };
    if (options.reset?.length && !f.immutable && f.ownership !== 'state' && current !== undefined && resetMatches(options.reset, f.path)) {
      const isJson = f.ownership === 'shared' && f.path.endsWith('package.json');
      if (f.ownership === 'custom') entries[f.path] = { ownership: 'custom', sha256: sha256(f.content), scaffolded: true };
      else if (f.ownership === 'shared') {
        entries[f.path] = { ownership: 'shared', sha256: ownedHash('shared', f.content, f.path), ...(isJson ? {} : { baseline: sha256(f.content) }) };
        if (!isJson) baselines.set(sha256(f.content), f.content);
      } else entries[f.path] = { ownership: f.ownership, sha256: sha256(f.content) };
      if (current === f.content) w('unchanged');
      else w('update', { content: f.content, overwritten: current, reason: 'reset' });
      continue;
    }
    if (f.ownership === 'custom') {
      const scaffolded = current === undefined || before?.scaffolded === true;
      entries[f.path] = { ownership: 'custom', sha256: before?.sha256 ?? sha256(current ?? f.content), ...(scaffolded ? { scaffolded: true as const } : {}) };
      if (current === undefined) w('create', { content: f.content }); else w('keep');
      continue;
    }
    if (f.immutable) {
      entries[f.path] = { ownership: f.ownership, sha256: sha256(f.content), immutable: true };
      if (current === undefined) w(before ? 'conflict' : 'create', before ? { reason: 'immutable file was deleted; restore it from version control' } : { content: f.content });
      else if (current === f.content) w('unchanged');
      else w('conflict', { reason: before?.immutable && before.sha256 === sha256(current) ? 'immutable file would change; this is a generator bug, please report it' : 'immutable file was edited; restore it from version control' });
      continue;
    }
    if (f.ownership === 'shared') {
      const isJson = f.path.endsWith('package.json');
      const baseHash = sha256(f.content);
      entries[f.path] = { ownership: 'shared', sha256: ownedHash('shared', f.content, f.path), ...(isJson ? {} : { baseline: baseHash }) };
      if (!isJson) baselines.set(baseHash, f.content);
      if (current === undefined) { w('create', { content: f.content }); continue; }
      let merged: string;
      let overwritten: string | undefined;
      try {
        if (isJson) merged = mergePackageJson(f.content, current);
        else {
          const zoned = mergeZones(f.content, current);
          if (zoned.dropped.length && !force) { w('conflict', { reason: `merge zones no longer generated: ${zoned.dropped.join(', ')}` }); continue; }
          const base = before?.baseline !== undefined ? options.readBaseline?.(before.baseline) : undefined;
          if (base !== undefined) {
            // 3-way merge outside the zones. Zone bodies are yours: put them into the base too, so they never count as a change.
            const r = threeWayMerge(mergeZones(base, current).text, current, zoned.text);
            if (r.conflicts.length && !force) { w('conflict', { reason: `your edits and the regenerated file change the same lines (${r.conflicts.length} region(s))`, hunks: r.conflicts }); continue; }
            merged = r.conflicts.length ? zoned.text : r.text;
            if (r.conflicts.length) overwritten = current;
            readZones(merged); // a merge must leave well-formed zones
          } else {
            // No baseline (project generated before manifest v2, or the baseline was lost): merge zones only.
            const editedOutside = before !== undefined && before.sha256 !== ownedHash('shared', current, f.path);
            const unknown = before === undefined && stripZones(current) !== stripZones(f.content);
            if ((editedOutside || unknown) && !force) { w('conflict', { reason: editedOutside ? 'edited outside its stackfoundry-custom zones (no baseline to merge with)' : 'exists and was not written by StackFoundry' }); continue; }
            if (editedOutside || unknown) overwritten = current;
            merged = zoned.text;
          }
        }
      } catch (e) {
        if (!force) { w('conflict', { reason: e instanceof Error ? e.message : String(e) }); continue; }
        merged = f.content;
        overwritten = current;
      }
      if (merged === current) w('unchanged'); else w('merge', { content: merged, ...(overwritten !== undefined ? { overwritten } : {}) });
      continue;
    }
    // generated and state files: the generator owns every byte.
    entries[f.path] = { ownership: f.ownership, sha256: sha256(f.content) };
    if (current === undefined) w('create', { content: f.content });
    else if (current === f.content) w('unchanged');
    else if (before !== undefined && before.sha256 === sha256(current)) w('update', { content: f.content });
    else if (force) w('update', { content: f.content, overwritten: current });
    else w('conflict', { reason: before ? 'edited since it was generated' : 'exists and was not written by StackFoundry' });
  }
  // Files the previous generation planned that this one does not produce (an entity was removed, a feature switched off).
  for (const [path, entry] of Object.entries(previous?.files ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (seen.has(path)) continue;
    const current = read(path);
    if (current === undefined) continue;
    const base = { path, ownership: entry.ownership, executable: false };
    // An untouched scaffold holds nothing of yours: it goes with the generated files it imports. Edited, it is yours.
    if (entry.ownership === 'custom' && entry.scaffolded && entry.sha256 === sha256(current)) writes.push({ ...base, action: 'delete', reason: 'unedited scaffold' });
    else if (entry.ownership === 'custom') writes.push({ ...base, action: 'orphan', reason: 'you edited it, so StackFoundry leaves it in place; remove it once it is no longer needed (it may import deleted generated files)' });
    else if (entry.immutable) writes.push({ ...base, action: 'orphan', reason: 'immutable file is no longer generated; kept' });
    // A shared file exactly as generated (its baseline) holds nothing of yours either, like a Next.js page of a removed entity.
    else if (entry.ownership === 'shared' && entry.baseline !== undefined && entry.baseline === sha256(current)) writes.push({ ...base, action: 'delete', reason: 'unedited shared file' });
    else if (entry.ownership === 'shared') writes.push({ ...base, action: 'orphan', reason: 'shared file may hold your edits; kept' });
    else if (entry.sha256 === sha256(current)) writes.push({ ...base, action: 'delete' });
    else if (force) writes.push({ ...base, action: 'delete', overwritten: current });
    else writes.push({ ...base, action: 'conflict', reason: 'no longer generated, but edited since it was generated: move your changes, then delete it or rerun with --force' });
  }
  writes.sort(byPath);
  const manifest: Manifest = { manifestVersion: 2, ...meta, files: entries };
  return {
    writes, manifest, baselines,
    orphaned: writes.filter(x => x.action === 'delete' || x.action === 'orphan').map(x => x.path),
    conflicts: writes.filter(x => x.action === 'conflict'),
  };
}
