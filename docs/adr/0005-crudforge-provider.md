# ADR 0005 — CRUDForge as optional Angular provider
Status: accepted direction; pure provider contract only.

StackFoundry orchestrates backend/contracts and delegates Angular generation to a separately versioned CRUDForge CLI through an adapter. Choose native or crudforge explicitly in UI; omitted provider is native for compatibility. Reject CRUDForge for React/Next.js/API-only. Own only one frontend tree, preserve actual provider paths, require verified pinned version and compatible config, staged execution and safe regeneration. No CLI invocation or npm release in Phase 0. See ../architecture/crudforge-integration.md.
