/** GDL grammar (supported subset, see docs/language/gdl.md). Type-first: `string(120) name required`. */
import { tokenMatcher } from 'chevrotain';
import type {
  AnnotationNode, ConstraintNode, EntityNode, EnumNode, FieldNode, MemberNode, Name, ObjectFieldNode, OptionNode, RelationshipNode, TypeRefNode,
} from '../ast.js';
import { BaseSchemaParser } from '../parser-base.js';
import { GDL_TYPES } from '../scalar-types.js';
import * as T from '../tokens.js';

const VALIDATION_NAMES: ReadonlySet<string> = new Set(['min', 'max', 'minlength', 'maxlength', 'minbytes', 'maxbytes', 'pattern']);

export interface GdlStatements {
  entities: EntityNode[];
  enums: EnumNode[];
  relationships: RelationshipNode[];
  options: OptionNode[];
}

export class GdlParser extends BaseSchemaParser {
  constructor() {
    super(T.allTokens);
    this.performSelfAnalysis();
  }

  /** `string`, `string(100)`, `int(32)`, `[String]`, `List(String)`, `List<String>`. */
  public gdlType = this.RULE('gdlType', (): TypeRefNode => {
    const first = this.LA(1);
    let node!: TypeRefNode;
    this.OR([
      {
        ALT: () => {
          this.CONSUME(T.LBracket);
          const element = this.SUBRULE(this.gdlType);
          this.CONSUME(T.RBracket);
          this.ACTION(() => { node = { name: { text: 'List', span: this.span(first) }, element, span: this.span(first, this.last()) }; });
        },
      },
      {
        ALT: () => {
          const name = this.SUBRULE(this.name);
          let size: number | undefined;
          let element: TypeRefNode | undefined;
          this.OPTION(() => {
            this.OR2([
              {
                ALT: () => {
                  this.CONSUME(T.LParen);
                  this.OR3([
                    { ALT: () => { const t = this.CONSUME(T.IntegerLiteral); this.ACTION(() => { size = Number(t.image); }); } },
                    { ALT: () => { element = this.SUBRULE2(this.gdlType); } },
                  ]);
                  this.CONSUME(T.RParen);
                },
              },
              {
                ALT: () => {
                  this.CONSUME(T.LAngle);
                  element = this.SUBRULE3(this.gdlType);
                  this.CONSUME(T.RAngle);
                },
              },
            ]);
          });
          this.ACTION(() => {
            node = { name, ...(size !== undefined ? { size } : {}), ...(element ? { element } : {}), span: this.span(first, this.last()) };
          });
        },
      },
    ]);
    return node;
  });

