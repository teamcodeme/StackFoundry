# Integration tests

Tests that need real infrastructure. They skip themselves when it is missing, so `npm test` stays offline.

- `gateway-console.test.mjs` and `gateway-keycloak.test.mjs` (P5): the managed gateway with a real Keycloak and, for the
  first one, a browser. `cluster-stand-in.mjs` answers for the Kubernetes API there. CI runs them in `generated-microservices`.
- `migrations.pg.test.mjs` (P3): migrations planned from schema diffs keep data on PostgreSQL through renames,
  additions, widening and drops; `down()` takes every change back; failing steps roll the whole migration back;
  row-level security survives in shared tenancy. Needs `STACKFOUNDRY_TEST_DATABASE_URL` (a role with CREATEDB) and
  `psql`. CI runs it in the `generated-app` job on PostgreSQL 17.
