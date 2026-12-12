/** JDL grammar (supported subset, see docs/language/jdl.md). Field-first: `name String required`. */
import { tokenMatcher } from 'chevrotain';
import type {
  AnnotationNode, ConstraintNode, EntityNode, EnumNode, FieldNode, Literal, MemberNode, Name, OpaqueBlockNode, OptionNode, RelationshipNode, TypeRefNode,
} from '../ast.js';
import { BaseSchemaParser } from '../parser-base.js';
import * as T from '../tokens.js';

export interface JdlStatements {
  entities: EntityNode[];
  enums: EnumNode[];
  relationships: RelationshipNode[];
  options: OptionNode[];
  unsupported: OpaqueBlockNode[];
}

export class JdlParser extends BaseSchemaParser {
  constructor() {
    super(T.allTokens);
    this.performSelfAnalysis();
  }

  public jdlType = this.RULE('jdlType', (): TypeRefNode => {
    const n = this.SUBRULE(this.name);
    return this.ACTION(() => ({ name: n, span: n.span }));
  });

  public validation = this.RULE('validation', (): ConstraintNode => {
    let c!: ConstraintNode;
    this.OR([
      { ALT: () => { const t = this.CONSUME(T.Required); this.ACTION(() => { c = { name: 'required', span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.Unique); this.ACTION(() => { c = { name: 'unique', span: this.span(t) }; }); } },
      {
        ALT: () => {
          const t = this.CONSUME(T.Identifier);
          this.CONSUME(T.LParen);
          const arg = this.SUBRULE(this.literal);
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
    this.MANY(() => { const a = this.SUBRULE(this.annotation); this.ACTION(() => annotations.push(a)); });
    const name = this.SUBRULE(this.name);
    const type = this.SUBRULE(this.jdlType);
    this.MANY2({
      // `name String required\n other Type`: only `Identifier (` starts a validation, not the next field's name.
      GATE: () => !tokenMatcher(this.LA(1), T.Identifier) || tokenMatcher(this.LA(2), T.LParen),
      DEF: () => { const v = this.SUBRULE(this.validation); this.ACTION(() => constraints.push(v)); },
    });
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { kind: 'field' as const, name, type, constraints, annotations, ...(doc ? { doc } : {}), span: this.span(first, this.last()) };
    });
  });

  public entityDecl = this.RULE('entityDecl', (): EntityNode => {
    const first = this.LA(1);
    const annotations: AnnotationNode[] = [];
    const members: MemberNode[] = [];
    let tableName: Name | undefined;
    this.MANY(() => { const a = this.SUBRULE(this.annotation); this.ACTION(() => annotations.push(a)); });
    this.CONSUME(T.Entity);
    const name = this.SUBRULE(this.name);
    this.OPTION(() => {
      this.CONSUME(T.LParen);
      tableName = this.SUBRULE2(this.name);
      this.CONSUME(T.RParen);
    });
    this.OPTION2(() => {
      this.CONSUME(T.LCurly);
      this.MANY2(() => {
        const f = this.SUBRULE(this.field);
        this.ACTION(() => members.push(f));
        this.OPTION3(() => this.CONSUME(T.Comma));
      });
      this.CONSUME(T.RCurly);
    });
    return this.ACTION(() => {
      const doc = this.docFor(first);
      return { name, ...(tableName ? { tableName } : {}), annotations, members, ...(doc ? { doc } : {}), span: this.span(first, this.last()) };
    });
  });

  public opaqueBlock = this.RULE('opaqueBlock', (): void => {
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      this.OR([
        { ALT: () => this.SUBRULE(this.opaqueBlock) },
        { ALT: () => { this.CONSUME(T.Atom); } },
      ]);
    });
    this.CONSUME(T.RCurly);
  });

  public unsupportedBlock = this.RULE('unsupportedBlock', (): OpaqueBlockNode => {
    const kw = this.OR([
      { ALT: () => this.CONSUME(T.Application) },
      { ALT: () => this.CONSUME(T.Deployment) },
    ]);
    this.SUBRULE(this.opaqueBlock);
    return this.ACTION(() => ({ keyword: this.toName(kw), span: this.span(kw, this.last()) }));
  });

  public document = this.RULE('document', (): JdlStatements => {
    const out: JdlStatements = { entities: [], enums: [], relationships: [], options: [], unsupported: [] };
    this.MANY(() => {
      this.OR([
        { ALT: () => { const e = this.SUBRULE(this.entityDecl); this.ACTION(() => out.entities.push(e)); } },
        { ALT: () => { const e = this.SUBRULE(this.enumDecl); this.ACTION(() => out.enums.push(e)); } },
        { ALT: () => { const r = this.SUBRULE(this.relationshipDecl); this.ACTION(() => out.relationships.push(...r)); } },
        { ALT: () => { const u = this.SUBRULE(this.unsupportedBlock); this.ACTION(() => out.unsupported.push(u)); } },
        { ALT: () => { const o = this.SUBRULE(this.optionDecl); this.ACTION(() => out.options.push(o)); } },
      ]);
    });
    return out;
  });
}

export type { Literal };
