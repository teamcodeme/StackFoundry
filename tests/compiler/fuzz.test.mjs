// Bounded, seeded robustness checks: random token soup and random mutations of valid fixtures must never
// throw, and every diagnostic span must stay inside the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../../packages/core/compiler/dist/index.js';
import { fixture } from '../helpers/compiler.mjs';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const WORDS = ['entity', 'enum', 'relationship', 'to', 'with', 'except', 'required', 'unique', 'default', '=', '{', '}', '(', ')',
  '[', ']', '<', '>', ',', '*', '@', 'A', 'B', 'x', 'String', 'string', 'int', 'List', 'OneToMany', 'dto', 'open', 'read',
  '"s"', '42', '1.5', '/x/', 'true', '\n', '/** d */', '// c\n', 'application', 'min', 'maxlength'];

function check(file, source) {
  let r;
  assert.doesNotThrow(() => { r = compile({ file, source }); }, `threw on ${JSON.stringify(source)}`);
  assert.equal(r.ok, !r.diagnostics.some(d => d.severity === 'error'));
  for (const d of r.diagnostics) {
    if (!d.span) continue;
    assert.ok(d.span.start.offset >= 0 && d.span.end.offset <= source.length && d.span.start.offset <= d.span.end.offset, `span out of range: ${JSON.stringify(d)}`);
  }
}

test('random token soup never throws (600 cases)', () => {
  const r = rng(20261212);
  for (let i = 0; i < 600; i++) {
    const n = 1 + Math.floor(r() * 40);
    const source = Array.from({ length: n }, () => pick(r, WORDS)).join(' ');
    check(i % 2 ? 'f.jdl' : 'f.gdl', source);
  }
});

test('mutated fixtures never throw (400 cases)', () => {
  const r = rng(7);
  const bases = [['f.jdl', fixture('dialects/jdl/store.jdl')], ['f.gdl', fixture('dialects/gdl/go-duck-showcase.gdl')]];
  for (let i = 0; i < 400; i++) {
    const [file, base] = bases[i % 2];
    let s = base;
    for (let m = 0; m < 1 + Math.floor(r() * 4); m++) {
      const at = Math.floor(r() * s.length);
      const op = r();
      s = op < 0.4 ? s.slice(0, at) + s.slice(at + 1 + Math.floor(r() * 8))
        : op < 0.8 ? s.slice(0, at) + pick(r, WORDS) + s.slice(at)
        : s.slice(0, at) + s.slice(at, at + 20) + s.slice(at);
    }
    check(file, s);
  }
});
