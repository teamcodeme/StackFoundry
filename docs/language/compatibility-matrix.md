# JDL / GDL compatibility matrix

Legend: **✔** native in that dialect · **ext** StackFoundry extension accepted in that dialect · **✖** rejected with a
diagnostic · **warn** accepted, ignored, warning `NK4101` · go-duck column: behaviour of go-duck-cli 2.23.1
(parser at commit bed41b1). Every StackFoundry row is covered by tests in `tests/compiler/*.test.mjs`.

## Declarations

| Construct | JDL | GDL | go-duck | IR |
|---|---|---|---|---|
| Entity with fields | ✔ | ✔ | ✔ | `entities[]` |
| Entity without body (`entity A`) | ✔ | ✖ | ✖ | `fields: []` |
| Explicit table name `entity A (a_table)` | ✔ | ✖ | ✖ | `tableName` |
| Doc comments `/** */` | ✔ | ✔ | ignored | `doc` |
| Enum | ✔ | ✔ | ✔ | `enums[]` |
| Enum value with custom value `A (x)` | ✔ | ✔ | ✖ | `values[].value` |
| Quoted enum values `"A"` | ✖ | ✔ | ✔ | value name |
| Multi-file schema, cross-file references | ✔ | ✔ | ✔ (merged snapshots) | one IR, `sources[]` |
| Mixed JDL + GDL files in one compile | ✔ | ✔ | ✖ | one IR |
| `application { }`, `deployment { }` | ✔ (P5) | n/a | n/a | `applications[]`, `deployments[]` |
| JDL constants (`MAX = 10`) | ✖ | n/a | n/a | — |

## Field types

| Type | JDL | GDL | go-duck | IR |
|---|---|---|---|---|
| String / string | ✔ `String` | ✔ `string` | ✔ | `string` |
| Sized string | `maxlength(n)` | ✔ `string(n)` | ✔ | `string` + `maxLength` |
| Text | ✔ `TextBlob` | ✔ `text`, `textblob` | ✔ | `text` |
| Integer / Long | ✔ | ✔ `int`, `integer`, `int(32)`, `int(64)`, `long` | ✔ (size ignored) | `integer` / `long` |
| Float / Double / BigDecimal | ✔ | ✔ | ✔ | `float` / `double` / `decimal` |
| Boolean | ✔ | ✔ `bool`, `boolean` | ✔ | `boolean` |
| LocalDate | ✔ | ✔ `date`, `localdate` | ✔ | `date` |
| Time of day | ext `LocalTime` | ✔ `time` | ✔ | `time` |
| Instant | ✔ | ✔ `instant`, `datetime` | ✔ | `instant` |
| ZonedDateTime, Duration, UUID | ✔ | ✔ | ✔ | `zonedDateTime`, `duration`, `uuid` |
| Blob, AnyBlob, ImageBlob | ✔ | ✔ | ✔ | `blob`, `blob`, `imageBlob` |
| JSON / JSONB | ext `Json` | ✔ `json`, `jsonb` | ✔ | `json` |
| List `[T]`, `List(T)`, `List<T>` | ✖ | ✔ | ✔ | `list` |
| Nested document object | ✖ | ✔ (`@Document`/`@Embed` only) | ✔ | `object` |
| Enum reference | ✔ (exact case) | ✔ (any case) | ✔ | `enum` |
| Entity as field type | ✖ `NK3014` | ✖ `NK3014` | heuristic | — |
| Name-first field order | ✔ (only form) | ✔ (go-duck compatibility) | ✔ heuristic | — |

## Field constraints

