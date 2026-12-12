/** Grammar rules shared by the JDL and GDL parsers (annotations, literals, enums, relationships, selectors). */
import { EmbeddedActionsParser, type IToken, type TokenType } from 'chevrotain';
import type {
  AnnotationNode, EnumNode, EnumValueNode, Literal, Name, OptionNode, RelationshipNode, RelationshipSideNode, SelectorItemNode,
} from './ast.js';
import type { SourceSpan } from '../validator/diagnostics.js';
import * as T from './tokens.js';

export abstract class BaseSchemaParser extends EmbeddedActionsParser {
  protected file = '<input>';
  protected docs = new Map<number, string>();

  constructor(tokens: TokenType[]) {
    super(tokens, { recoveryEnabled: false, maxLookahead: 3 });
  }

  load(file: string, tokens: IToken[], docs: Map<number, string>): void {
    this.file = file;
    this.docs = docs;
    this.input = tokens;
  }

  protected span(start: IToken, end: IToken = start): SourceSpan {
    return T.tokenSpan(this.file, start, end);
  }

  protected last(): IToken {
    return this.LA(0);
  }

  protected docFor(tok: IToken): string | undefined {
    return this.docs.get(tok.startOffset);
  }

  protected toName(tok: IToken): Name {
    return { text: tok.image, span: this.span(tok) };
  }

  /** Identifier, or a soft keyword usable as a name. */
  public name = this.RULE('name', (): Name => {
    const tok = this.OR([
      { ALT: () => this.CONSUME(T.Identifier) },
      { ALT: () => this.CONSUME(T.To) },
      { ALT: () => this.CONSUME(T.With) },
      { ALT: () => this.CONSUME(T.Except) },
      { ALT: () => this.CONSUME(T.Application) },
      { ALT: () => this.CONSUME(T.Deployment) },
    ]);
    return this.ACTION(() => this.toName(tok));
  });

