/** Token vocabulary shared by the JDL and GDL grammars. */
import { createToken, Lexer, type IToken, type TokenType } from 'chevrotain';
import type { SourceSpan } from '../validator/diagnostics.js';

/** Category matching every token except braces; used to skip opaque blocks such as JDL `application {}`. */
export const Atom = createToken({ name: 'Atom', pattern: Lexer.NA });

export const WhiteSpace = createToken({ name: 'WhiteSpace', pattern: /[ \t\r\n\f\v ﻿]+/, group: Lexer.SKIPPED });
export const DocComment = createToken({ name: 'DocComment', pattern: /\/\*\*(?!\/)[\s\S]*?\*\//, group: 'docs', line_breaks: true });
export const BlockComment = createToken({ name: 'BlockComment', pattern: /\/\*[\s\S]*?\*\//, group: Lexer.SKIPPED, line_breaks: true });
export const LineComment = createToken({ name: 'LineComment', pattern: /\/\/[^\n\r]*/, group: Lexer.SKIPPED });

export const Identifier = createToken({ name: 'Identifier', pattern: /[A-Za-z_][A-Za-z0-9_-]*/, categories: [Atom] });

function keyword(name: string, word: string): TokenType {
  return createToken({ name, pattern: new RegExp(word), longer_alt: Identifier, categories: [Atom] });
}

export const Entity = keyword('Entity', 'entity');
export const Enum = keyword('Enum', 'enum');
export const Relationship = keyword('Relationship', 'relationship');
export const Application = keyword('Application', 'application');
export const Deployment = keyword('Deployment', 'deployment');
export const To = keyword('To', 'to');
export const With = keyword('With', 'with');
export const Except = keyword('Except', 'except');
export const Required = keyword('Required', 'required');
export const Unique = keyword('Unique', 'unique');
export const Default = keyword('Default', 'default');
export const True = keyword('True', 'true');
export const False = keyword('False', 'false');

export const StringLiteral = createToken({ name: 'StringLiteral', pattern: /"(?:[^"\\\n\r]|\\.)*"|'(?:[^'\\\n\r]|\\.)*'/, categories: [Atom] });
export const RegexLiteral = createToken({ name: 'RegexLiteral', pattern: /\/(?:[^/\\\n\r*]|\\.)(?:[^/\\\n\r]|\\.)*\//, categories: [Atom] });
export const DecimalLiteral = createToken({ name: 'DecimalLiteral', pattern: /-?\d+\.\d+/, categories: [Atom] });
export const IntegerLiteral = createToken({ name: 'IntegerLiteral', pattern: /-?\d+/, categories: [Atom] });

export const LCurly = createToken({ name: 'LCurly', pattern: /\{/ });
export const RCurly = createToken({ name: 'RCurly', pattern: /\}/ });
export const LParen = createToken({ name: 'LParen', pattern: /\(/, categories: [Atom] });
export const RParen = createToken({ name: 'RParen', pattern: /\)/, categories: [Atom] });
export const LBracket = createToken({ name: 'LBracket', pattern: /\[/, categories: [Atom] });
export const RBracket = createToken({ name: 'RBracket', pattern: /\]/, categories: [Atom] });
export const LAngle = createToken({ name: 'LAngle', pattern: /</, categories: [Atom] });
export const RAngle = createToken({ name: 'RAngle', pattern: />/, categories: [Atom] });
export const Comma = createToken({ name: 'Comma', pattern: /,/, categories: [Atom] });
export const Star = createToken({ name: 'Star', pattern: /\*/, categories: [Atom] });
export const At = createToken({ name: 'At', pattern: /@/, categories: [Atom] });
export const Equals = createToken({ name: 'Equals', pattern: /=/, categories: [Atom] });
export const Colon = createToken({ name: 'Colon', pattern: /:/, categories: [Atom] });
export const Dot = createToken({ name: 'Dot', pattern: /\./, categories: [Atom] });

/** Order matters: comments before regex literals, keywords before identifiers, decimals before integers. */
export const allTokens: TokenType[] = [
  WhiteSpace, DocComment, BlockComment, LineComment, RegexLiteral,
  StringLiteral, DecimalLiteral, IntegerLiteral,
  Entity, Enum, Relationship, Application, Deployment, To, With, Except, Required, Unique, Default, True, False,
  Identifier,
  LCurly, RCurly, LParen, RParen, LBracket, RBracket, LAngle, RAngle, Comma, Star, At, Equals, Colon, Dot,
  Atom,
];

export const schemaLexer = new Lexer(allTokens, { positionTracking: 'full', ensureOptimizations: false });

export function tokenSpan(file: string, start: IToken, end: IToken = start): SourceSpan {
  const endOffset = (end.endOffset ?? end.startOffset + end.image.length - 1) + 1;
  return {
    file,
    start: { offset: start.startOffset, line: start.startLine ?? 1, column: start.startColumn ?? 1 },
    end: { offset: endOffset, line: end.endLine ?? end.startLine ?? 1, column: (end.endColumn ?? end.startColumn ?? 0) + 1 },
  };
}

/** Span for an arbitrary offset range, computing line/column from the text. */
export function offsetSpan(file: string, text: string, startOffset: number, endOffset: number): SourceSpan {
  const pos = (offset: number) => {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < offset && i < text.length; i++) {
      if (text.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
    }
    return { offset, line, column: offset - lineStart + 1 };
  };
  return { file, start: pos(startOffset), end: pos(endOffset) };
}

/** Strip `/**`, `*\/` and leading asterisks from a doc comment. */
export function docText(image: string): string {
  return image
    .replace(/^\/\*\*/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*\* ?/, '').trimEnd())
    .join('\n')
    .trim();
}

export function unquote(image: string): string {
  const body = image.slice(1, -1);
  return body.replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}
