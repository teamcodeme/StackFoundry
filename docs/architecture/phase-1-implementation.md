# Phase 1 — compiler implementation plan
Status: implemented on `v1.0/feature/phase-1-compiler` and `v1.0/feature/phase-1-config-cli` (Phase 0 merged to `development` via PR #3). Do not publish. Roadmap context: [P1 in docs/roadmap.md](../roadmap.md#p1--compiler); design decisions: [ADR 0011](../adr/0011-phase-1-compiler.md).
1. Pin dialect source versions and provenance; document grammar, syntax limits and exact/partial/unsupported capability table. No proprietary implementation copied.
2. Define versioned target-neutral IR with stable identity, source spans, precision-safe field types, relationships, enums, constraints, annotations, tenant/global/system ownership. Keep target decisions separate.
3. Implement lexer/parser per dialect; no regex-only translation. Structured diagnostics and recovery; reject malformed or unsupported constructs rather than dropping semantics.
4. Link symbols, normalize names, validate relationship/cardinality, unique/required/defaults, type bounds, tenant ownership and conflicts. Config schema version with strict unknown keys; selection adapters consume normalized typed config.
5. Capability registry per provider/version; unimplemented feature cannot claim supported. Explicit tenancy/auth selection, unsupported modes fail; no generator execution.
6. CLI validate/inspect with deterministic human and JSON diagnostic formats, proper exit codes; convert only supported equivalent constructs with loss-aware diagnostics.
7. Fixtures: valid/invalid, dialect equivalence, source positions, malformed input, normalization collision, stable order, fuzz/property tests with bounded input limits. Unit tests and CI; no generated runtime claims.
Acceptance: documented supported subset, deterministic equivalent canonical IR for equivalent supported schemas, source diagnostics, nonzero on invalid input, no unsupported semantics silently dropped, provider/tenant/auth selection checks, Phase 0 checks still green. Phase 2 is secure NestJS reference backend with JWT/OIDC and tenant isolation before tenant-enabled release.

## Progress
| Step | State | Where |
|---|---|---|
| 1 Dialect specs, provenance, capability table | Done | [docs/language](../language/README.md) |
| 2 Versioned IR with spans, precision-safe numbers, tenancy, ownership | Done (IR v1) | `packages/core/compiler/src/ir/schema.ts`, [ir.md](../language/ir.md) |
| 3 Lexer/parser per dialect, structured diagnostics | Done (no syntax-error recovery yet, ADR 0011) | `packages/core/compiler/src/parser/` (`tokens.ts`, `parser-base.ts`, `jdl-parser.ts`, `gdl-parser.ts`) |
| 4 Linking, normalisation, semantic validation; versioned config schema | Done | `packages/core/compiler/src/ir/lower.ts`, `src/config/project-config.ts` |
| 5 Capability registry per provider/version | Done (nothing claims `supported` until a generator exists) | `packages/core/compiler/src/validator/capabilities.ts` |
| 6 CLI validate/inspect/convert | Done | `packages/core/cli`, [CLI reference](../cli/README.md) |
| 7 Fixtures, equivalence, positions, fuzz | Done for the compiler | `tests/fixtures/dialects`, `tests/fixtures/golden`, `tests/compiler/*.test.mjs` |
