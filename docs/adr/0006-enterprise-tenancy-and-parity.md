# ADR 0006 — First-class tenancy and enterprise parity
Status: accepted architectural direction; no runtime implementation.

Model tenant ownership and isolation in the compiler before backend generation. Start with explicit single-tenant or shared PostgreSQL/RLS profiles; add schema/database placement, federation and hybrid placement incrementally. Identity/membership required; deny by default, no implicit federation. Treat documented GO-DUCK V3 functionality as a parity backlog and differentiate with dual dialects, multi-frontend, lifecycle, workflow, policy and quality tooling. See ../architecture/multi-tenancy.md and ../architecture/go-duck-parity-roadmap.md. These requirements supersede earlier roadmap order. No publication or merge authorized by this ADR.