  public literal = this.RULE('literal', (): Literal => {
    let lit!: Literal;
    this.OR([
      { ALT: () => { const t = this.CONSUME(T.StringLiteral); this.ACTION(() => { lit = { kind: 'string', value: T.unquote(t.image), span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.DecimalLiteral); this.ACTION(() => { lit = { kind: 'number', value: t.image, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.IntegerLiteral); this.ACTION(() => { lit = { kind: 'number', value: t.image, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.True); this.ACTION(() => { lit = { kind: 'boolean', value: true, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.False); this.ACTION(() => { lit = { kind: 'boolean', value: false, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.RegexLiteral); this.ACTION(() => { lit = { kind: 'regex', value: t.image.slice(1, -1), span: this.span(t) }; }); } },
      { ALT: () => { const n = this.SUBRULE(this.name); this.ACTION(() => { lit = { kind: 'identifier', value: n.text, span: n.span }; }); } },
    ]);
    return lit;
  });

  public annotation = this.RULE('annotation', (): AnnotationNode => {
    const at = this.CONSUME(T.At);
    const name = this.SUBRULE(this.name);
    const args: Literal[] = [];
    this.OPTION(() => {
      this.CONSUME(T.LParen);
      this.OPTION2(() => {
        this.AT_LEAST_ONE_SEP({ SEP: T.Comma, DEF: () => { const l = this.SUBRULE(this.literal); this.ACTION(() => args.push(l)); } });
      });
      this.CONSUME(T.RParen);
    });
    return this.ACTION(() => ({ name, args, span: this.span(at, this.last()) }));
  });

  public enumValue = this.RULE('enumValue', (): EnumValueNode => {
    const first = this.LA(1);
    let name!: Name;
    this.OR([
      { ALT: () => { const n = this.SUBRULE(this.name); this.ACTION(() => { name = n; }); } },
      { ALT: () => { const t = this.CONSUME(T.StringLiteral); this.ACTION(() => { name = { text: T.unquote(t.image), span: this.span(t) }; }); } },
    ]);
    let value: Literal | undefined;
    this.OPTION(() => {
      this.CONSUME(T.LParen);
      value = this.SUBRULE(this.literal);
      this.CONSUME(T.RParen);
    });
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { name, ...(value ? { value } : {}), ...(doc ? { doc } : {}), span: this.span(first, this.last()) };
    });
  });

  public enumDecl = this.RULE('enumDecl', (): EnumNode => {
    const kw = this.CONSUME(T.Enum);
    const name = this.SUBRULE(this.name);
    const values: EnumValueNode[] = [];
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      const v = this.SUBRULE(this.enumValue);
      this.ACTION(() => values.push(v));
      this.OPTION(() => this.CONSUME(T.Comma));
    });
    this.CONSUME(T.RCurly);
    return this.ACTION(() => {
      const doc = this.docFor(kw);
      return { name, values, ...(doc ? { doc } : {}), span: this.span(kw, this.last()) };
    });
  });

  public relationshipSide = this.RULE('relationshipSide', (): RelationshipSideNode => {
    const entity = this.SUBRULE(this.name);
    let field: Name | undefined;
    let displayField: Name | undefined;
    let required = false;
    this.OPTION(() => {
      this.CONSUME(T.LCurly);
      field = this.SUBRULE2(this.name);
      this.OPTION2(() => {
        this.CONSUME(T.LParen);
        displayField = this.SUBRULE3(this.name);
        this.CONSUME(T.RParen);
      });
      this.OPTION3(() => { this.CONSUME(T.Required); required = true; });
      this.CONSUME(T.RCurly);
    });
    return this.ACTION(() => ({
      entity, ...(field ? { field } : {}), ...(displayField ? { displayField } : {}), required,
      span: { file: this.file, start: entity.span.start, end: this.span(this.last()).end },
    }));
  });

  public relationshipLine = this.RULE('relationshipLine', (kind: Name): RelationshipNode => {
    const first = this.LA(1);
    const from = this.SUBRULE(this.relationshipSide);
    this.CONSUME(T.To);
    const to = this.SUBRULE2(this.relationshipSide);
    let withOption: Name | undefined;
    let trailingRequired = false;
    this.OPTION(() => { this.CONSUME(T.With); withOption = this.SUBRULE(this.name); });
    this.OPTION2(() => { this.CONSUME(T.Required); trailingRequired = true; });
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return {
        kind, from, to, trailingRequired, ...(withOption ? { withOption } : {}), ...(doc ? { doc } : {}),
        span: this.span(first, this.last()),
      };
    });
  });

  public relationshipDecl = this.RULE('relationshipDecl', (): RelationshipNode[] => {
    this.CONSUME(T.Relationship);
    const kind = this.SUBRULE(this.name);
    const out: RelationshipNode[] = [];
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      const r = this.SUBRULE(this.relationshipLine, { ARGS: [kind] });
      this.ACTION(() => out.push(r));
      this.OPTION(() => this.CONSUME(T.Comma));
    });
    this.CONSUME(T.RCurly);
    return out;
  });

  /** `*`, `all`, `Car` or (GDL) `Car(read, create)`. */
  public selectorItem = this.RULE('selectorItem', (): SelectorItemNode => {
    const first = this.LA(1);
    let name!: Name;
    const args: Name[] = [];
    this.OR([
      { ALT: () => { const t = this.CONSUME(T.Star); this.ACTION(() => { name = { text: '*', span: this.span(t) }; }); } },
      { ALT: () => { const n = this.SUBRULE(this.name); this.ACTION(() => { name = n; }); } },
    ]);
    this.OPTION(() => {
      this.CONSUME(T.LParen);
      this.MANY_SEP({ SEP: T.Comma, DEF: () => { const a = this.SUBRULE2(this.name); this.ACTION(() => args.push(a)); } });
      this.CONSUME(T.RParen);
    });
    return this.ACTION(() => ({ name, args, span: this.span(first, this.last()) }));
  });

  /** `name targets [with value] [except A, B]`. */
  public optionDecl = this.RULE('optionDecl', (): OptionNode => {
    const nameTok = this.CONSUME(T.Identifier);
    const targets: SelectorItemNode[] = [];
    const excepts: Name[] = [];
    let value: Name | undefined;
    this.AT_LEAST_ONE_SEP({ SEP: T.Comma, DEF: () => { const s = this.SUBRULE(this.selectorItem); this.ACTION(() => targets.push(s)); } });
    this.OPTION(() => { this.CONSUME(T.With); value = this.SUBRULE(this.name); });
    this.OPTION2(() => {
      this.CONSUME(T.Except);
      this.AT_LEAST_ONE_SEP2({ SEP: T.Comma, DEF: () => { const e = this.SUBRULE2(this.name); this.ACTION(() => excepts.push(e)); } });
    });
    return this.ACTION(() => ({ name: this.toName(nameTok), targets, ...(value ? { value } : {}), excepts, span: this.span(nameTok, this.last()) }));
  });
}
