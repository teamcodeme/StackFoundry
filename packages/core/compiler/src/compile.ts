/** Public compile entry point: one or more JDL/GDL sources -> validated canonical IR + diagnostics. */
import type { Dialect, SchemaDocument } from './parser/ast.js';
import { compareDiagnostics, type Diagnostic } from './validator/diagnostics.js';
import { detectDialect } from './parser/dialect.js';
import { SchemaIRSchema, type SchemaIR } from './ir/schema.js';
import { lower } from './ir/lower.js';
import { parseSource } from './parser/parse.js';

export interface SourceInput {
  readonly file: string;
  readonly source: string;
  /** Overrides extension-based detection. */
  readonly dialect?: Dialect;
}

export type CompileResult =
  | { readonly ok: true; readonly ir: SchemaIR; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

export const MAX_SOURCES = 256;

/**
 * Compile sources into one IR. Sources may reference each other's entities and enums (multi-file schemas).
 * Never throws on bad input: every problem is a diagnostic. `ok` is false when any error was reported.
 */
export function compile(input: SourceInput | readonly SourceInput[]): CompileResult {
  const inputs = Array.isArray(input) ? input : [input as SourceInput];
  if (inputs.length === 0 || inputs.length > MAX_SOURCES) {
    return { ok: false, diagnostics: [{ code: 'NK1004', severity: 'error', message: `Expected between 1 and ${MAX_SOURCES} schema sources.` }] };
  }
  const diagnostics: Diagnostic[] = [];
  const docs: SchemaDocument[] = [];
  const files = new Set<string>();
  for (const src of inputs) {
    if (typeof src?.source !== 'string') {
      diagnostics.push({ code: 'NK1003', severity: 'error', message: 'Each source needs string text.' });
      continue;
    }
    const d = detectDialect(src.file, src.dialect);
    if (!d.ok) { diagnostics.push(d.diagnostic); continue; }
    if (files.has(src.file)) {
      diagnostics.push({ code: 'NK1003', severity: 'error', message: `Source '${src.file}' was given more than once.` });
      continue;
    }
    files.add(src.file);
    const parsed = parseSource(src.source, src.file, d.dialect);
    diagnostics.push(...parsed.diagnostics);
    if (parsed.document) docs.push(parsed.document);
  }
  if (diagnostics.some(d => d.severity === 'error')) return { ok: false, diagnostics: diagnostics.sort(compareDiagnostics) };

  const lowered = lower(docs);
  diagnostics.push(...lowered.diagnostics);
  diagnostics.sort(compareDiagnostics);
  if (!lowered.ir || diagnostics.some(d => d.severity === 'error')) return { ok: false, diagnostics };

  // Self-check: the lowering must always produce schema-valid IR. A failure here is a compiler bug.
  const checked = SchemaIRSchema.safeParse(lowered.ir);
  if (!checked.success) {
    throw new Error(`Internal compiler error: IR failed validation: ${checked.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return { ok: true, ir: checked.data, diagnostics };
}
