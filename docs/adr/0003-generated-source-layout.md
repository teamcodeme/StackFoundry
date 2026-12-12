# ADR 0003 — CRUDForge-inspired generated source layout
Status: accepted direction.

Default to feature-based-v1 for both API-only and fullstack projects. Keep each domain's entities together; group UI components by presentation, forms and interaction. Use responsibility folders inside each entity, with generated/custom ownership tracked per file. Preserve config and JDL/GDL at the generated project root. Next.js route wrappers remain under App Router. Keep shared cross-cutting modules separate. The generator monorepo remains independent. See ../architecture/generated-source-layout.md for details and implementation boundaries.

Amended by ADR 0004: Angular and React are equally supported planned frontend targets. Next.js is not required.

Amended by ADR 0014: the project-level layout (`stackfoundry-project-v1`, `planProjectLayout`) now sits around this entity layout, with security and disaster recovery folders in every project.
