# ADR 0001 — Independent generator architecture
Status: accepted direction, implementation incremental.

Use one canonical versioned IR with separate JDL/GDL adapters. NestJS is the API target, Angular, React/Vite and Next.js selectable optional web targets. TypeORM/PostgreSQL are initial persistence targets. Use npm workspaces and strict ESM TypeScript for generator packages. Preserve custom code and use plan/diff/explicit migration approval. Phase 0 intentionally implements only a minimal compiler contract and CLI help/version. No parser/generator placeholders claim functionality.

Amended by ADR 0006: tenancy and policy classification are first-class IR requirements; tenant-enabled generation requires fail-closed runtime isolation. See multi-tenancy architecture.

Amended by ADR 0007: NestJS is the initial reference backend, not the only target. Backend language/framework/provider is independently selected and capability-validated.