  public modifier = this.RULE('modifier', (): ConstraintNode => {
    let c!: ConstraintNode;
    this.OR([
      { ALT: () => { const t = this.CONSUME(T.Required); this.ACTION(() => { c = { name: 'required', span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.Unique); this.ACTION(() => { c = { name: 'unique', span: this.span(t) }; }); } },
      {
        ALT: () => {
          const t = this.CONSUME(T.Default);
          this.OPTION(() => this.CONSUME(T.Equals));
          const arg = this.SUBRULE(this.literal);
          this.ACTION(() => { c = { name: 'default', arg, span: this.span(t, this.last()) }; });
        },
      },
      {
        // StackFoundry extension: JDL-style validations, e.g. `minlength(3)`, `min(0)`, `pattern(/^[A-Z]/)`.
        ALT: () => {
          const t = this.CONSUME(T.Identifier);
          this.CONSUME(T.LParen);
          const arg = this.SUBRULE2(this.literal);
          this.CONSUME(T.RParen);
          this.ACTION(() => { c = { name: t.image.toLowerCase(), arg, span: this.span(t, this.last()) }; });
        },
      },
    ]);
    return c;
  });

  public field = this.RULE('field', (): FieldNode => {
    const first = this.LA(1);
    const annotations: AnnotationNode[] = [];
    const constraints: ConstraintNode[] = [];
    let name!: Name;
    let type!: TypeRefNode;
    this.MANY(() => { const a = this.SUBRULE(this.annotation); this.ACTION(() => annotations.push(a)); });
    // go-duck accepts `string(50) name` and `name string(50)`; decide the order deterministically.
    const t1 = this.SUBRULE(this.gdlType);
    const t2 = this.SUBRULE2(this.gdlType);
    let order: 'ambiguous' | 'unclear' | undefined;
    this.ACTION(() => {
      const plain = (t: TypeRefNode) => t.size === undefined && !t.element;
      const typeLike = (t: TypeRefNode) => !plain(t) || GDL_TYPES[t.name.text.toLowerCase()] !== undefined;
      const asName = (t: TypeRefNode): Name => t.name;
      if (typeLike(t1) && plain(t2)) { type = t1; name = asName(t2); }
      else if (typeLike(t2) && plain(t1)) { type = t2; name = asName(t1); }
      else { type = t1; name = asName(t2); order = plain(t1) && plain(t2) ? 'ambiguous' : 'unclear'; }
    });
    this.MANY2({
      // `string(50) name required\n string(64) next`: `Identifier (` is only a validation when it is a validation name.
      GATE: () => !tokenMatcher(this.LA(1), T.Identifier) || (VALIDATION_NAMES.has(this.LA(1).image.toLowerCase()) && tokenMatcher(this.LA(2), T.LParen)),
      DEF: () => { const m = this.SUBRULE(this.modifier); this.ACTION(() => constraints.push(m)); },
    });
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { kind: 'field' as const, name, type, constraints, annotations, ...(doc ? { doc } : {}), ...(order ? { order } : {}), span: this.span(first, this.last()) };
    });
  });

  public objectField = this.RULE('objectField', (): ObjectFieldNode => {
    const first = this.LA(1);
    const name = this.SUBRULE(this.name);
    const members = this.SUBRULE(this.memberBlock);
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { kind: 'object' as const, name, members, ...(doc ? { doc } : {}), span: this.span(first, this.last()) };
    });
  });

  public member = this.RULE('member', (): MemberNode => {
    return this.OR([
      { GATE: () => tokenMatcher(this.LA(2), T.LCurly), ALT: () => this.SUBRULE(this.objectField) },
      { ALT: () => this.SUBRULE(this.field) },
    ]);
  });

  public memberBlock = this.RULE('memberBlock', (): MemberNode[] => {
    const members: MemberNode[] = [];
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      const m = this.SUBRULE(this.member);
      this.ACTION(() => members.push(m));
      this.OPTION(() => this.CONSUME(T.Comma));
    });
    this.CONSUME(T.RCurly);
    return members;
  });

  public entityDecl = this.RULE('entityDecl', (): EntityNode => {
    const first = this.LA(1);
    const annotations: AnnotationNode[] = [];
    this.MANY(() => { const a = this.SUBRULE(this.annotation); this.ACTION(() => annotations.push(a)); });
    this.CONSUME(T.Entity);
    const name = this.SUBRULE(this.name);
    this.MANY2(() => { const a = this.SUBRULE2(this.annotation); this.ACTION(() => annotations.push(a)); });
    const members = this.SUBRULE(this.memberBlock);
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { name, annotations, members, ...(doc ? { doc } : {}), span: this.span(first, this.last()) };
    });
  });

  public document = this.RULE('document', (): GdlStatements => {
    const out: GdlStatements = { entities: [], enums: [], relationships: [], options: [] };
    this.MANY(() => {
      this.OR([
        { ALT: () => { const e = this.SUBRULE(this.entityDecl); this.ACTION(() => out.entities.push(e)); } },
        { ALT: () => { const e = this.SUBRULE(this.enumDecl); this.ACTION(() => out.enums.push(e)); } },
        { ALT: () => { const r = this.SUBRULE(this.relationshipDecl); this.ACTION(() => out.relationships.push(...r)); } },
        { ALT: () => { const o = this.SUBRULE(this.optionDecl); this.ACTION(() => out.options.push(o)); } },
      ]);
    });
    return out;
  });
}
