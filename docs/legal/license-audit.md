# License and provenance gate
Status: OPEN — not legal clearance.

Preferred future license: Apache-2.0. Original root and client metadata say UNLICENSED; server package metadata says MIT. Existing generated code cites JHipster 8.10.0 and generator-jhipster-nodejs 3.2.0. Package metadata alone does not establish redistribution rights for every file or asset. The original tree is retained, not relicensed.

Before any public npm release: identify upstream source/template versions and licenses, audit copied/generated files and assets, confirm redistribution and attribution obligations, record SPDX identifiers and third-party notices, verify new dependency licenses and scope ownership, and obtain owner approval. Review GO-DUCK language documentation/fixtures and rights before any reuse; do not copy proprietary implementation. No Apache LICENSE file is applied until audit approval. New package metadata stays UNLICENSED/private. Existing repository public visibility is unchanged.

## Phase 0 independent evidence (2026-11-28)
- Original .yo-rc.json pins JHipster 8.10.0 and NodeJS blueprint 3.2.0; exact tagged upstream package.json metadata confirms Apache-2.0 for [JHipster](https://github.com/jhipster/generator-jhipster/blob/v8.10.0/package.json) and [NodeJS blueprint](https://github.com/jhipster/generator-jhipster-nodejs/blob/v3.2.0/package.json). This is metadata evidence only; full license/NOTICE, generated asset mapping and original contributions require review.
- New workspace dependency lock has TypeScript 5.8.3 (Apache-2.0 metadata), no runtime dependencies. GitHub Actions are development infrastructure; pinned commit references do not grant template reuse rights.
- CRUDForge-AI and CRUDForge-AI-v1.2 package metadata is private with no license field; actual CLI source/version/license not verified. GO-DUCK public docs are accessible, but CLI package/license retrieval failed; documentation availability is not permission to redistribute. No third-party template source copied into the new workspace in this audit.
- Original application root/client remain UNLICENSED; server says MIT. No whole-tree license or NOTICE conclusion. Owner/legal review and npm scope verification remain release blockers; repository is public, no change of visibility or rights asserted.

## Phase 1 runtime dependencies
`packages/core/compiler` depends on chevrotain 13.3.0 (and its @chevrotain/* packages), Apache-2.0, and zod 4.6.7, MIT; versions pinned exactly in package.json and package-lock.json. Both licences are compatible with the proposed Apache-2.0 release; record their notices in any future distribution. `yaml` 2.9.1 (ISC) was added for the project config. The CLI bundles these packages into `packages/core/cli/dist/index.js` with esbuild 0.28.2 (MIT, development only), keeping their licence comments; `@types/node` (MIT) is development only.
