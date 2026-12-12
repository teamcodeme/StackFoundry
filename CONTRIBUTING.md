# Contributing to StackFoundry

Use version-first work branches from development: `v<major>.<minor>/feature/<topic>`, `v<major>.<minor>/fix/<topic>`, `v<major>.<minor>/docs/<topic>`, or `v<major>.<minor>/refactor/<topic>`. The initial target is v1.0 (not yet a published release). See [versioned branch strategy](docs/architecture/versioned-branch-strategy.md). PRs target development, not main. Release PRs from development to main require owner approval. Never publish from CI or PRs until a separate owner-approved release workflow exists.

Run npm ci and npm run check. Keep changes scoped, add tests for behavior, update documentation and record architectural decisions. Never commit credentials. Do not add legacy source or upstream templates to new packages without provenance review. Use strict TypeScript and explicit ESM exports. CLI orchestrates; parsers normalize; compiler validates; generators consume the IR. Do not implement silent compatibility fallbacks.

Branch protection must be configured in GitHub settings by the owner; this document is not enforcement.
