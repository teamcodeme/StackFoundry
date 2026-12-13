/**
 * Line matching for 3-way merges: the longest common subsequence of two line arrays, found with Myers' O(ND)
 * algorithm after trimming the common prefix and suffix. Generated files change in small places, so D stays small.
 */

/** Pairs [indexInA, indexInB] of matching lines, strictly increasing in both coordinates. */
export type Matches = readonly (readonly [number, number])[];

/** Above this many differing lines the diff gives up on the middle part and reports it as replaced (safe: a merge then conflicts). */
const MAX_EDIT_DISTANCE = 4000;

export function matchLines(a: readonly string[], b: readonly string[]): Matches {
  const out: [number, number][] = [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) { out.push([start, start]); start++; }
  let endA = a.length; let endB = b.length;
  const tail: [number, number][] = [];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; tail.push([endA, endB]); }
  out.push(...myers(a, b, start, endA, start, endB));
  out.push(...tail.reverse());
  return out;
}

/** Myers' greedy algorithm with the V array saved per step, then a backtrack to recover the matching diagonals. */
function myers(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const n = a1 - a0; const m = b1 - b0;
  if (n === 0 || m === 0) return [];
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return [];
  const matches: [number, number][] = [];
  let x = n; let y = m;
  for (let d = found; d >= 0; d--) {
    const vd = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (d === 0) prevK = 0;
    else prevK = k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : vd[offset + prevK]!;
    const prevY = prevX - prevK;
    const startX = d === 0 ? 0 : prevK === k + 1 ? prevX : prevX + 1;
    const startY = startX - k;
    // Diagonal from (startX, startY) to (x, y) is a run of matches.
    for (let i = x - 1, j = y - 1; i >= startX && j >= startY; i--, j--) matches.push([a0 + i, b0 + j]);
    x = prevX; y = prevY;
    if (d === 0) break;
  }
  return matches.reverse();
}
