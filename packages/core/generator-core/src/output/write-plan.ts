import { createHash } from 'node:crypto';
import type { Ownership } from '../layout/entity-layout.js';
import { mergeZones, stripZones } from './merge-zones.js';
import { mergePackageJson } from './package-json.js';

/** One file a generator wants on disk. Paths are project-relative, POSIX, already validated against the layout. */
export interface GeneratedFile {
  readonly path: string;
  readonly ownership: Exclude<Ownership, 'external-provider'>;
  readonly content: string;
  readonly executable?: boolean;
}

export const MANIFEST_PATH = '.stackfoundry/manifest.json';

export interface ManifestEntry {
  readonly ownership: GeneratedFile['ownership'];
  /** sha256 of the content the generator wrote (for shared files: with merge zones emptied). */
  readonly sha256: string;
}

export interface Manifest {
  readonly manifestVersion: 1;
  readonly layoutVersion: string;
  readonly generator: { readonly name: string; readonly version: string };
  readonly inputs: { readonly irSha256: string; readonly configSha256: string };
  readonly files: Readonly<Record<string, ManifestEntry>>;
}

/**
 * create: new file. update: generated file changed (and you had not edited it). merge: shared file regenerated around
 * your merge zones. unchanged: identical. keep: custom file you own, never touched. conflict: you edited a file the
 * generator owns (or a shared file outside its zones); nothing is written while conflicts remain unless forced.
 */
export type WriteAction = 'create' | 'update' | 'merge' | 'unchanged' | 'keep' | 'conflict';

export interface PlannedWrite {
  readonly path: string;
  readonly ownership: GeneratedFile['ownership'];
  readonly action: WriteAction;
  /** Final content to write (absent for keep/unchanged/conflict). */
  readonly content?: string;
  readonly executable: boolean;
  readonly reason?: string;
}

export interface WritePlan {
  readonly writes: readonly PlannedWrite[];
  readonly manifest: Manifest;
  /** Files the previous generation owned that this one no longer produces. Never deleted in P2 (P3 plans removals). */
  readonly orphaned: readonly string[];
  readonly conflicts: readonly PlannedWrite[];
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Hash of what the generator owns in a file. */
function ownedHash(ownership: GeneratedFile['ownership'], content: string, path: string): string {
  if (ownership !== 'shared') return sha256(content);
  if (path.endsWith('package.json')) return 'json';
  return sha256(stripZones(content));
}

/**
 * Decide, without touching the disk, what happens to every file. `read` returns the current content or undefined.
 * Pure and deterministic: the same inputs give the same plan.
 */
export function planWrites(
  files: readonly GeneratedFile[],
  read: (path: string) => string | undefined,
  previous: Manifest | undefined,
  meta: Omit<Manifest, 'files' | 'manifestVersion'>,
  options: { readonly force?: boolean } = {},
): WritePlan {
  const writes: PlannedWrite[] = [];
  const entries: Record<string, ManifestEntry> = {};
  const seen = new Set<string>();
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (seen.has(f.path)) throw new Error(`generator produced ${f.path} twice`);
    seen.add(f.path);
    const executable = f.executable === true;
    const current = read(f.path);
    const before = previous?.files[f.path];
    const w = (action: WriteAction, content?: string, reason?: string): void => {
      writes.push({ path: f.path, ownership: f.ownership, action, executable, ...(content !== undefined ? { content } : {}), ...(reason ? { reason } : {}) });
    };
    if (f.ownership === 'custom') {
      entries[f.path] = { ownership: 'custom', sha256: before?.sha256 ?? sha256(current ?? f.content) };
      if (current === undefined) w('create', f.content); else w('keep');
      continue;
    }
    if (f.ownership === 'shared') {
      entries[f.path] = { ownership: 'shared', sha256: ownedHash('shared', f.content, f.path) };
      if (current === undefined) { w('create', f.content); continue; }
      let merged: string;
      try {
        if (f.path.endsWith('package.json')) merged = mergePackageJson(f.content, current);
        else {
          const editedOutside = before !== undefined && before.sha256 !== ownedHash('shared', current, f.path);
          const unknown = before === undefined && stripZones(current) !== stripZones(f.content);
          if ((editedOutside || unknown) && !options.force) { w('conflict', undefined, editedOutside ? 'edited outside its stackfoundry-custom zones' : 'exists and was not written by StackFoundry'); continue; }
          const r = mergeZones(f.content, current);
          if (r.dropped.length && !options.force) { w('conflict', undefined, `merge zones no longer generated: ${r.dropped.join(', ')}`); continue; }
          merged = r.text;
        }
      } catch (e) {
        if (!options.force) { w('conflict', undefined, e instanceof Error ? e.message : String(e)); continue; }
        merged = f.content;
      }
      if (merged === current) w('unchanged'); else w('merge', merged);
      continue;
    }
    // generated and state files: the generator owns every byte.
    entries[f.path] = { ownership: f.ownership, sha256: sha256(f.content) };
    if (current === undefined) w('create', f.content);
    else if (current === f.content) w('unchanged');
    else if ((before !== undefined && before.sha256 === sha256(current)) || options.force) w('update', f.content);
    else w('conflict', undefined, before ? 'edited since it was generated' : 'exists and was not written by StackFoundry');
  }
  const orphaned = Object.keys(previous?.files ?? {}).filter(p => !seen.has(p) && previous!.files[p]!.ownership === 'generated').sort();
  const manifest: Manifest = { manifestVersion: 1, ...meta, files: entries };
  return { writes, manifest, orphaned, conflicts: writes.filter(x => x.action === 'conflict') };
}
