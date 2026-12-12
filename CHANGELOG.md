# Changelog

## Unreleased
- Add the P0–P6 roadmap with scope and exit criteria (docs/roadmap.md).
- Phase 1 compiler: Chevrotain JDL and GDL grammars, dialect-neutral syntax tree, canonical IR v1 defined in Zod (JSON Schema export, validateIR, canonicalize), semantic validation with stable NK diagnostics, multi-file schemas and input limits (ADR 0011).
- Document the supported JDL and GDL subsets, IR v1, diagnostic catalogue and JDL/GDL/go-duck compatibility matrix.
- Add dialect fixtures, a golden IR, JDL/GDL equivalence, position and seeded fuzz tests.
- Establish Stackestra branding, private npm workspaces, strict TypeScript, compiler primitives and minimal CLI.
- Preserve original NHipster tree in legacy/nhipster.
- Add CI and package smoke testing; no publishing.
- Adopt CRUDForge-inspired feature-based-v1 generated source layout and tested pure entity path planner.
- Add explicit Angular, React and Next.js frontend selection and framework-specific entity layout tests.
- Add Angular-only CRUDForge delegation selection and ownership contract, with compatibility gates and tests.
- Define first-class tenancy architecture, documented GO-DUCK parity backlog and advanced capability roadmap (ADR 0006; documentation only).
- Add polyglot backend selection and provider ownership contracts with tests and ADR 0007.
- Add native JWT, Keycloak, OIDC and local session authentication selection contracts and tests.
- Harden selection inputs and registries, package/legacy guard, CI pins, dependency audit and clean build; record audit and Phase 1 gates.
- Adopt Stackestra branding (Stack + Orchestra), CLI and proposed npm identities; preserve archived legacy source and existing PR branch.

- Introduce version-first working branches and CI coverage; retain permanent integration branches and release approval gates.
