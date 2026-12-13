/**
 * Line-based 3-way merge (diff3). `base` is what StackFoundry generated last time (the baseline), `ours` is the file
 * on disk with your edits, `theirs` is what the generator produces now. Changes made on one side only are taken;
 * identical changes on both sides are taken once; different changes to the same lines are conflicts.
 */
import { matchLines } from './line-diff.js';

export interface MergeConflict {
  /** 1-based line in `ours` where the conflicting region starts. */
  readonly line: number;
  readonly base: readonly string[];
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
}

export interface MergeResult {
  /** Merged text; with conflicts it carries git-style markers (`<<<<<<< yours` … `>>>>>>> stackfoundry`). */
  readonly text: string;
  readonly conflicts: readonly MergeConflict[];
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((l, i) => l === b[i]);

export function threeWayMerge(base: string, ours: string, theirs: string): MergeResult {
  if (ours === base || ours === theirs) return { text: theirs, conflicts: [] };
  if (theirs === base) return { text: ours, conflicts: [] };
  const B = base.split('\n'); const O = ours.split('\n'); const T = theirs.split('\n');
  const toOurs = new Map(matchLines(B, O));
  const toTheirs = new Map(matchLines(B, T));
  const out: string[] = [];
  const conflicts: MergeConflict[] = [];
  let i = 0; let j = 0; let k = 0;
  const chunk = (bEnd: number, oEnd: number, tEnd: number) => {
    const b = B.slice(i, bEnd); const o = O.slice(j, oEnd); const t = T.slice(k, tEnd);
    if (same(o, b)) out.push(...t);
    else if (same(t, b) || same(o, t)) out.push(...o);
    else {
      conflicts.push({ line: j + 1, base: b, ours: o, theirs: t });
      out.push('<<<<<<< yours', ...o, '||||||| baseline', ...b, '=======', ...t, '>>>>>>> stackfoundry');
    }
  };
  while (true) {
    // Next base line that is unchanged on both sides (a stable anchor).
    let b = i;
    while (b < B.length) {
      const o = toOurs.get(b); const t = toTheirs.get(b);
      if (o !== undefined && t !== undefined && o >= j && t >= k) break;
      b++;
    }
    if (b >= B.length) { chunk(B.length, O.length, T.length); break; }
    const o = toOurs.get(b)!; const t = toTheirs.get(b)!;
    if (b > i || o > j || t > k) chunk(b, o, t);
    out.push(B[b]!);
    i = b + 1; j = o + 1; k = t + 1;
  }
  return { text: out.join('\n'), conflicts };
}
