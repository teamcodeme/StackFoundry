/** Source locations and structured diagnostics shared by every compiler stage. */

export interface SourcePosition {
  /** Zero-based UTF-16 offset into the source text. */
  readonly offset: number;
  /** One-based line. */
  readonly line: number;
  /** One-based column. */
  readonly column: number;
}

export interface SourceSpan {
  readonly file: string;
  readonly start: SourcePosition;
  readonly end: SourcePosition;
}

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: Severity;
  readonly message: string;
  readonly span?: SourceSpan;
  /** Optional actionable hint, e.g. the equivalent construct in the other dialect. */
  readonly hint?: string;
}

/**
 * Stable diagnostic codes. Ranges:
 * NK1xxx input, NK2xxx lexing/parsing, NK3xxx semantic validation, NK4xxx unsupported or ignored constructs,
 * NK5xxx config and provider capabilities, NK6xxx dialect conversion.
 * Codes are part of the public contract: never reuse a retired code for a different meaning.
 */
export const DIAGNOSTIC_CODES = {
  NK1001: 'Unsupported explicit dialect',
  NK1002: 'Cannot infer dialect from file extension',
  NK1003: 'Invalid schema file path',
  NK1004: 'Input exceeds compiler limits',
  NK2001: 'Unrecognized character sequence',
  NK2002: 'Syntax error',
  NK3001: 'Duplicate entity',
  NK3002: 'Duplicate enum',
  NK3003: 'Entity and enum name collision',
  NK3004: 'Duplicate field or relationship name',
  NK3005: 'Unknown type',
  NK3006: 'Constraint not applicable to type',
  NK3007: 'Invalid constraint value',
  NK3008: 'Default value incompatible with type',
  NK3009: 'Unknown entity',
  NK3010: 'Duplicate enum value',
  NK3011: 'Invalid or reserved name',
  NK3012: 'Conflicting entity settings',
  NK3013: 'Invalid annotation, option or directive argument',
  NK3014: 'Entity used as a field type',
  NK3015: 'Nesting too deep',
  NK3016: 'Unknown field',
  NK3017: 'Unknown application',
  NK3018: 'Invalid application or deployment setting',
  NK3019: 'Relationship across services',
  NK4001: 'Construct not supported in this compiler version',
  NK4002: 'Unknown annotation, option or directive',
  NK4101: 'Construct accepted but ignored',
  NK5001: 'Config syntax error',
  NK5002: 'Invalid config value or unknown config key',
  NK5003: 'Schema path not found',
  NK5101: 'Capability not supported by the selected provider',
  NK5102: 'Unknown provider version',
  NK5103: 'Schema needs a capability the config does not enable',
  NK5104: 'Setting has no effect on the selected provider',
  NK6001: 'Conversion would lose information',
  NK6002: 'Conversion uses a StackFoundry extension',
} as const;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;

export function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  const fa = a.span?.file ?? '';
  const fb = b.span?.file ?? '';
  if (fa !== fb) return fa < fb ? -1 : 1;
  const oa = a.span?.start.offset ?? -1;
  const ob = b.span?.start.offset ?? -1;
  if (oa !== ob) return oa - ob;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
}

/** Human readable, deterministic, one line per diagnostic (`file:line:col severity CODE: message`). */
export function formatDiagnostic(d: Diagnostic): string {
  const where = d.span ? `${d.span.file}:${d.span.start.line}:${d.span.start.column} ` : '';
  const hint = d.hint ? ` (hint: ${d.hint})` : '';
  return `${where}${d.severity} ${d.code}: ${d.message}${hint}`;
}
