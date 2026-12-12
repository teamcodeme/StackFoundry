# Contributing to StackFoundry

Use feature/<topic>, fix/<topic> or docs/<topic> branches from development. PRs target development, not main. Release PRs from development to main require owner approval. Never publish from CI or PRs until a separate owner-approved release workflow exists.

Run npm ci and npm run check. Keep changes scoped, add tests for behavior, update documentation and record architectural decisions. Never commit credentials. Do not add legacy source or upstream templates to new packages without provenance review. Use strict TypeScript and explicit ESM exports. CLI orchestrates; parsers normalize; compiler validates; generators consume the IR. Do not implement silent compatibility fallbacks.

Branch protection must be configured in GitHub settings by the owner; this document is not enforcement.
