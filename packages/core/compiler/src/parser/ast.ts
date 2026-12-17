/**
 * Dialect-neutral surface syntax tree. Both parsers emit this shape; lowering turns it into the IR.
 * It keeps every construct the parsers accepted (with spans) so that lowering can reject or report
 * anything it does not understand instead of dropping it.
 */
import type { SourceSpan } from '../validator/diagnostics.js';

export type Dialect = 'jdl' | 'gdl';

export interface Name {
  readonly text: string;
  readonly span: SourceSpan;
}

export type Literal =
  | { readonly kind: 'string'; readonly value: string; readonly span: SourceSpan }
  | { readonly kind: 'number'; readonly value: string; readonly span: SourceSpan }
  | { readonly kind: 'boolean'; readonly value: boolean; readonly span: SourceSpan }
  | { readonly kind: 'identifier'; readonly value: string; readonly span: SourceSpan }
  | { readonly kind: 'regex'; readonly value: string; readonly span: SourceSpan };

export interface AnnotationNode {
  readonly name: Name;
  readonly args: readonly Literal[];
  readonly span: SourceSpan;
}

/** Type as written. `size` is `string(100)` / `int(32)`; `element` is a list element type. */
export interface TypeRefNode {
  readonly name: Name;
  readonly size?: number;
  readonly element?: TypeRefNode;
  readonly span: SourceSpan;
}

export interface ConstraintNode {
  /** Lower-cased keyword: required, unique, min, max, minlength, maxlength, minbytes, maxbytes, pattern, default. */
  readonly name: string;
  readonly arg?: Literal;
  readonly span: SourceSpan;
}

export interface FieldNode {
  readonly kind: 'field';
  readonly name: Name;
  readonly type: TypeRefNode;
  readonly constraints: readonly ConstraintNode[];
  readonly annotations: readonly AnnotationNode[];
  readonly doc?: string;
  /**
   * GDL only. go-duck accepts both `string name` and `name string`; the parser decides from type syntax
   * and keywords. `ambiguous`: two plain words (decided by declared enums in lowering, else type-first).
   * `unclear`: both words look like types.
   */
  readonly order?: 'ambiguous' | 'unclear';
  readonly span: SourceSpan;
}

/** GDL nested document field: `clinicalData { ... }`. */
export interface ObjectFieldNode {
  readonly kind: 'object';
  readonly name: Name;
  readonly members: readonly MemberNode[];
  readonly doc?: string;
  readonly span: SourceSpan;
}

export type MemberNode = FieldNode | ObjectFieldNode;

export interface EntityNode {
  readonly name: Name;
  readonly tableName?: Name;
  readonly annotations: readonly AnnotationNode[];
  readonly members: readonly MemberNode[];
  readonly doc?: string;
  readonly span: SourceSpan;
}

export interface EnumValueNode {
  readonly name: Name;
  readonly value?: Literal;
  readonly doc?: string;
  readonly span: SourceSpan;
}

export interface EnumNode {
  readonly name: Name;
  readonly values: readonly EnumValueNode[];
  readonly doc?: string;
  readonly span: SourceSpan;
}

export interface RelationshipSideNode {
  readonly entity: Name;
  readonly field?: Name;
  readonly displayField?: Name;
  readonly required: boolean;
  readonly span: SourceSpan;
}

export interface RelationshipNode {
  readonly kind: Name;
  readonly from: RelationshipSideNode;
  readonly to: RelationshipSideNode;
  /** `required` written after the pair (go-duck form). */
  readonly trailingRequired: boolean;
  /** JDL `with builtInEntity` / `with jpaDerivedIdentifier`. */
  readonly withOption?: Name;
  readonly doc?: string;
  readonly span: SourceSpan;
}

/** One entity in an option/directive target list, e.g. `Car(read, create)` or `*`. */
export interface SelectorItemNode {
  readonly name: Name; // `*` for wildcard; `all` is normalised to `*`
  readonly args: readonly Name[];
  readonly span: SourceSpan;
}

/** JDL `dto * with mapstruct except A` and GDL `softDelete *` / `open Car(read)`. */
export interface OptionNode {
  readonly name: Name;
  readonly targets: readonly SelectorItemNode[];
  readonly value?: Name;
  readonly excepts: readonly Name[];
  readonly span: SourceSpan;
}

/** A value in a JDL `config { }` or `deployment { }` block: a literal, a dotted name (`com.shop`) or a list. */
export type ConfigValueNode =
  | Literal
  | { readonly kind: 'list'; readonly items: readonly Literal[]; readonly span: SourceSpan };

/** `baseName store`, `serverPort 8081`, `appsFolders [gateway, store]`. */
export interface ConfigEntryNode {
  readonly key: Name;
  readonly value: ConfigValueNode;
  readonly span: SourceSpan;
}

/** JDL `application { config { ... } entities A, B ... }` (Phase 5 service assignment). */
export interface ApplicationNode {
  readonly keyword: Name;
  readonly config: readonly ConfigEntryNode[];
  /** `entities` statements and any other option written inside the block (`dto * with mapstruct`). */
  readonly options: readonly OptionNode[];
  readonly span: SourceSpan;
}

/** JDL `deployment { deploymentType kubernetes appsFolders [...] }`. */
export interface DeploymentNode {
  readonly keyword: Name;
  readonly config: readonly ConfigEntryNode[];
  readonly span: SourceSpan;
}

export interface SchemaDocument {
  readonly file: string;
  readonly dialect: Dialect;
  readonly entities: readonly EntityNode[];
  readonly enums: readonly EnumNode[];
  readonly relationships: readonly RelationshipNode[];
  readonly options: readonly OptionNode[];
  readonly applications: readonly ApplicationNode[];
  readonly deployments: readonly DeploymentNode[];
}
