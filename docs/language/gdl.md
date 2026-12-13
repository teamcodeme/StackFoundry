# GDL — supported subset (compiler IR v1)

Reference dialect: go-duck Language as documented in the go-duck-cli README (v2.23.1, "GDL 101") and as accepted
by go-duck's own sample schemas (`GDL/*.gdl` at commit bed41b1). StackFoundry implements its own grammar; no go-duck
code is used. Where go-duck's regex parser is lenient or silently ignores input, StackFoundry is strict and says so
(see the last section).

## Lexical rules

Same as [JDL](jdl.md#lexical-rules), except that **type keywords are case-insensitive** (`string`, `String`,
`STRING`) and enum references are matched exactly first, then case-insensitively.

## Grammar (EBNF)

```ebnf
document      = { entity | enum | relationships | directive } ;
entity        = { annotation } "entity" Name { annotation } block ;
block         = "{" { member [ "," ] } "}" ;
member        = object | field ;
object        = Name block ;                          (* nested document field *)
field         = { annotation } term term { modifier } ;  (* "string(50) name" or "name string(50)" *)
term          = "[" term "]" | Name [ "(" ( Integer | term ) ")" | "<" term ">" ] ;
modifier      = "required" | "unique" | "default" [ "=" ] literal
              | ValidationName "(" literal ")" ;      (* StackFoundry extension *)
annotation    = "@" Name [ "(" literal { "," literal } ")" ] ;
enum          = "enum" Name "{" { ( Name | String ) [ "," ] } "}" ;
relationships = "relationship" Kind "{" { side "to" side [ "required" ] [ "," ] } "}" ;
side          = Entity [ "{" Field [ "(" DisplayField ")" ] [ "required" ] "}" ] ;
directive     = Name target { "," target } [ "with" Value ] [ "except" Entity { "," Entity } ] ;
target        = "*" | Entity [ "(" Name { "," Name } ")" ] ;
```

### Field order

GDL is type-first (`string(120) name`), but go-duck also accepts name-first (`name String`, `tags List(String)`) and
its own samples use both. StackFoundry decides deterministically from the two words of a field:

1. If one word has type syntax (`(...)`, `<...>`, `[...]`) or is a type keyword and the other is a plain word, the
   former is the type.
2. If both are plain words (`Status status` / `status Status`), a declared enum name is the type; otherwise the
   first word is the type.
3. If both have type syntax, the field is rejected (`NK3005`).

Avoid field names that are type keywords (`date`, `time`, `text`): `Status date` reads as a `date` field named
`Status`, as it does in go-duck.

## Types

| GDL (any case) | IR | Notes |
|---|---|---|
| `string`, `string(N)` | `string`, `maxLength: N` | N ≥ 1 |
| `text`, `textblob` | `text` | |
| `int`, `integer`, `int(32)` | `integer` | `int(64)` → `long`; other sizes `NK3007` |
| `long` | `long` | |
| `float`, `double`, `bigdecimal` | `float`, `double`, `decimal` | |
| `bool`, `boolean` | `boolean` | |
| `date`, `localdate` | `date` | |
| `time` | `time` | |
| `datetime`, `instant` | `instant` | |
| `zoneddatetime`, `duration`, `uuid` | `zonedDateTime`, `duration`, `uuid` | |
| `json`, `jsonb` | `json` | |
| `blob`, `anyblob`, `imageblob` | `blob`, `blob`, `imageBlob` | |
| `[T]`, `List(T)`, `List<T>` | `list` of T | lists of lists allowed |
| `name { ... }` | `object` with nested fields | only in `@Document` or `@Embed` entities (`NK3012`); 8 levels max |
| enum name | enum reference | |

## Modifiers

| Modifier | IR | Rules |
|---|---|---|
| `required` | `required: true` | |
| `unique` | `unique: true` | not on lists, objects, json or blobs |
| `default=value` (`=` optional) | `default` | strings must be quoted; booleans `true`/`false` (any case); whole numbers for int/long; enum values must exist; no defaults for dates, uuid, json, blobs yet (`NK3008`) |
| `minlength(n)` `maxlength(n)` `min(n)` `max(n)` `minbytes(n)` `maxbytes(n)` `pattern("re")` | `constraints` | StackFoundry extension, same rules as JDL; `maxlength` must agree with `string(N)` |

## Annotations

Entity annotations go before or after the entity name and are case-insensitive.

| Annotation | IR |
|---|---|
| `@Document`, `@isDocument` | `storage: "document"` |
| `@Embed` | `embedded: true` (cannot be `open`) |
| `@Searchable` `@Federated` `@Audited` `@Draftable` `@SoftDelete` `@TrackViews` `@ArchiveStatus` | matching `features` flag |
| `@ActiveStatus`, `@IsActive` | `features.activeStatus` |
| `@Delete` | `features.markedForDeletion`: the entity is left out of the generated model, so the next plan removes it as a reviewed, approved removal plan (never an automatic purge) |
| `@tenancy(tenant \| global \| system)` | `tenancy` (StackFoundry extension, ADR 0006; default `inherit`) |
| JDL settings (`@dto(mapstruct)`, `@paginate(...)`, ...) | as in [jdl.md](jdl.md) (StackFoundry extension) |
| field `@Version` | `version: true`; integer or long fields only |

## Directives

| Directive | IR |
|---|---|
| `open Car` | `publicActions: [read, create, update, delete]` |
| `open Car(read, create)` | listed actions only |
| `open Car(none)` | no public actions |
| `softDelete *` / `softDelete A, B` | `features.softDelete` |
| `archived *` / `archived A` | `features.archiveStatus` |
| JDL option statements (`dto * with mapstruct`) | accepted (StackFoundry extension) |

Actions are `read`, `create`, `update`, `delete`, `none`; anything else is `NK3013`.

## Relationships

Same syntax as JDL, plus go-duck's trailing `required` (applies to the owner side). Omitted names follow go-duck:
owner side `lowerFirst(target)`, pluralised (`y` → `ies`, else `+s`) for `OneToMany`/`ManyToMany`; inverse side
`lowerFirst(source)`, pluralised for `ManyToOne`/`ManyToMany`. GDL relationships are therefore always
bidirectional.

## Where StackFoundry is stricter than go-duck

Behaviour of go-duck below was read from its parser (`GO-DUCK-CLI/parser/gdl.js`) and generators at commit bed41b1.

| Input | go-duck 2.23 | StackFoundry |
|---|---|---|
| `relationship A(b) -> B(a)` (in go-duck's `test-mongo.gdl`) | silently ignored | `NK2001`/`NK2002` |
| `open Company(read, list)` (in `master_schema.gdl`) | `list` silently ignored | `NK3013` with hint |
| unknown annotation, e.g. `@Indexed` | ignored | `NK4002` |
| `string a default=DRAFT` (unquoted string) | accepted | `NK3008` with hint |
| `int(16)` | size ignored | `NK3007` |

StackFoundry additionally rejects duplicate names (`NK3001`/`NK3004`), a declared `id` field (`NK3011`) and nested
objects in relational entities (`NK3012`); go-duck's behaviour for these was not verified.
