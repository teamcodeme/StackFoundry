# Phase 1 — compiler implementation plan
Status: proposed; Phase 0 owner approval and merge required before branch creation. Do not publish.
1. Pin dialect source versions and provenance; document grammar, syntax limits and exact/partial/unsupported capability table. No proprietary implementation copied.
2. Define versioned target-neutral IR with stable identity, source spans, precision-safe field types, relationships, enums, constraints, annotations, tenant/global/system ownership. Keep target decisions separate.
3. Implement lexer/parser per dialect; no regex-only translation. Structured diagnostics and recovery; reject malformed or unsupported constructs rather than dropping semantics.
4. Link symbols, normalize names, validate relationship/cardinality, unique/required/defaults, type bounds, tenant ownership and conflicts. Config schema version with strict unknown keys; selection adapters consume normalized typed config.
5. Capability registry per provider/version; unimplemented feature cannot claim supported. Explicit tenancy/auth selection, unsupported modes fail; no generator execution.
6. CLI validate/inspect with deterministic human and JSON diagnostic formats, proper exit codes; convert only supported equivalent constructs with loss-aware diagnostics.
7. Fixtures: valid/invalid, dialect equivalence, source positions, malformed input, normalization collision, stable order, fuzz/property tests with bounded input limits. Unit tests and CI; no generated runtime claims.
Acceptance: documented supported subset, deterministic equivalent canonical IR for equivalent supported schemas, source diagnostics, nonzero on invalid input, no unsupported semantics silently dropped, provider/tenant/auth selection checks, Phase 0 checks still green. Phase 2 is secure NestJS reference backend with JWT/OIDC and tenant isolation before tenant-enabled release.
