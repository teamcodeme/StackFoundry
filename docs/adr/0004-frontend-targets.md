# ADR 0004 — Selectable frontend targets
Status: accepted direction; Phase 0 path contract only.

Support Angular, React/Vite and Next.js as separate fullstack targets with identical NestJS backend and contracts. Require explicit frontend for fullstack and reject frontend in API-only mode. Preserve CRUDForge-inspired feature groups and ownership per framework. Keep Next.js Studio and docs independent of generated frontend selection. One target per project initially; framework switches require an explicit migration plan. See ../architecture/frontend-targets.md.

Amended by ADR 0005: Angular may delegate frontend generation to CRUDForge; other targets remain native.