| Constraint | JDL | GDL | go-duck | IR |
|---|---|---|---|---|
| required, unique | ✔ | ✔ | ✔ | `required`, `unique` |
| default value | ✖ | ✔ `default=v` | ✔ (unquoted strings too) | `default` (typed) |
| minlength / maxlength | ✔ | ext | ✖ | `constraints` |
| min / max | ✔ | ext | ✖ | `constraints` (decimal strings) |
| minbytes / maxbytes | ✔ | ext | ✖ | `constraints` |
| pattern | ✔ `/re/` | ext `"re"` | ✖ | `constraints.pattern` |
| `@Version` optimistic lock | ext | ✔ | ✔ | `version` |

## Entity settings

| Setting | JDL | GDL | go-duck | IR |
|---|---|---|---|---|
| `@Document` / `@isDocument` | ext | ✔ | ✔ | `storage: document` |
| `@Embed` / JDL `embedded` | ✔ `@embedded` | ✔ `@Embed` | ✔ | `embedded` |
| `@Searchable` / `search with elasticsearch` | ✔ (option) / ext | ✔ | ✔ | `features.searchable` |
| `@Federated` `@Audited` `@Draftable` `@TrackViews` | ext | ✔ | ✔ | `features.*` |
| `@SoftDelete` / `softDelete` directive | ext | ✔ | ✔ | `features.softDelete` |
| `@ArchiveStatus` / `archived` directive | ext | ✔ | ✔ | `features.archiveStatus` |
| `@ActiveStatus` / `@IsActive` | ext | ✔ | ✔ | `features.activeStatus` |
| `@Delete` | ext | ✔ | ✔ (purges files) | `features.markedForDeletion`: reviewed removal plan with approval (P3) |
| `open Entity(actions)` | ext `@open(read)` | ✔ | ✔ (unknown actions ignored) | `publicActions` |
| `open Entity(none)` | ext | ✔ | ✔ | `publicActions: []` |
| `@tenancy(tenant\|global\|system)` | ext | ext | ✖ | `tenancy` |
| `dto ... with mapstruct` | ✔ | ext | ✖ | `features.dto` |
| `service ... with serviceClass\|serviceImpl` | ✔ | ext | ✖ | `features.service` |
| `paginate ... with pagination\|infinite-scroll` | ✔ | ext | ✖ (always paginated) | `features.pagination` |
| `filter` | ✔ | ext | ✖ (filters always on) | `features.filterable` |
| `readOnly`, `skipClient`, `skipServer` | ✔ | ext | ✖ | `features.*` |
| `noFluentMethod`, `angularSuffix`, `clientRootFolder`, `changelogDate` | warn | warn | ✖ | — |
| `microservice` | ✔ (P5) | ✖ | ✖ | `entities[].service` |
| Unknown annotation / option | ✖ `NK4002` | ✖ `NK4002` | silently ignored | — |
| `*` / `all` targets, `except` lists | ✔ | ✔ | `*` only | applied per entity |

## Relationships

| Feature | JDL | GDL | go-duck | IR |
|---|---|---|---|---|
| OneToOne, OneToMany, ManyToOne, ManyToMany | ✔ | ✔ | ✔ | `kind` |
| Navigation field names `A{b}` | ✔ | ✔ | ✔ | `from.field` / `to.field` |
| Display field `A{b(name)}` | ✔ | ✔ | ✖ | `displayField` |
| `required` inside braces | ✔ | ✔ | ✔ (any `required` on the line marks the owner side) | `required` per end |
| Trailing `required` after the pair | ✖ | ✔ | ✔ | `from.required` |
| Default names when omitted | owner `lowerFirst(target)`, inverse absent | go-duck rules (pluralised, both ends) | ✔ | `field` |
| `with builtInEntity`, `jpaDerivedIdentifier` | ✖ `NK4001` | n/a | n/a | — |
| Relationship annotations (`@OnDelete`) | ✖ | ✖ | ✖ | — |
| Arrow form `A(b) -> B(a)` | n/a | ✖ | silently ignored | — |

Because default relationship names differ by dialect, JDL and GDL schemas are only IR-equivalent when navigation
names are written explicitly (as in `tests/fixtures/dialects/equivalent`).
