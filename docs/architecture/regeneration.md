# Smart regeneration (P3)

How StackFoundry changes a project that already exists: files, database and API, without losing your work or
weakening security. Decision record: [ADR 0017](../adr/0017-smart-regeneration.md).

## Workflow

```text
edit the JDL/GDL or the config
stackfoundry plan                         # what would change: files, migration, API, security
stackfoundry plan --save plan.json        # optional: keep the reviewed plan
stackfoundry apply --plan plan.json --approve <id|kind|destructive|breaking-api>
npm run build
bash disaster-recovery/migrations/safe-migrate.generated.sh   # verified backup, then the migration
```

`stackfoundry generate` does plan and apply in one step; `generate --dry-run` is `plan`.

## What a plan contains

| Part | Source | Blocks the plan when |
|---|---|---|
| File writes | `planWrites` (generator-core `output/`) | a conflict remains (resolved by moving your change, or `--force`) |
| Database migration | `diffSchemas` (templates `nest/database/`) | a destructive step is not approved; the planner cannot express the change (tenancy mode switch) |
| API contract | `diffContract` (generator-core `plan/`) | a breaking change is not approved |
| Security and DR | `diffSecurity` (generator-core `plan/`) | a setting gets weaker and the config does not set `security.acceptReducedSecurity: true` |
| Layout | manifest `layoutVersion` | the layout version moves and `--approve layout-move` is missing |
| History | `.stackfoundry/snapshots/migrations.json` | an applied migration file was edited or deleted |

## Files

| Ownership | On regeneration |
|---|---|
| generated | rewritten; an edit is a conflict; removed from the model and untouched → deleted |
| shared | 3-way merged with the baseline; zone bodies always kept; same lines changed on both sides → conflict; no longer generated and still exactly its baseline → deleted, otherwise kept and reported |
| custom | created once, never changed; an untouched scaffold of a removed entity is deleted, an edited one is kept and reported |
| immutable (migrations) | reproduced byte for byte; any edit or deletion blocks the plan, even with `--force` |
| state (`.stackfoundry/`) | rewritten by StackFoundry; commit `manifest.json`, `snapshots/`, `baselines/`, `changelog/` |

`--force` never touches custom files or migrations; every file it overwrites is saved in
`.stackfoundry/backups/<changelog number>/` first.

## Migration steps

| Safety | Examples | Needs approval |
|---|---|---|
| safe | create table/enum, nullable column or column with default, widening (`varchar(50)`→`varchar(100)`, `integer`→`bigint`), add enum value, renames, drop constraint/index | no |
| may-fail | `NOT NULL` column without default, make a column required, new unique/check/foreign key on an existing table | no (fails as a whole on bad data) |
| destructive | drop column, drop table (also `@Delete`), narrowing, removing enum values | yes |

Every step has a `down()`. Where `down()` cannot bring data back (a dropped column returns empty), the migration
header says so and the migration rollback runbook (`disaster-recovery/runbooks/migration-rollback.md` in the generated project) path is the
pre-migration backup instead. Renames are declared with `--rename Old=New` or `--rename Entity.field=newField`;
the plan suggests them when a drop and an add look like one.

## Verified backup and rollback (generated project)

- `disaster-recovery/migrations/safe-migrate.generated.sh`: encrypted backup (`backup.generated.sh`, archive
  checked readable before encryption), restore into `MIGRATION_VERIFY_DATABASE_URL` and row-count comparison,
  then the migrations. On failure: `MIGRATION_ON_FAILURE=revert` (default) runs `down()` of what this run applied;
  `restore` puts the backup back. A `.migration.json` report stays next to the backup.
- `disaster-recovery/migrations/rollback-migration.generated.sh revert <n> | restore <backup.age>`.
- `disaster-recovery/runbooks/migration-rollback.md`.
- `tests/generated/disaster-recovery/migration-rollback.test.ts`: all `down()`s on a scratch database, and
  safe-migrate's success and failure paths.

## Not in P3

- Moving data between tenancy placements (single ↔ shared ↔ schema/database per tenant): P4.
- Squashing migrations that were never deployed.
- Renames of relation DTO properties are reported as remove + add in the API contract diff.
