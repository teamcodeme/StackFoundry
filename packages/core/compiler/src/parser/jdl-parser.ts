/** JDL grammar (supported subset, see docs/language/jdl.md). Field-first: `name String required`. */
import { tokenMatcher } from 'chevrotain';
import type {
  AnnotationNode, ApplicationNode, ConfigEntryNode, ConfigValueNode, ConstraintNode, DeploymentNode, EntityNode, EnumNode, FieldNode, Literal, MemberNode, Name, OptionNode,
  RelationshipNode, TypeRefNode,
} from './ast.js';
import { BaseSchemaParser } from './parser-base.js';
import * as T from './tokens.js';

export interface JdlStatements {
  entities: EntityNode[];
  enums: EnumNode[];
  relationships: RelationshipNode[];
  options: OptionNode[];
  applications: ApplicationNode[];
  deployments: DeploymentNode[];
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

  /** A scalar config value: string, number, boolean, or a (dotted) name such as `com.shop.store`. */
  public configScalar = this.RULE('configScalar', (): Literal => {
    let lit!: Literal;
    this.OR([
      { ALT: () => { const t = this.CONSUME(T.StringLiteral); this.ACTION(() => { lit = { kind: 'string', value: T.unquote(t.image), span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.DecimalLiteral); this.ACTION(() => { lit = { kind: 'number', value: t.image, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.IntegerLiteral); this.ACTION(() => { lit = { kind: 'number', value: t.image, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.True); this.ACTION(() => { lit = { kind: 'boolean', value: true, span: this.span(t) }; }); } },
      { ALT: () => { const t = this.CONSUME(T.False); this.ACTION(() => { lit = { kind: 'boolean', value: false, span: this.span(t) }; }); } },
      {
        ALT: () => {
          const startTok = this.LA(1);
          const first = this.SUBRULE(this.name);
          const parts = [first.text];
          this.MANY(() => { this.CONSUME(T.Dot); const n = this.SUBRULE2(this.name); this.ACTION(() => parts.push(n.text)); });
          this.ACTION(() => { lit = { kind: 'identifier', value: parts.join('.'), span: this.span(startTok, this.last()) }; });
        },
      },
    ]);
    return lit;
  });

  public configValue = this.RULE('configValue', (): ConfigValueNode => {
    let value!: ConfigValueNode;
    this.OR([
      {
        ALT: () => {
          const open = this.CONSUME(T.LBracket);
          const items: Literal[] = [];
          this.MANY_SEP({ SEP: T.Comma, DEF: () => { const v = this.SUBRULE(this.configScalar); this.ACTION(() => items.push(v)); } });
          this.CONSUME(T.RBracket);
          this.ACTION(() => { value = { kind: 'list', items, span: this.span(open, this.last()) }; });
        },
      },
      { ALT: () => { const v = this.SUBRULE2(this.configScalar); this.ACTION(() => { value = v; }); } },
    ]);
    return value;
  });

  /** `{ key value [,] key value ... }` */
  public configBody = this.RULE('configBody', (): ConfigEntryNode[] => {
    const out: ConfigEntryNode[] = [];
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      const key = this.SUBRULE(this.name);
      const value = this.SUBRULE(this.configValue);
      this.ACTION(() => out.push({ key, value, span: { ...key.span, end: value.span.end } }));
      this.OPTION(() => this.CONSUME(T.Comma));
    });
    this.CONSUME(T.RCurly);
    return out;
  });

  public applicationDecl = this.RULE('applicationDecl', (): ApplicationNode => {
    const kw = this.CONSUME(T.Application);
    const config: ConfigEntryNode[] = [];
    const options: OptionNode[] = [];
    this.CONSUME(T.LCurly);
    this.MANY(() => {
      this.OR([
        {
          GATE: () => this.LA(1).image === 'config' && tokenMatcher(this.LA(2), T.LCurly),
          ALT: () => { this.CONSUME(T.Identifier); const c = this.SUBRULE(this.configBody); this.ACTION(() => config.push(...c)); },
        },
        { ALT: () => { const o = this.SUBRULE(this.optionDecl); this.ACTION(() => options.push(o)); } },
      ]);
    });
    this.CONSUME(T.RCurly);
    return this.ACTION(() => ({ keyword: this.toName(kw), config, options, span: this.span(kw, this.last()) }));
  });

  public deploymentDecl = this.RULE('deploymentDecl', (): DeploymentNode => {
    const kw = this.CONSUME(T.Deployment);
    const config = this.SUBRULE(this.configBody);
    return this.ACTION(() => ({ keyword: this.toName(kw), config, span: this.span(kw, this.last()) }));
  });

  public document = this.RULE('document', (): JdlStatements => {
    const out: JdlStatements = { entities: [], enums: [], relationships: [], options: [], applications: [], deployments: [] };
    this.MANY(() => {
      this.OR([
        { ALT: () => { const e = this.SUBRULE(this.entityDecl); this.ACTION(() => out.entities.push(e)); } },
        { ALT: () => { const e = this.SUBRULE(this.enumDecl); this.ACTION(() => out.enums.push(e)); } },
        { ALT: () => { const r = this.SUBRULE(this.relationshipDecl); this.ACTION(() => out.relationships.push(...r)); } },
        { ALT: () => { const a = this.SUBRULE(this.applicationDecl); this.ACTION(() => out.applications.push(a)); } },
        { ALT: () => { const d = this.SUBRULE(this.deploymentDecl); this.ACTION(() => out.deployments.push(d)); } },
        { ALT: () => { const o = this.SUBRULE(this.optionDecl); this.ACTION(() => out.options.push(o)); } },
      ]);
    });
    return out;
  });
}

export type { Literal };
