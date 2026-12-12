import { readFileSync } from 'node:fs';
import { compile, formatDiagnostic } from '../../packages/core/compiler/dist/index.js';

export const fixture = path => readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

/** Compile one inline source; `file` decides the dialect. */
export function c(file, source) {
  return compile({ file, source });
}

/** Compile and assert success, returning the IR. */
export function ok(file, source) {
  const r = compile({ file, source });
  if (!r.ok) throw new Error(`expected ${file} to compile:\n${r.diagnostics.map(formatDiagnostic).join('\n')}`);
  return r.ir;
}

/** Compile and assert failure, returning `CODE@line:col` strings for errors. */
export function errors(file, source) {
  const r = compile({ file, source });
  if (r.ok) throw new Error(`expected ${file} to fail, got IR`);
  return r.diagnostics.filter(d => d.severity === 'error').map(d => `${d.code}@${d.span?.start.line ?? 0}:${d.span?.start.column ?? 0}`);
}

export const codes = (file, source) => errors(file, source).map(e => e.split('@')[0]);
export const entity = (ir, name) => ir.entities.find(e => e.name === name);
export const field = (ir, ent, name) => entity(ir, ent).fields.find(f => f.name === name);
