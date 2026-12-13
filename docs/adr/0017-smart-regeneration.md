# ADR 0017 — Smart regeneration: plan/apply, 3-way merge and reviewed migrations (Phase 3)

Status: proposed, 2026-12-13 (Phase 3). Builds on ADRs 0003, 0013, 0014, 0015 and 0016. Closes issues 25–28.

## Context
Phase 2 regenerates safely but bluntly: generated files are rewritten, custom files are never touched, shared files
keep their merge zones, and any edit outside a zone is a conflict. The schema has one initial migration that is
re-rendered from the current model, so a deployed database cannot follow a model change. GO-DUCK skips whole files
it finds edited; JHipster asks per file. Neither plans database changes, neither tells you that a regeneration
lowers your security, and neither can roll a migration back with a tested path. The roadmap's P3 exit criteria ask
for exactly that.

## Decision
1. **One pipeline, plan first.** `generate`, `plan` and `apply` run the same pipeline
   (`packages/core/cli/src/regeneration/`): compile → generate → `planWrites` → security diff → contract diff →
   approvals. A first generation is a plan against an empty project. `plan --save plan.json` writes the plan with a
   fingerprint of its inputs and decisions; `apply --plan plan.json` recomputes it and refuses a stale plan.
2. **Snapshots** in `.stackfoundry/snapshots/` (state files, committed): `ir.json`, `schema.json` (the relational
   schema as data), `contract.json` (API surface), `security.json` (security and DR posture) and `migrations.json`
   (migration history with sha256). Plans compare against them, never against a rebuilt guess. Projects generated
   by Phase 2 (manifest v1) upgrade in place: their schema is rebuilt once from the `ir.json` snapshot.
3. **3-way merge for shared files.** Each shared file's last generated text is kept content-addressed in
   `.stackfoundry/baselines/<sha256>.baseline` (manifest v2 `baseline`). Regeneration merges base → yours →
   regenerated line by line (Myers diff, diff3). Zone bodies are always yours. Edits on one side are taken; both
   sides changing the same lines is a conflict with its hunks (`--diff`), and nothing is written. `--force`
   resolves in the generator's favour and saves your version in `.stackfoundry/backups/<n>/` first.
4. **Ownership enforced on removal.** A file the model no longer produces is deleted only when it is untouched
   (generated with an unchanged hash, or a custom scaffold StackFoundry created and you never edited). Edited files
   are left in place and reported. `@Delete` (`features.markedForDeletion`) removes an entity through this path:
   a reviewed removal plan, never a purge.
5. **Migrations from schema diffs.** `schemaOf(model)` describes tables, columns, constraints, indexes, enums,
   routines and RLS policies with stable keys (model names) and SQL names. `diffSchemas(before, after, renames)`
   returns ordered steps with `up`, `down` and a safety class: `safe`, `may-fail` (cannot lose data, can fail on
   existing rows; the migration then rolls back as a whole), `destructive` (drop column/table, narrowing, removed
   enum values). The initial migration is the diff from an empty schema, so there is one code path; on PostgreSQL
   it produces the same schema as the Phase 2 SQL. Migration files are **immutable**: later generations reproduce
   them byte for byte, edits or deletions block the plan, and `--force` does not override that.
6. **Renames are declared.** `--rename Old=New` and `--rename Entity.old=new` map old keys to new ones, so a rename
   is `ALTER … RENAME` (constraints, indexes and policies too) and keeps the data. Without it a drop plus a
   same-typed add is reported as a hint. Guessing is never applied silently.
7. **Approvals.** Destructive steps, breaking API changes (removed resource/operation/field/filter/enum value, new
   required request field, type changes) and layout-version moves are listed in the plan and block it until
   `--approve <id>`, `--approve <kind>` or `--approve destructive|breaking-api` is given. Approvals are recorded in
   `.stackfoundry/changelog/<n>.json` with the plan fingerprint.
8. **Security never weakens silently.** The plan diffs the security posture (level, auth, tenancy, encryption,
   audit log, rate limits, page size, CORS origins, secrets provider, DR tier, RPO/RTO, retention, PITR, offsite,
   immutability, drill cadence, standby). A weaker setting blocks the plan unless the config says
   `security.acceptReducedSecurity: true`; the acceptance is recorded in the changelog.
9. **Verified backup and tested rollback.** Every generated project gets
   `disaster-recovery/migrations/safe-migrate.generated.sh`: encrypted backup, verification by restoring it into a
   scratch database and comparing row counts, then the migrations (each in its own transaction), and on failure
   the migrations of that run are reverted (or the backup restored on request). `rollback-migration.generated.sh`
   and the `migration-rollback` runbook cover the manual path. The generated
   `migration-rollback.test.ts` runs every migration's `down()` and proves that safe-migrate leaves a database
   unchanged when a migration fails. `migrate.generated.ts` gains `--status` and `--revert <n>` and never applies
   migrations as a side effect of connecting.

## Consequences
- A model change on a live system is a reviewed, repeatable plan: files, SQL with its inverse, API breaks and
  security changes in one place, applied behind a verified backup.
- Teams commit `.stackfoundry/` (snapshots, baselines, changelog); `backups/` and `logs/` stay local (git-ignored).
- Changing tenancy mode (single ↔ shared) is refused by the planner: moving rows between placements needs a data
  migration StackFoundry does not generate yet (P4 placement modes).
- Iterating on a model before the first deployment produces one migration per applied change; squashing them is a
  follow-up.
- Tests: property tests for the merge (500 + 200 seeded cases), LCS correctness against a reference, schema-diff
  unit tests, PostgreSQL data-preservation tests (`tests/integration/migrations.pg.test.mjs`), CLI flows, and the
  `generated-app` CI job regenerating both fixtures with a schema change (`tests/fixtures/regeneration/`), migrating
  behind a verified backup and rerunning every generated suite.
