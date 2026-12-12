# StackFoundry versioned branch strategy

The version prefix groups work by its intended release family, not its current npm version. Phase 0 is a private foundation. The first planned public stable release is v1.0.0 only after all release gates; no tag or package release is created by adopting this policy.

## Naming

| Branch | Role |
|---|---|
| main | Protected, approved release source |
| development | Default integration branch |
| v1.0/feature/phase-1-compiler | Initial compiler work |
| v1.0/feature/nestjs-generator | Initial backend work (later phase) |
| v1.0/docs/versioned-branch-governance | Current governance work |
| v1.0/fix/selection-validation | Compatible bug fix |
| v1.1/feature/additional-adapter | Backwards-compatible new capability after 1.0 |
| v1.1/fix/adapter-validation | Compatible bug fix in 1.1 family |
| v2.0/feature/breaking-ir-contract | Breaking public contract change |
| legacy/nhipster-baseline | Historical pre-Stackestra archive; do not delete |

Use v<major>.<minor>/<kind>/<topic> with kind feature, fix, docs, refactor, test, chore, or release when needed. Use lowercase kebab-case topic. Do not create an exact v1.0 branch alongside v1.0/... branches; Git refs cannot occupy both a prefix and its descendant. Create only branches for actual work, not empty future version placeholders.

## Version semantics

- MAJOR.MINOR.PATCH is the eventual package/release version, distinct from branch prefixes.
- Major: incompatible public API, CLI, IR, or configuration changes once a public contract is established (1.x -> 2.0.0).
- Minor: backwards-compatible functionality (1.0.x -> 1.1.0).
- Patch: backwards-compatible fixes (1.0.0 -> 1.0.1), under the same v1.0 family. A specific fix may be named v1.0/fix/1.0.1-description if useful.
- Before the first stable release, target v1.0 for all baseline milestones unless explicitly rescheduled. npm workspace versions remain private 0.0.0; alpha/beta/stable tags and publications need separate owner approval.

## Workflow

1. Branch from current development for work in the active version family. If a future maintenance branch is necessary for an older release, approve its base and backport workflow separately.
2. Push the versioned branch; CI checks Node 22 and 24. Older unversioned branches remain covered during transition.
3. Open work PR into development and verify checks. Do not mix incompatible release families on development without an explicit release plan.
4. Open development -> main PR for owner approval. Do not merge main automatically or publish. Create exact version tags only from approved release commits after release gates.
5. Remove merged work branches only after verifying reachability and no open PR depends on them. Git history and the legacy baseline remain intact.

## Existing branches

architecture/generator-rebuild, feature/nexkernel-phase-0, and feature/stackestra-phase-0-integration are pre-policy refs, not new development tracks. Keep them until the owner removes them after confirming their commits are included in development and no open PR depends on them. No ref deletion or history rewrite is required by this policy. Main and development remain unversioned permanent branches; the original NHipster archive is an explicit historical exception.

## Enforcement

CI push triggers include version-first branch paths and keep existing legacy patterns during migration; pull request checks still target development/main. Branch naming is a contributor policy, not enforced by GitHub rulesets yet. Main protection remains unchanged; development branch protection and release security/licensing gates remain outstanding.
