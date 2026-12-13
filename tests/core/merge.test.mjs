import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchLines, planWrites, readZones, threeWayMerge } from '../../packages/core/generator-core/dist/index.js';

/** Seeded PRNG (mulberry32): property tests are reproducible. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const int = (r, n) => Math.floor(r() * n);
const meta = { layoutVersion: 'stackfoundry-project-v1', generator: { name: 'stackfoundry', version: '0.0.0' }, inputs: { irSha256: 'i', configSha256: 'c' } };

function lcsLength(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[a.length][b.length];
}

test('line matching: a longest common subsequence, strictly increasing (300 random cases)', () => {
  const r = rng(7);
  for (let n = 0; n < 300; n++) {
    const alphabet = 1 + int(r, 6);
    const a = Array.from({ length: int(r, 40) }, () => String(int(r, alphabet)));
    const b = Array.from({ length: int(r, 40) }, () => String(int(r, alphabet)));
    const m = matchLines(a, b);
    for (let i = 0; i < m.length; i++) {
      assert.equal(a[m[i][0]], b[m[i][1]]);
      if (i) assert.ok(m[i][0] > m[i - 1][0] && m[i][1] > m[i - 1][1]);
    }
    assert.equal(m.length, lcsLength(a, b), JSON.stringify({ a, b }));
  }
});

test('3-way merge: one-sided, identical and conflicting changes', () => {
  const base = 'a\nb\nc\nd\ne\n';
  assert.deepEqual(threeWayMerge(base, base, 'a\nB\nc\nd\ne\n'), { text: 'a\nB\nc\nd\ne\n', conflicts: [] });
  assert.deepEqual(threeWayMerge(base, 'a\nb\nc\nD\ne\n', base), { text: 'a\nb\nc\nD\ne\n', conflicts: [] });
  assert.equal(threeWayMerge(base, 'a\nB\nc\nd\ne\n', 'a\nb\nc\nD\ne\n').text, 'a\nB\nc\nD\ne\n');
  assert.equal(threeWayMerge(base, 'a\nX\nc\nd\ne\n', 'a\nX\nc\nd\ne\n').conflicts.length, 0);
  const c = threeWayMerge(base, 'a\nmine\nc\nd\ne\n', 'a\ntheirs\nc\nd\ne\n');
  assert.deepEqual(c.conflicts, [{ line: 2, base: ['b'], ours: ['mine'], theirs: ['theirs'] }]);
  assert.match(c.text, /<<<<<<< yours\nmine\n\|\|\|\|\|\|\| baseline\nb\n=======\ntheirs\n>>>>>>> stackfoundry/);
  // Insertions at both ends and deletions.
  assert.equal(threeWayMerge(base, 'top\na\nb\nc\nd\ne\n', 'a\nb\nd\ne\nend\n').text, 'top\na\nb\nd\ne\nend\n');
});

/** A shared file: generated lines with merge zones between them. */
function sharedFile(r, lines, zones) {
  const out = [];
  for (let i = 0; i < lines; i++) {
    out.push(`gen line ${i}`);
    if (i % Math.ceil(lines / zones) === 0) out.push(`// stackfoundry-custom-start z${i}`, `// stackfoundry-custom-end z${i}`);
  }
  return out;
}

test('property: regeneration keeps every edit outside generated changes, or reports a conflict (500 seeds)', () => {
  let merged = 0; let conflicts = 0;
  for (let seed = 1; seed <= 500; seed++) {
    const r = rng(seed);
    const baseLines = sharedFile(r, 12 + int(r, 30), 1 + int(r, 4));
    const base = baseLines.join('\n') + '\n';
    const generatedOnly = baseLines.map((l, i) => (l.startsWith('gen') && i % 3 === 0 && r() < 0.3 ? l + ' v2' : l));
    if (r() < 0.3) {
      // The generator adds a line somewhere outside the zones (zone bodies belong to you).
      const at = int(r, generatedOnly.length);
      if (!generatedOnly[at - 1]?.includes('custom-start')) generatedOnly.splice(at, 0, 'gen new line');
    }
    const theirs = generatedOnly.join('\n') + '\n';

    // Your edits: zone bodies, plus edits of generated lines the generator did not touch (i % 3 === 1).
    const yoursLines = []; const kept = [];
    for (let i = 0; i < baseLines.length; i++) {
      const l = baseLines[i];
      yoursLines.push(l);
      if (l.includes('custom-start') && r() < 0.7) { const body = `my code ${seed}.${i}`; yoursLines.push(body); kept.push(body); }
      if (l.startsWith('gen') && i % 3 === 1 && r() < 0.15) { yoursLines[yoursLines.length - 1] = l + ' (edited)'; kept.push(l + ' (edited)'); }
    }
    const yours = yoursLines.join('\n') + '\n';
    const path = 'README.md';
    const first = planWrites([{ path, ownership: 'shared', content: base }], () => undefined, undefined, meta);
    const plan = planWrites([{ path, ownership: 'shared', content: theirs }], () => yours, first.manifest, meta, { readBaseline: h => first.baselines.get(h) });
    const w = plan.writes[0];
    if (w.action === 'conflict') {
      conflicts++;
      assert.ok(w.hunks?.length || w.reason, `seed ${seed}: a conflict says why`);
      continue;
    }
    merged++;
    const out = w.content ?? yours;
    for (const k of kept) assert.ok(out.split('\n').includes(k), `seed ${seed}: your edit '${k}' was lost`);
    for (const [id, body] of readZones(yours)) assert.equal(readZones(out).get(id), body, `seed ${seed}: zone ${id}`);
    for (const l of generatedOnly) if (!l.startsWith('//') && !yoursLines.includes(l.replace(' v2', '') + ' (edited)')) assert.ok(out.split('\n').includes(l), `seed ${seed}: regenerated line '${l}' missing`);
  }
  assert.ok(merged > 300, `most random edits merge cleanly (${merged} merged, ${conflicts} conflicts)`);
});

test('property: with --force your zone bodies survive every conflict (200 seeds)', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const r = rng(1000 + seed);
    const base = sharedFile(r, 10 + int(r, 10), 2).join('\n') + '\n';
    const theirs = base.replace(/gen line (\d)\n/g, (m, d) => (r() < 0.5 ? `gen line ${d} v2\n` : m));
    let yours = base.replace(/gen line (\d)\n/g, (m, d) => (r() < 0.5 ? `gen line ${d} mine\n` : m));
    yours = yours.replace(/(custom-start (z\d+)\n)/g, `$1body of $2\n`);
    const first = planWrites([{ path: 'a.ts', ownership: 'shared', content: base }], () => undefined, undefined, meta);
    const forced = planWrites([{ path: 'a.ts', ownership: 'shared', content: theirs }], () => yours, first.manifest, meta, { readBaseline: h => first.baselines.get(h), force: true });
    const out = forced.writes[0].content ?? yours;
    for (const [id, body] of readZones(yours)) assert.equal(readZones(out).get(id), body, `seed ${seed}`);
    assert.equal(forced.conflicts.length, 0);
  }
});
