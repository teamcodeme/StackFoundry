# ADR 0014 — CRUDForge-style repository and generated application layout

Status: accepted by the product owner, 2026-12-12. Amends ADRs 0003 and 0011.

## Context
The product owner asked for StackFoundry's folders, and the folders of every project or service it generates, to
follow CRUDForge CLI (https://github.com/teamcodeme/crudforge-cli) and to be well organised. CRUDForge groups its
source by responsibility (`commands/`, `config/`, `parser/`, `validator/`, `generator/`, `templates/<stack>/`), keeps
inputs in `config/` and `gdl/`, generates into the same project folder, splits `tests/generated/` from
`tests/custom/`, marks merge zones in shared files and keeps generator state in `.crudforge/`.

## Decision
1. **This repository:** packages are grouped by role in `packages/<group>/<name>` with groups `core`, `generators`,
   `integrations`, `runtime` and `adapters` (workspaces `packages/*/*`, enforced by the foundation guard). Source
   inside each package is split by responsibility (compiler: `parser/`, `ir/`, `validator/`, `config/`,
   `converter/`; CLI: one file per command in `commands/`; generator-core: `selection/`, `layout/`). Tests are grouped
   by package and fixtures move to `tests/fixtures/`. npm package names do not change. The empty
   `parser-jdl`/`parser-gdl` placeholders are removed (parsers live in the compiler, ADR 0011).
   See [repository layout](../architecture/repository-layout.md).
2. **Generated applications:** a project-level layout `stackfoundry-project-v1`, planned by `planProjectLayout`,
   alongside the entity-level `feature-based-v1`. It fixes the project root (config, schemas, `apps/api`,
   `apps/web`, `services/<service>` for P5, contracts, infrastructure), framework-native backend and frontend
   roots per stack, and five ownership classes (`generated`, `custom`, `shared` with `stackfoundry-custom-*` and
   `stackfoundry-routes-*` merge zones, `external-provider`, `state`).
3. **Security and DR are part of the layout:** `security/` (baseline, IR policies, threat model, runbooks) and
   `disaster-recovery/` (DR plan, backup, restore, drills, runbooks), generated security and DR tests, and security
   and restore-drill workflows are planned for every selection, including external providers (ADR 0013).
   See [generated application layout](../architecture/generated-source-layout.md).

## Consequences
- Paths in docs and scripts change; package imports do not.
- The layout planners stay pure and tested; renderers (P2 onward) must write exactly what they plan.
- Native Go, Java, Python and Laravel paths are documented but not planned until their renderers are designed.
- A future layout change needs a new layout version and a reviewed move plan for existing projects.
