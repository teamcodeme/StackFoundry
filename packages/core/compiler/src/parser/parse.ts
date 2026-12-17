/** Lexing + parsing for one source file into the dialect-neutral syntax tree. */
import type { IRecognitionException, IToken } from 'chevrotain';
import type { Dialect, SchemaDocument } from './ast.js';
import type { Diagnostic } from '../validator/diagnostics.js';
import { GdlParser } from './gdl-parser.js';
import { JdlParser } from './jdl-parser.js';
import { LCurly, RCurly, docText, offsetSpan, schemaLexer, tokenSpan } from './tokens.js';

export const MAX_SOURCE_LENGTH = 1_048_576; // 1 MiB of UTF-16 code units per file
export const MAX_BRACE_DEPTH = 32;

let jdlParser: JdlParser | undefined;
let gdlParser: GdlParser | undefined;

export interface ParseResult {
  readonly document?: SchemaDocument;
  readonly diagnostics: readonly Diagnostic[];
}

export function parseSource(source: string, file: string, dialect: Dialect): ParseResult {
  if (source.length > MAX_SOURCE_LENGTH) {
    return { diagnostics: [{ code: 'NK1004', severity: 'error', message: `Schema file is larger than ${MAX_SOURCE_LENGTH} characters.` }] };
  }
  const lexed = schemaLexer.tokenize(source);
  const diagnostics: Diagnostic[] = lexed.errors.map(e => ({
    code: 'NK2001' as const,
    severity: 'error' as const,
    message: `Unrecognized text '${source.substr(e.offset, Math.min(e.length, 20))}'.`,
    span: offsetSpan(file, source, e.offset, e.offset + e.length),
  }));
  if (diagnostics.length > 0) return { diagnostics };

  let depth = 0;
  for (const tok of lexed.tokens) {
    if (tok.tokenType === LCurly && ++depth > MAX_BRACE_DEPTH) {
      return { diagnostics: [{ code: 'NK1004', severity: 'error', message: `Blocks are nested more than ${MAX_BRACE_DEPTH} levels deep.`, span: tokenSpan(file, tok) }] };
    }
    if (tok.tokenType === RCurly) depth = Math.max(0, depth - 1);
  }

  const docs = attachDocs(lexed.groups['docs'] ?? [], lexed.tokens);
  if (dialect === 'jdl') {
    jdlParser ??= new JdlParser();
    jdlParser.load(file, lexed.tokens, docs);
    const out = jdlParser.document();
    const errors = syntaxErrors(jdlParser.errors, file, source);
    if (errors.length) return { diagnostics: errors };
    return { document: { file, dialect, ...out }, diagnostics: [] };
  }
  gdlParser ??= new GdlParser();
  gdlParser.load(file, lexed.tokens, docs);
  const out = gdlParser.document();
  const errors = syntaxErrors(gdlParser.errors, file, source);
  if (errors.length) return { diagnostics: errors };
  return { document: { file, dialect, ...out, applications: [], deployments: [] }, diagnostics: [] };
}

/** Map each doc comment to the start offset of the token right after it. */
function attachDocs(comments: IToken[], tokens: IToken[]): Map<number, string> {
  const out = new Map<number, string>();
  let i = 0;
  for (const c of comments) {
    while (i < tokens.length && tokens[i]!.startOffset < c.startOffset) i++;
    const next = tokens[i];
    if (next) out.set(next.startOffset, docText(c.image));
  }
  return out;
}

function syntaxErrors(errors: IRecognitionException[], file: string, source: string): Diagnostic[] {
  return errors.map(e => {
    const tok = e.token;
    const atEnd = tok.tokenType?.name === 'EOF' || Number.isNaN(tok.startOffset);
    const span = atEnd ? offsetSpan(file, source, source.length, source.length) : tokenSpan(file, tok);
    const found = atEnd ? 'end of file' : `'${tok.image}'`;
    return { code: 'NK2002' as const, severity: 'error' as const, message: `Unexpected ${found}. ${friendly(e)}`, span };
  });
}

function friendly(e: IRecognitionException): string {
  const msg = e.message.split('\n')[0] ?? '';
  return msg.length > 200 ? `${msg.slice(0, 200)}...` : msg;
}
