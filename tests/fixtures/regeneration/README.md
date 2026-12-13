# Regeneration fixtures (P3)

Second versions of the generator fixtures. The `generated-app` CI job generates a fixture, migrates and tests it,
then copies `store.jdl` over `jdl/store.jdl`, regenerates with the arguments in `flags`, applies the new migration
with `safe-migrate.generated.sh` (verified backup first) and runs the generated suites again, including the
migration rollback test.

- `demo-store`: add a column, widen a column, add an enum value, drop a column (approved).
- `tenant-store`: rename an entity, a field and a relation (`--rename`), add a tenant-owned entity with row-level
  security, remove an enum value (approved).

`tests/cli/regeneration.test.mjs` checks that both plans are what CI expects.
