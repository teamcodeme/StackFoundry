/**
 * StackFoundry canonical IR, version 1. The Zod schema is the single source of truth: TypeScript types are
 * inferred from it, every compile result is checked against it, and `irJsonSchema()` exports it for tools.
 */
import { z } from 'zod';

const position = z.strictObject({ offset: z.number().int().nonnegative(), line: z.number().int().positive(), column: z.number().int().positive() });
export const SourceSpanSchema = z.strictObject({ file: z.string(), start: position, end: position });

const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'must be an identifier');

export const ScalarKindSchema = z.enum([
  'string', 'text', 'integer', 'long', 'float', 'double', 'decimal', 'boolean',
  'date', 'time', 'instant', 'zonedDateTime', 'duration', 'uuid', 'json', 'blob', 'imageBlob',
]);
export type ScalarKind = z.infer<typeof ScalarKindSchema>;

export type FieldType =
  | { readonly kind: 'scalar'; readonly scalar: ScalarKind }
  | { readonly kind: 'enum'; readonly enum: string }
  | { readonly kind: 'list'; readonly element: FieldType }
  | { readonly kind: 'object'; readonly fields: readonly Field[] };

export const ConstraintsSchema = z.strictObject({
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.string().optional(),
  max: z.string().optional(),
  minBytes: z.number().int().nonnegative().optional(),
  maxBytes: z.number().int().positive().optional(),
  pattern: z.string().optional(),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

export const DefaultValueSchema = z.union([
  z.strictObject({ kind: z.literal('string'), value: z.string() }),
  z.strictObject({ kind: z.literal('number'), value: z.string().regex(/^-?\d+(\.\d+)?$/) }),
  z.strictObject({ kind: z.literal('boolean'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('enum'), value: identifier }),
]);
export type DefaultValue = z.infer<typeof DefaultValueSchema>;

export interface Field {
  readonly name: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly unique: boolean;
  /** Optimistic-locking version column (GDL `@Version`). */
  readonly version: boolean;
  readonly constraints: Constraints;
  readonly default?: DefaultValue | undefined;
  readonly doc?: string | undefined;
  readonly span?: z.infer<typeof SourceSpanSchema> | undefined;
}

export const FieldTypeSchema: z.ZodType<FieldType> = z.lazy(() => z.union([
  z.strictObject({ kind: z.literal('scalar'), scalar: ScalarKindSchema }),
  z.strictObject({ kind: z.literal('enum'), enum: identifier }),
  z.strictObject({ kind: z.literal('list'), element: FieldTypeSchema }),
  z.strictObject({ kind: z.literal('object'), fields: z.array(FieldSchema) }),
]));

export const FieldSchema: z.ZodType<Field> = z.lazy(() => z.strictObject({
  name: identifier,
  type: FieldTypeSchema,
  required: z.boolean(),
  unique: z.boolean(),
  version: z.boolean(),
  constraints: ConstraintsSchema,
  default: DefaultValueSchema.optional(),
  doc: z.string().optional(),
  span: SourceSpanSchema.optional(),
}));

export const CrudActionSchema = z.enum(['read', 'create', 'update', 'delete']);
export type CrudAction = z.infer<typeof CrudActionSchema>;

/** Behavioural features. Absent means "not declared"; generators decide defaults. */
export const EntityFeaturesSchema = z.strictObject({
  audited: z.boolean().optional(),
  searchable: z.boolean().optional(),
  federated: z.boolean().optional(),
  softDelete: z.boolean().optional(),
  draftable: z.boolean().optional(),
  trackViews: z.boolean().optional(),
  archiveStatus: z.boolean().optional(),
  activeStatus: z.boolean().optional(),
  /** GDL `@Delete`: the next regeneration plan proposes removal. Never deletes data without approval. */
  markedForDeletion: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  filterable: z.boolean().optional(),
  pagination: z.enum(['pagination', 'infinite-scroll']).optional(),
  dto: z.enum(['mapstruct']).optional(),
  service: z.enum(['serviceClass', 'serviceImpl']).optional(),
  skipClient: z.boolean().optional(),
  skipServer: z.boolean().optional(),
});
export type EntityFeatures = z.infer<typeof EntityFeaturesSchema>;

export const EntitySchema = z.strictObject({
  name: identifier,
  tableName: z.string().optional(),
  storage: z.enum(['relational', 'document']),
  embedded: z.boolean(),
  /** Data ownership for multi-tenancy (ADR 0006). `inherit` = project default decides. */
  tenancy: z.enum(['inherit', 'tenant', 'global', 'system']),
  /** Actions callable without authentication (GDL `open`). Empty = all actions require auth. */
  publicActions: z.array(CrudActionSchema),
  features: EntityFeaturesSchema,
  fields: z.array(FieldSchema),
  doc: z.string().optional(),
  span: SourceSpanSchema.optional(),
});
export type Entity = z.infer<typeof EntitySchema>;

export const EnumSchema = z.strictObject({
  name: identifier,
  values: z.array(z.strictObject({ name: identifier, value: z.string().optional(), doc: z.string().optional() })).min(1),
  doc: z.string().optional(),
  span: SourceSpanSchema.optional(),
});
export type EnumDef = z.infer<typeof EnumSchema>;

export const RelationshipKindSchema = z.enum(['OneToOne', 'OneToMany', 'ManyToOne', 'ManyToMany']);
export type RelationshipKind = z.infer<typeof RelationshipKindSchema>;

const relationshipEnd = z.strictObject({
  entity: identifier,
  /** Navigation field on this entity. Absent on the inverse end of a unidirectional relationship. */
  field: identifier.optional(),
  displayField: identifier.optional(),
  required: z.boolean(),
});

export const RelationshipSchema = z.strictObject({
  kind: RelationshipKindSchema,
  from: relationshipEnd,
  to: relationshipEnd,
  doc: z.string().optional(),
  span: SourceSpanSchema.optional(),
});
export type Relationship = z.infer<typeof RelationshipSchema>;

export const SchemaIRSchema = z.strictObject({
  irVersion: z.literal(1),
  sources: z.array(z.strictObject({ file: z.string(), dialect: z.enum(['jdl', 'gdl']) })),
  enums: z.array(EnumSchema),
  entities: z.array(EntitySchema),
  relationships: z.array(RelationshipSchema),
});
export type SchemaIR = z.infer<typeof SchemaIRSchema>;

export type IRValidation = { readonly ok: true; readonly ir: SchemaIR } | { readonly ok: false; readonly issues: readonly string[] };

/** Validate untrusted IR (e.g. read from a snapshot file). */
export function validateIR(value: unknown): IRValidation {
  const r = SchemaIRSchema.safeParse(value);
  if (r.success) return { ok: true, ir: r.data };
  return { ok: false, issues: r.error.issues.map(i => `${i.path.join('.') || '<root>'}: ${i.message}`) };
}

/** JSON Schema (draft 2020-12) for IR v1, for editors, Studio and external generators. */
export function irJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(SchemaIRSchema) as Record<string, unknown>;
}

/** Strip source-specific data (spans, source list) so equivalent JDL and GDL schemas compare equal. */
export function canonicalize(ir: SchemaIR): Omit<SchemaIR, 'sources'> {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) if (k !== 'span') out[k] = strip(v);
      return out;
    }
    return value;
  };
  const { sources: _sources, ...rest } = ir;
  return strip(rest) as Omit<SchemaIR, 'sources'>;
}
