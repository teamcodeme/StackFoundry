import { compareDiagnostics, formatDiagnostic, type Diagnostic } from '@teamcodeme/stackfoundry-compiler';
import type { Loaded } from './load.js';

export interface CommandResult {
  /** What the bin prints to stdout. */
  readonly stdout: string;
  /** What the bin prints to stderr. */
  readonly stderr: string;
  readonly exitCode: number;
  /** Phase 0 compatibility: stdout on success, stderr otherwise. */
  readonly output: string;
}

export interface Host {
  readonly cwd: string;
}

export const result = (exitCode: number, stdout: string, stderr = ''): CommandResult => ({
  exitCode, stdout, stderr, output: exitCode === 0 ? stdout : stderr || stdout,
});
export const usage = (message: string) => result(2, '', `${message}\nRun stackfoundry --help.`);

export class UsageError extends Error {}

export function format(value: string | undefined, allowed: readonly string[], fallback: string): string {
  const f = value ?? fallback;
  if (!allowed.includes(f)) throw new UsageError(`--format must be one of: ${allowed.join(', ')}.`);
  return f;
}

export const hasErrors = (ds: readonly Diagnostic[]) => ds.some(d => d.severity === 'error');
export const diagText = (ds: readonly Diagnostic[]) => [...ds].sort(compareDiagnostics).map(formatDiagnostic).join('\n');

export function summary(l: Loaded): string {
  const ir = l.ir!;
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const warnings = l.diagnostics.filter(d => d.severity === 'warning').length;
  return `OK: ${n(ir.entities.length, 'entity').replace('entitys', 'entities')}, ${n(ir.enums.length, 'enum')}, ${n(ir.relationships.length, 'relationship')} from ${n(l.files.length, 'file')}${warnings ? `, ${n(warnings, 'warning')}` : ''}.`;
}

