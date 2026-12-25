# JDL — supported subset (compiler IR v1)

Reference dialect: JHipster Domain Language as documented for JHipster 8 (entities, enums, relationships, options).
StackFoundry implements its own grammar from the public language description; no JHipster code is used. This page is
normative for StackFoundry: anything not listed here is rejected with a diagnostic.

## Lexical rules

- Whitespace is insignificant. `//` and `/* */` comments are ignored. A `/** ... */` comment directly before an
  entity, field, enum, enum value or relationship becomes its `doc`.
- Identifiers: `[A-Za-z_][A-Za-z0-9_-]*` at the lexical level; entity, field, enum and value **names** must match
  `[A-Za-z][A-Za-z0-9_]*` (`NK3011`). Hyphens are only meaningful in option values such as `infinite-scroll`.
- Reserved words: `entity enum relationship required unique default true false`. The words `to with except
  application deployment` are keywords only where the grammar expects them and are otherwise usable as names.
- Literals: `"double"` or `'single'` quoted strings, integers, decimals, `/regex/`.
- JDL type names are **case-sensitive** (`String`, not `string`; the hint suggests the right spelling).

## Grammar (EBNF)

```ebnf
document      = { entity | enum | relationships | option | application | deployment } ;
entity        = { annotation } "entity" Name [ "(" TableName ")" ] [ "{" { field [ "," ] } "}" ] ;
field         = { annotation } Name Type { validation } ;
validation    = "required" | "unique" | ValidationName "(" literal ")" ;
annotation    = "@" Name [ "(" literal { "," literal } ")" ] ;
enum          = "enum" Name "{" { EnumValue [ "(" literal ")" ] [ "," ] } "}" ;
relationships = "relationship" Kind "{" { side "to" side [ "with" Name ] [ "," ] } "}" ;
side          = Entity [ "{" Field [ "(" DisplayField ")" ] [ "required" ] "}" ] ;
option        = OptionName target { "," target } [ "with" Value ] [ "except" Entity { "," Entity } ] ;
target        = "*" | "all" | Entity ;
application   = "application" "{" { "config" config | option } "}" ;   (* `entities ...` is an option *)
deployment    = "deployment" config ;
config        = "{" { Key value [ "," ] } "}" ;
value         = literal | Name { "." Name } | "[" [ value { "," value } ] "]" ;
```

## Field types

| JDL | IR scalar | Notes |
|---|---|---|
| `String` | `string` | |
| `Integer`, `Long` | `integer`, `long` | |
| `BigDecimal`, `Float`, `Double` | `decimal`, `float`, `double` | |
| `Boolean` | `boolean` | |
| `LocalDate`, `ZonedDateTime`, `Instant`, `Duration` | `date`, `zonedDateTime`, `instant`, `duration` | |
| `UUID` | `uuid` | |
| `Blob`, `AnyBlob`, `ImageBlob`, `TextBlob` | `blob`, `blob`, `imageBlob`, `text` | |
| `LocalTime` | `time` | StackFoundry extension |
| `Json` / `JSON` | `json` | StackFoundry extension (go-duck `jsonb` parity) |
| an enum name | enum reference | |

An entity name used as a field type is rejected (`NK3014`); declare a relationship.

## Validations

| Validation | Applies to | IR |
|---|---|---|
| `required` | all | `required: true` |
| `unique` | all except blobs | `unique: true` |
| `minlength(n)`, `maxlength(n)` | `String`, `TextBlob` | `constraints.minLength/maxLength` |
| `min(n)`, `max(n)` | numeric types (whole numbers for `Integer`/`Long`) | `constraints.min/max` (decimal strings, no precision loss) |
| `minbytes(n)`, `maxbytes(n)` | `Blob`, `AnyBlob`, `ImageBlob`, `TextBlob` | `constraints.minBytes/maxBytes` |
| `pattern(/re/)` | `String` | `constraints.pattern` (must compile as a JavaScript `u` regex) |

A validation on the wrong type is `NK3006`; a bad value, `min > max`, or a repeated validation is `NK3007`.

## Entity annotations and options

Annotations (`@dto(mapstruct)`) and option statements (`dto * with mapstruct`) are the same setting, written two ways.

| Setting | Value | IR |
|---|---|---|
| `dto` | `mapstruct` | `features.dto` |
| `service` | `serviceClass` \| `serviceImpl` | `features.service` |
| `paginate` / `pagination` | `pagination` \| `infinite-scroll` | `features.pagination` |
| `search` | `elasticsearch` | `features.searchable` |
| `readOnly`, `filter`, `skipClient`, `skipServer`, `embedded` | none | `features.readOnly`, `features.filterable`, `features.skipClient`, `features.skipServer`, `embedded` |
| `noFluentMethod`, `angularSuffix`, `clientRootFolder`, `changelogDate` | as JHipster | ignored with warning `NK4101` (Java/JHipster-UI specific) |
| `microservice` | service name | `service` (owning gateway/microservice; see below) |
| go-duck annotations (`@Audited`, `@SoftDelete`, ...) and `@tenancy(...)` | see [gdl.md](gdl.md) | accepted in JDL too (StackFoundry extension) |

Targets: `*` or `all` (every entity), or a comma list; `except` removes entities. Unknown option names are `NK4002`;
unknown targets `NK3009`; wrong values `NK3013`.

## Relationships

Kinds: `OneToOne`, `OneToMany`, `ManyToOne`, `ManyToMany` (case-sensitive). `A{b(name) required} to B{a}`:

- `b` is the navigation field on `A`, `(name)` the display field taken from `B`, `required` applies to that end.
- Omitted owner-side name: `lowerFirst(target)` (JHipster convention). Omitted inverse name: the relationship is
  unidirectional (`to.field` absent in the IR).
- Navigation names must not collide with fields or other relationships of the entity (`NK3004`).
- `with builtInEntity` / `with jpaDerivedIdentifier` and relationship annotations are not supported yet (`NK4001` /
  syntax error). The built-in `User` entity is not implicit: declare it.

## Applications, deployments and services (Phase 5, ADR 0027)

`application { config { baseName store, applicationType microservice, serverPort 8081 } entities A, B }` becomes
`applications[]` in the IR (`name` = `baseName`, letters and digits; `type` = `monolith` (default), `gateway` or
`microservice`; `port` = `serverPort`; every config entry is kept in `config`). `entities` takes `*`, a list and
`except`; other options inside the block (`dto * with mapstruct`) apply to that application's entities only.
`deployment { deploymentType kubernetes appsFolders [gateway, store] }` becomes `deployments[]` (`docker-compose` or
`kubernetes`; others are `NK4001`).

Ownership (`entities[].service`): a microservice owns the entities it lists; a gateway owns the ones no microservice
lists; `microservice A, B with store` assigns owners directly and must agree with the blocks (`NK3012`). With
gateways or microservices declared, every entity needs an owner (`NK3018`), and a monolith cannot be mixed in.
A relationship between entities of different services is allowed only as a one-way `ManyToOne` or `OneToOne` from
the entity that stores the reference, without an inverse field or display field (ADR 0035): the owning service keeps
the id and checks it against the other service's API. Anything else is refused (`NK3019`).
StackFoundry's project config still decides auth, database and the rest; JHipster settings such as
`packageName` or `buildTool` are kept in `config` but not used.

## Not supported in IR v1

`reactive` applications, `openshift` / `docker-swarm` deployments, field annotations other than `@Version`, relationship annotations and options,
`use` / `deployment` shorthands, JDL constants.
