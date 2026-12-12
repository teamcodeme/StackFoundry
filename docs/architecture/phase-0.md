# StackFoundry Phase 0

Approved product decisions: StackFoundry, proposed @teamcodeme/stackfoundry scope, Apache-2.0 preferred subject to audit, API-only and full-stack output modes. NestJS backend and selectable Angular, React/Vite or Next.js web target. npm publication requires explicit owner approval.

This PR restructures the root, retains the prior app byte-for-byte as legacy/nhipster (original commit 990eb23c46f2eb84ef3f7d6b8d260663b544f740, original tree 640f551cb9dc4f1b3735befa7fbb2b0804cc11f1), and creates the first CLI/compiler workspace packages. The legacy package lock and app are deliberately excluded from new installs. Legacy build/test has not been established in Phase 0; run it separately from legacy/nhipster after reviewing its dependencies and environment.

The previous architecture proposal is historical; StackFoundry supersedes its working name. Phase 0 IR is provisional. Other package directories are placeholders, not runnable packages. Use TypeScript 5.8.3 as pinned bootstrap toolchain, with Node 22/24 CI; revisit dependencies before alpha.

Acceptance: legacy tree equality, npm ci, strict typecheck, build, unit tests, isolated tarball install and CLI smoke, no publishing, owner review. Phase 1 adds actual grammar parsers, canonical IR, linking, validation and equivalence fixtures. Phase 2 adds NestJS/PostgreSQL REST generation. Do not claim feature parity until tested.

GitHub settings still require owner action: protect main/development, require PRs and CI checks, prevent force pushes, configure owner-controlled release approval. Keep the repository URL during the transition; rename separately when links and npm scope are verified.

## Layout amendment
CRUDForge-inspired feature-based-v1 is the default generated source structure. The pure entity path planner is now implemented and tested in packages/generator-core; template rendering and file writing remain future phases. See generated-source-layout.md and ADR 0003.

## Frontend amendment
ADR 0004 adds selectable Angular, React and Next.js targets and strict generation selection. Phase 0 implements and tests entity path contracts only. Actual frontend generation remains a later milestone.

## CRUDForge amendment
ADR 0005 adds Angular-only provider selection and a pure delegation contract. No external CLI execution or installation yet; verified package/version and end-to-end integration are prerequisites.

## Enterprise amendment
ADR 0006 defines first-class tenant ownership and isolation before backend generation, GO-DUCK documented parity and advanced feature priorities. The revised roadmap is in go-duck-parity-roadmap.md. This amendment is documentation only; no multi-tenant runtime is implemented in Phase 0.

## Polyglot backend amendment
ADR 0007 adds target-neutral backend selection, ownership boundaries and tested path planning. Native NestJS remains the first implementation; GO-DUCK/JHipster adapters and native FastAPI/Laravel/Go/Java are planned. Runtime compatibility and migration are not implemented.

## Authentication amendment
ADR 0008 adds native JWT alongside Keycloak, OIDC and local sessions, with typed selection and fail-closed release requirements. No runtime token handling implemented.

## Final audit amendment
See [audit](phase-0-audit.md) and [Phase 1 plan](phase-1-implementation.md). The selection contract rejects unknown keys; tenant/feature config is Phase 1 work. No generated runtime, licensing clearance or branch protection implied.
