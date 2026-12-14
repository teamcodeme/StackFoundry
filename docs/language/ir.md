# Canonical IR v1 and diagnostics

The IR is defined once, as a Zod schema in `packages/core/compiler/src/ir/schema.ts`. TypeScript types are inferred from it,
every successful compile is checked against it (a mismatch is an internal compiler error, not a user diagnostic),
`validateIR(value)` checks untrusted IR such as snapshot files, and `irJsonSchema()` exports JSON Schema
(draft 2020-12) for Studio, editors and generators written in other languages. All objects are strict: unknown keys
are rejected.

## Shape

```text
SchemaIR
  irVersion: 1
  sources[]:        { file, dialect: jdl | gdl }
  enums[]:          { name, values[{ name, value?, doc? }] (≥1), doc?, span? }
  entities[]:       { name, tableName?, storage: relational | document, embedded,
                      tenancy: inherit | tenant | global | system,
                      publicActions[]: read | create | update | delete,
                      features: { audited?, searchable?, federated?, softDelete?, draftable?, trackViews?,
                                  archiveStatus?, activeStatus?, markedForDeletion?, readOnly?, filterable?,
                                  pagination?, dto?, service?, skipClient?, skipServer? },
                      service?,            (* owning gateway/microservice, ADR 0027 *)
                      fields[], doc?, span? }
  relationships[]:  { kind: OneToOne | OneToMany | ManyToOne | ManyToMany,
                      from: { entity, field?, displayField?, required },
                      to:   { entity, field?, displayField?, required }, doc?, span? }
  applications[]?:  { name, type: monolith | gateway | microservice, port?, entities[], config{}, span? }
  deployments[]?:   { type: docker-compose | kubernetes, applications[], config{}, span? }
                    (both present only when the schema declares such blocks)

Field
  { name, type, required, unique, version, constraints, default?, doc?, span? }
  type        = { kind: scalar, scalar } | { kind: enum, enum } | { kind: list, element: type }
              | { kind: object, fields: Field[] }
  scalar      = string | text | integer | long | float | double | decimal | boolean | date | time | instant
              | zonedDateTime | duration | uuid | json | blob | imageBlob
  constraints = { minLength?, maxLength?, min?, max?, minBytes?, maxBytes?, pattern? }
  default     = { kind: string | number | boolean | enum, value }
```

## Normalisation rules

- **Target-neutral.** The IR records what the schema declares. Table/column naming, SQL types, default page sizes
  and similar decisions belong to generators (ADR 0001). A JDL table name is kept only when declared.
- **Absent means undeclared.** `features` only contains flags that were set; generators decide defaults.
- **Precision-safe numbers.** `min`, `max` and numeric defaults are decimal strings, so `BigDecimal` bounds never
  pass through a binary float.
- **Ordering.** `enums` and `entities` sorted by name; `relationships` by `(from.entity, from.field, to.entity,
  to.field, kind)`; `fields` keep source order; `publicActions` in `read, create, update, delete` order;
  object keys (including `features`) follow the schema's declaration order.
- **Spans.** Every entity, field, enum and relationship carries `{ file, start, end }` with zero-based UTF-16
  offsets and one-based line/column. `canonicalize(ir)` removes spans and `sources`, which is what equivalence and
  golden tests compare.
- **Identity.** Names are compared case-insensitively for collisions (an entity `Order` and `order` cannot coexist),
  but kept as written.
- **Versioning.** Any incompatible change to this shape bumps `irVersion` and needs a `v2.0` branch (versioned
  branch strategy). Adding an optional key is a minor change.

## Diagnostics

`{ code, severity: error | warning, message, span?, hint? }`, formatted as
`file:line:col severity CODE: message (hint: ...)`. Codes are stable and never reused for another meaning.

| Code | Meaning |
|---|---|
| NK1001 | Unsupported explicit dialect |
| NK1002 | Cannot infer dialect from the file extension |
| NK1003 | Invalid source (path, missing text, duplicate file) |
| NK1004 | Input exceeds compiler limits (size, file count, brace depth) |
| NK2001 | Unrecognised characters |
| NK2002 | Syntax error |
| NK3001 | Duplicate entity |
| NK3002 | Duplicate enum |
| NK3003 | Entity and enum share a name |
| NK3004 | Duplicate field or relationship name on an entity |
| NK3005 | Unknown type, or field order cannot be decided |
| NK3006 | Constraint, size or annotation not applicable to the type |
| NK3007 | Invalid constraint value (range, regex, contradiction, repetition) |
| NK3008 | Default value incompatible with the type |
| NK3009 | Unknown entity |
| NK3010 | Duplicate enum value |
| NK3011 | Invalid or reserved name (including a declared `id`) |
| NK3012 | Conflicting entity settings (nested objects in a relational entity, `open` on an embedded entity) |
| NK3013 | Invalid argument for an annotation, option or directive (also an empty enum) |
| NK3014 | Entity used as a field type |
| NK3015 | Nested objects deeper than 8 levels |
| NK3016 | Unknown display field |
| NK3017 | Unknown application (in `microservice ... with`, or `appsFolders`) |
| NK3018 | Invalid application or deployment setting (missing `baseName`, bad port, unowned entity, monolith mixed with services) |
| NK3019 | Relationship across services |
| NK4001 | Recognised but not supported in this compiler version |
| NK4002 | Unknown annotation, option, directive or validation |
| NK4101 | Accepted but ignored (warning) |
| NK5001 | Config syntax error (YAML/JSON, duplicate keys, aliases) |
| NK5002 | Invalid config value or unknown config key |
| NK5003 | Schema or config path not found |
| NK5101 | Capability not supported by the selected provider |
| NK5102 | Provider version not in the capability registry |
| NK5103 | The schema uses something the config does not enable (e.g. `@Searchable` without a search integration) |
| NK5104 | Setting has no effect on the selected provider (warning) |
| NK6001 | Conversion would lose information (error; warning with `--allow-loss`) |
| NK6002 | Conversion output uses a StackFoundry extension (warning) |
