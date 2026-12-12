# StackFoundry repository layout

Status: accepted (ADR 0014, 2026-12-12). Applies to this generator repository. The layout of the applications
StackFoundry generates is in [generated-source-layout.md](generated-source-layout.md).

## Reference: CRUDForge CLI

Diya asked for StackFoundry's folders to follow [CRUDForge CLI](https://github.com/teamcodeme/crudforge-cli)
(`@team-codeme/crud-forge` 1.0.4, commit `beb9b39`). CRUDForge is a single package that organises its source by
**responsibility**, not by file type:

```text
crudforge-cli/
├── cli.js                     # bin entry
├── config/default-config.yml
├── src/
│   ├── commands/              # one file per CLI command (generate, validate, doctor, upgrade, …)
│   ├── config/                # config loading, defaults, env refs
│   ├── parser/                # jdl-parser.js, gdl-parser.js
│   ├── validator/             # diagnostics, blueprint validation, type suggestions
│   ├── generator/             # entity-layout, project-output, packs
│   ├── templates/<stack>/…    # templates per target, then per unit (entity/, shared/, auth/)
│   ├── history/ logging/ provision/ presets/ utils/
├── test/ (fixtures/, output*/)   e2e/   scripts/   docs/{quality,performance}/
```

StackFoundry is a multi-package TypeScript monorepo, so it applies the same idea at two levels: packages are
grouped by role, and the source inside each package is grouped by responsibility.

## Layout

```text
StackFoundry/
├── apps/                          # Studio and documentation site (reserved)
├── packages/
│   ├── core/                      # the toolchain every project uses
│   │   ├── cli/                   # @teamcodeme/stackfoundry
│   │   │   └── src/{commands,utils}/          (validate.ts, inspect.ts, convert.ts, generate.ts; load/result/write-files)
│   │   ├── compiler/              # @teamcodeme/stackfoundry-compiler
│   │   │   └── src/{parser,ir,validator,config,converter}/
│   │   ├── generator-core/        # @teamcodeme/stackfoundry-generator-core
│   │   │   └── src/{selection,layout,output}/ (selection contracts; layout planners; merge zones, write plan)
│   │   ├── plugin-sdk/            # reserved: provider/plugin interface
│   │   └── templates/             # @teamcodeme/stackfoundry-templates: src/<stack>/<unit>/ (nest/ since P2)
│   ├── generators/                # native renderers, one per target (reserved until each phase)
│   │   ├── nest/                                     NestJS (P2): src/{model,render,dependencies}/
│   │   ├── go/ java/ python/ laravel/                backends (reserved)
│   │   ├── angular/ react/ next/                     frontends
│   │   └── contracts/ gateway/ infra/ workflow/      cross-cutting outputs
│   ├── integrations/              # external, version-pinned providers: crudforge/ go-duck/ jhipster/
│   ├── runtime/                   # optional runtime modules: core/ audit/ events/ security/ tenancy/
│   └── adapters/                  # persistence adapters: typeorm/
├── tests/
│   ├── compiler/ cli/ core/ generator/ foundation/   # node:test suites, grouped by package
│   ├── helpers/                               # shared test helpers
│   ├── fixtures/{dialects,generator,golden}/  # JDL/GDL fixtures, generator projects, golden IR and file hashes
│   └── compatibility/ e2e/ integration/ security/   # reserved suites
├── docs/{adr,architecture,cli,deployment,language,legal}/   roadmap.md
├── examples/{jdl,gdl,generated}/
├── scripts/                       # build, integrity and smoke checks
├── legacy/nhipster/               # exact original application tree (guarded)
└── .github/                       # CI, issue and PR templates
```

### Compiler source by responsibility

| Folder | Contents | CRUDForge equivalent |
|---|---|---|
| `parser/` | Chevrotain tokens, shared parser base, `jdl-parser.ts`, `gdl-parser.ts`, syntax tree, dialect detection, `parse.ts` | `src/parser/` |
| `ir/` | IR v1 Zod schema (`schema.ts`), lowering and semantic checks (`lower.ts`), scalar type tables | — (CRUDForge has no IR) |
| `validator/` | Diagnostics catalogue, capability registry | `src/validator/` |
| `config/` | `stackfoundry.config.yaml` schema and loader (`project-config.ts`) | `src/config/` |
| `converter/` | JDL ⇄ GDL emitter used by `convert` | — |
| `compile.ts`, `index.ts` | Pipeline entry and public exports | `src/index.js` |

### Rules

- **Groups are fixed.** Every package lives in `packages/<group>/<name>`, with `<group>` one of `core`, `generators`,
  `integrations`, `runtime`, `adapters`. `scripts/workspace-packages.mjs` enforces it and the foundation guard fails
  on anything else. Workspaces are `packages/*/*`.
- **Package names do not change with folders.** npm names stay `@teamcodeme/stackfoundry*`; adapter ids such as
  `generator-nest` and `integration-go-duck` are identifiers, not paths.
- **One responsibility per folder** inside a package's `src/`; public API only through `src/index.ts`. Tests import
  built `dist/index.js`, never internal files.
- **One CLI command per file** in `packages/core/cli/src/commands/`.
- **Templates** follow CRUDForge: `packages/core/templates/src/<stack>/<unit>/…`. NestJS (P2) has `nest/api/`,
  `nest/entity/`, `nest/security/`, `nest/audit/`, `nest/disaster-recovery/`, `nest/contracts/`, `nest/project/`,
  `nest/ci/`, `nest/tests/` and `nest/shared/`; later stacks add e.g. `angular/entity/components/presentation/list/`.
- **One writer.** Generators return files; only `packages/core/cli/src/utils/write-files.ts` writes to disk.
- **Fixtures live with the tests** (`tests/fixtures/`), as in CRUDForge's `test/fixtures/`.
- The reserved `parser-jdl`/`parser-gdl` placeholders were removed: the parsers live in the compiler (ADR 0011).
