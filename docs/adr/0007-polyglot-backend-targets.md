# ADR 0007 — Polyglot backend targets
Status: accepted direction, its target list superseded by [ADR 0060](0060-v1-backend-languages.md); Phase 0 selection and ownership planning only.

Keep TypeScript orchestration and canonical IR independent of generated language. Support explicit language/framework/provider tuples for Node/NestJS, Go/GO-DUCK or native Gin, Java/Spring Boot with JHipster or native, Python/FastAPI, PHP/Laravel. Preserve independent frontend selection and common contracts. Require pinned provider compatibility and fail unsupported features including tenancy. External providers retain their own source trees; changing an existing backend requires explicit migration and approval. One backend per project initially. See ../architecture/backend-targets.md.
