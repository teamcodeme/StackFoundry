# Regeneration fixtures (P3)

Second versions of the generator fixtures. The `generated-app` CI job generates a fixture, migrates and tests it,
then copies `store.jdl` over `jdl/store.jdl`, regenerates with the arguments in `flags`, applies the new migration
with `safe-migrate.generated.sh` (verified backup first) and runs the generated suites again, including the
migration rollback test.

- `demo-store`: add a column, widen a column, add an enum value, drop a column (approved).
- `go-store`: the same change on the Go backend, in the `generated-go` CI job.
- `java-store`: the same change on the Java backend, in the `generated-java` CI job.
- `tenant-store`: rename an entity, a field and a relation (`--rename`), add a tenant-owned entity with row-level
  security, remove an enum value (approved).
- `go-tenant-store`, `java-tenant-store`: the same change on the Go and Java backends, in the `generated-go` and `generated-java`
  CI jobs.
- `schema-store`: the same renames and new entity with schema tenancy, so every step runs in every tenant schema
  that the first test run created; appends an enum value (its `down()` rebuilds the type across the schemas).
- `db-store`: the same with database tenancy: the control migration is empty and the tenant migrator applies the
  `[tenant]` steps to every tenant database the first run created (global entities have no tenant relations).
- `go-schema-store`, `go-db-store`, `go-hybrid-store`, `java-schema-store`, `java-db-store`,
  `java-hybrid-store`: the same renames and new entity on the Go and Java
  backends. The CI job makes a tenant with its own schema or database first, and looks for the new table in it.
- `doc-store`: add a column to the relational entity of a project with MongoDB documents (ADR 0044); the document
  collections keep their data and validators.
- `go-doc-store`, `java-doc-store`: the same change on the Go and Java backends, in the CI jobs `generated-go` and `generated-java`.

`tests/cli/regeneration.test.mjs` checks that these plans are what CI expects.
