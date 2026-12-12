# @teamcodeme/stackfoundry-compiler

Compiles JDL and GDL schemas into StackFoundry's canonical IR v1 (Phase 1).

- `compile(source | sources[])` → `{ ok, ir?, diagnostics }`; never throws on user input.
- `validateIR(value)`, `irJsonSchema()`, `canonicalize(ir)`, `formatDiagnostic(d)`, `detectDialect(file, explicit?)`.

Layout: `tokens.ts` (shared vocabulary), `parser-base.ts` (shared rules), `jdl/parser.ts`, `gdl/parser.ts`
(Chevrotain grammars → `ast.ts`), `lower.ts` (resolution and validation → IR), `ir.ts` (Zod schema),
`diagnostics.ts` (codes). Specs: [docs/language](../../docs/language/README.md). Design: [ADR 0011](../../docs/adr/0011-phase-1-compiler.md).
