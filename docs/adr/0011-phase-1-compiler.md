# ADR 0011 — Phase 1 compiler design

Status: accepted for Phase 1 (proposed by the Phase 1 compiler PR; owner review on merge).

## Context
Phase 1 must turn JDL and GDL into one validated, target-neutral IR. go-duck's parser (regex plus brace counting,
~700 lines, few tests) silently ignores input it does not recognise, and is the main cause of hard-to-trace
generation bugs. Phase 0 reserved `parser-jdl` and `parser-gdl` package folders and an empty IR contract.

## Decision
1. **Chevrotain** (13.x, pinned) for lexing and parsing, using `EmbeddedActionsParser` so rules return a typed,
   dialect-neutral syntax tree directly. One token vocabulary, one shared base grammar (annotations, literals, enums,
   relationships, option targets), one grammar class per dialect.
2. **Zod** (4.x, pinned) defines IR v1. Types are inferred from the schema; the compiler validates its own output;
   `validateIR` checks untrusted IR; `irJsonSchema()` exports JSON Schema for non-TypeScript consumers.
3. **Strict by default.** Unknown or unsupported constructs are diagnostics with stable `NK` codes. The only
   accepted-but-ignored inputs are a short, documented list of JHipster Java/UI options, and each emits warning
   `NK4101`.
4. **One settings table** serves JDL annotations, JDL option statements and GDL annotations/directives, so every
   go-duck entity feature can be written in JDL and every JDL option in GDL (marked "ext" in the compatibility matrix).
5. **Parsers live in `packages/compiler`** for now (`src/jdl`, `src/gdl`). Splitting them into `parser-jdl` /
   `parser-gdl` packages would create a build-order dependency on the compiler's shared types with no consumer yet;
   revisit when the plugin SDK needs third-party dialects.
6. **No error recovery yet.** Parsing stops at the first syntax error in a file (lexing errors are all reported).
   Semantic validation reports all problems. Recovery can be added without changing the IR.
7. **go-duck compatibility where it is deterministic.** Name-first GDL fields are accepted with a documented,
   deterministic rule; go-duck behaviour that silently drops input is rejected instead.
8. **Phase numbering.** [docs/roadmap.md](../roadmap.md) (P0–P6) replaces the earlier 0–8 stage list as the
   single numbering; the parity backlog keeps its stage column with a mapping note.

## Consequences
- Two runtime dependencies enter the compiler package (`chevrotain`, `zod`), both MIT/Apache-compatible, pinned and
  covered by `npm audit` in CI. The CLI package does not depend on the compiler yet, so the offline package smoke
  test is unchanged; wiring `validate`/`inspect` must keep that test passing (bundle or publish order).
- Some go-duck sample schemas fail to compile (e.g. `open X(read, list)`, the `->` relationship form). That is
  intended: the diagnostics name the construct go-duck ignores.

## Addendum: config, capabilities and CLI
9. **Config lives in the compiler package** (`src/config.ts`), parsed with `yaml` (2.x, ISC; YAML 1.2 also covers
   JSON) and validated with Zod. Unknown keys, duplicate keys and YAML aliases are errors. Selection enums are taken
   from `generator-core`, so the config and the Phase 0 selection contracts cannot drift.
10. **Capability registry** (`src/capabilities.ts`) is data: provider → versions → rules keyed by capability id with
    wildcards. Native rules are `planned` with their roadmap phase; external providers record documented limits as
    `unsupported`. `supported` is reserved for capabilities with a tested generator, so `generationReady` is false
    throughout Phase 1.
11. **CLI bundling.** The CLI is bundled with esbuild (dev dependency) into one ESM file, so the published package keeps
    zero runtime dependencies and the offline tarball smoke test can run `validate`. Licence comments of bundled
    code are kept. The build order is explicit: generator-core, compiler, cli.

Amended by ADR 0014: the compiler now lives in `packages/core/compiler`, with the parsers in `src/parser/jdl-parser.ts` and `src/parser/gdl-parser.ts`; the reserved `parser-jdl`/`parser-gdl` folders were removed.
