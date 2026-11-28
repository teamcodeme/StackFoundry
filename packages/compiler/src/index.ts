/** Initial versioned compiler contract; schema syntax and semantics are Phase 1. */
export type Dialect = 'jdl' | 'gdl';

export interface SourcePosition {
  readonly offset: number;
  readonly line: number;
  readonly column: number;
}

export interface SourceSpan {
  readonly file: string;
  readonly start: SourcePosition;
  readonly end: SourcePosition;
}

export interface Diagnostic {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly span?: SourceSpan;
}

export interface DomainModel {
  readonly irVersion: 1;
  readonly entities: readonly EntityModel[];
}

export interface EntityModel {
  readonly name: string;
  readonly fields: readonly FieldModel[];
}

export interface FieldModel {
  readonly name: string;
  readonly type: 'string' | 'boolean' | 'integer' | 'decimal' | 'text' | 'date' | 'instant';
  readonly required: boolean;
  readonly maxLength?: number;
}

export type DialectResult =
  | { readonly ok: true; readonly dialect: Dialect }
  | { readonly ok: false; readonly diagnostic: Diagnostic };

/** Detect a file dialect, not validity of its contents. Explicit overrides win. */
export function detectDialect(file: unknown, explicit?: unknown): DialectResult {
  if (typeof file !== 'string' || file.trim().length === 0 || /[\u0000-\u001f\u007f]/.test(file)) {
    return { ok: false, diagnostic: { code: 'NK1003', severity: 'error', message: 'Expected a nonempty schema file path without control characters.' } };
  }
  if (explicit !== undefined) {
    if (explicit === 'jdl' || explicit === 'gdl') return { ok: true, dialect: explicit };
    return { ok: false, diagnostic: { code: 'NK1001', severity: 'error', message: 'Unsupported explicit dialect; expected jdl or gdl.' } };
  }
  const extension = /\.(jdl|gdl)$/i.exec(file)?.[1]?.toLowerCase();
  if (extension === 'jdl' || extension === 'gdl') return { ok: true, dialect: extension };
  return { ok: false, diagnostic: { code: 'NK1002', severity: 'error', message: 'Cannot infer dialect from extension; specify jdl or gdl.' } };
}
