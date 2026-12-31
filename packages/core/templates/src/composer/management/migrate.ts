import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/migrate.generated.mjs: creates or upgrades the store, as the owner role. */
export const migrateModule = (): string => GENERATED_JS + String.raw`// Schema of the gateway store (ADR 0059). Run as the owner role, before the composer starts:
//   DATABASE_URL=postgres://owner:...@host/composer node src/management/migrate.generated.mjs
// The composer itself connects as "app": it can change definitions, but can only add to the audit log.
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadStoreConfig } from '../config.generated.mjs';

export const MIGRATIONS = [
  ['0001-gateway-store', [
    'CREATE TABLE gateway_state (id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1), revision bigint NOT NULL DEFAULT 0)',
    'INSERT INTO gateway_state DEFAULT VALUES',
    "CREATE TABLE gateway_api (name text PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9-]{0,62}$'), definition jsonb NOT NULL, state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published', 'blocked', 'deprecated', 'retired')), state_changed_at timestamptz NOT NULL DEFAULT now(), revision integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), created_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL)",
    'CREATE TABLE gateway_revision (api_name text NOT NULL REFERENCES gateway_api (name) ON DELETE CASCADE, revision integer NOT NULL, definition jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), created_by text NOT NULL, PRIMARY KEY (api_name, revision))',
    "CREATE TABLE gateway_client (client_id text PRIMARY KEY CHECK (client_id ~ '^[a-z][a-z0-9-]{1,62}$'), name text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')), apis text[] NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), created_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL)",
    "CREATE TABLE gateway_block (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('client', 'user', 'address')), value text NOT NULL, reason text NOT NULL, expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), created_by text NOT NULL, UNIQUE (kind, value))",
    "CREATE TABLE audit_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, target text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', request_id text NOT NULL)",
    "CREATE FUNCTION audit_log_no_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$",
    'CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_no_change()',
  ]],
  ['0002-plans-and-usage', [
    'CREATE TABLE gateway_plan (name text PRIMARY KEY, description text NOT NULL, per_minute integer CHECK (per_minute > 0), per_day integer CHECK (per_day > 0), per_month integer CHECK (per_month > 0), updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL)',
    'ALTER TABLE gateway_client ADD COLUMN plan text REFERENCES gateway_plan (name)',
    "CREATE TABLE gateway_usage (hour timestamptz NOT NULL, api text NOT NULL, client text NOT NULL, outcome text NOT NULL CHECK (outcome IN ('served', 'refused', 'limited', 'failed')), calls bigint NOT NULL, ms_total bigint NOT NULL, ms_max integer NOT NULL, PRIMARY KEY (hour, api, client, outcome))",
    "CREATE TABLE gateway_quota (client text NOT NULL, period text NOT NULL CHECK (period IN ('minute', 'day', 'month')), start timestamptz NOT NULL, calls bigint NOT NULL, PRIMARY KEY (client, period, start))",
    'CREATE INDEX gateway_quota_window ON gateway_quota (period, start)',
  ]],
  ['0003-services', [
    'CREATE TABLE gateway_service (id text PRIMARY KEY, url text NOT NULL, project text NOT NULL, resources jsonb NOT NULL, connected_at timestamptz NOT NULL DEFAULT now(), connected_by text NOT NULL)',
  ]],
];

/** Applies what is missing, in one transaction; a second run at the same time waits for the first. */
export async function migrate(config, role = process.env.DATABASE_APP_ROLE || 'app') {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error('DATABASE_APP_ROLE must be a plain role name');
  const client = new pg.Client({ connectionString: config.url, ssl: config.ssl, connectionTimeoutMillis: 10000 });
  await client.connect();
  const applied = [];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(590059)');
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT name FROM migrations')).rows.map(r => r.name));
    for (const [name, statements] of MIGRATIONS) {
      if (done.has(name)) continue;
      for (const sql of statements) await client.query(sql);
      await client.query('INSERT INTO migrations (name) VALUES ($1)', [name]);
      applied.push(name);
    }
    // Rights are set on every run, so a restored store gets them back too.
    if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) {
      await client.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ' + role);
      await client.query('GRANT USAGE ON SCHEMA public TO ' + role);
      await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON gateway_api, gateway_client, gateway_block, gateway_plan, gateway_usage, gateway_quota, gateway_service TO ' + role);
      await client.query('GRANT SELECT, UPDATE ON gateway_state TO ' + role);
      await client.query('GRANT SELECT, INSERT ON audit_log, gateway_revision TO ' + role);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
  return applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const applied = await migrate(loadStoreConfig(process.env));
  console.log(applied.length ? 'applied ' + applied.join(', ') : 'the gateway store is up to date');
}
`;
