# StackFoundry schema languages

StackFoundry compiles two schema dialects into one canonical IR (`@teamcodeme/stackfoundry-compiler`, Phase 1):

| Document | What it covers |
|---|---|
| [jdl.md](jdl.md) | Supported JDL subset (JHipster Domain Language): grammar, types, validations, options |
| [gdl.md](gdl.md) | Supported GDL subset (go-duck Language): grammar, types, modifiers, annotations, directives |
| [compatibility-matrix.md](compatibility-matrix.md) | Feature-by-feature support in JDL, GDL and go-duck, and how each maps to the IR |
| [ir.md](ir.md) | Canonical IR v1, normalisation rules and the diagnostic catalogue |

## Principles

1. **A real grammar.** Both dialects are parsed by Chevrotain grammars that share one token vocabulary. No regular
   expression translation and no brace counting.
2. **Nothing is silently dropped.** Every construct the parser accepts is either represented in the IR or reported:
   an error (`NK4001` not supported yet, `NK4002` unknown) or, for a few JHipster-Java-only options, a warning
   (`NK4101`).
3. **Same meaning, same IR.** Equivalent JDL and GDL schemas produce byte-identical canonical IR
   (`tests/fixtures/dialects/equivalent` and `tests/fixtures/golden/blog.ir.json`).
4. **Deterministic.** Entities and enums are ordered by name, relationships by their ends; field order follows the
   source. Diagnostics are sorted by file, position and code.
5. **Bounded.** 1 MiB per file, 256 files per compile, 32 levels of braces, 8 levels of nested document objects.

## Using the compiler

```ts
import { compile, formatDiagnostic, canonicalize } from '@teamcodeme/stackfoundry-compiler';

const result = compile([
  { file: 'domain/types.gdl', source: typesText },
  { file: 'domain/model.jdl', source: modelText }, // files may reference each other, across dialects
]);
for (const d of result.diagnostics) console.error(formatDiagnostic(d)); // file:line:col severity CODE: message
if (result.ok) console.log(JSON.stringify(canonicalize(result.ir), null, 2));
```

The dialect comes from the extension (`.jdl`, `.gdl`, case-insensitive) unless `dialect` is given. `compile` never
throws on user input; `ok` is `false` whenever an error was reported. The same checks are available from the
[CLI](../cli/README.md) (`stackfoundry validate`, `inspect`, `convert`).
