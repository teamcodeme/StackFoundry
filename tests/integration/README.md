# Integration tests

Tests that need real infrastructure. They skip themselves when it is missing, so `npm test` stays offline.

- `migrations.pg.test.mjs` (P3): migrations planned from schema diffs keep data on PostgreSQL through renames,
  additions, widening and drops; `down()` takes every change back; failing steps roll the whole migration back;
  row-level security survives in shared tenancy. Needs `STACKFOUNDRY_TEST_DATABASE_URL` (a role with CREATEDB) and
  `psql`. CI runs it in the `generated-app` job on PostgreSQL 17.
