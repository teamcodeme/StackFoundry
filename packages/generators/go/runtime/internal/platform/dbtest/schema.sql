CREATE TABLE "outbox_event" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "event_id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "occurred_at" timestamptz NOT NULL DEFAULT now(),
  "tenant_id" uuid,
  "resource" varchar(128) NOT NULL,
  "action" varchar(16) NOT NULL,
  "resource_id" uuid NOT NULL,
  "published_at" timestamptz,
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" varchar(500),
  "traceparent" varchar(55),
  CONSTRAINT "pk_outbox_event" PRIMARY KEY ("id"),
  CONSTRAINT "uq_outbox_event_event_id" UNIQUE ("event_id"),
  CONSTRAINT "ck_outbox_event_action" CHECK ("action" IN ('created', 'updated', 'deleted'))
);

CREATE TABLE "search_queue" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "resource" varchar(128) NOT NULL,
  "resource_id" uuid NOT NULL,
  "tenant_id" uuid,
  "enqueued_at" timestamptz NOT NULL DEFAULT now(),
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" varchar(500),
  CONSTRAINT "pk_search_queue" PRIMARY KEY ("id")
);

CREATE TABLE "inbox_event" (
  "consumer" varchar(64) NOT NULL,
  "event_id" uuid NOT NULL,
  "type" varchar(200) NOT NULL,
  "status" varchar(16) NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "received_at" timestamptz NOT NULL DEFAULT now(),
  "handled_at" timestamptz,
  "last_error" varchar(500),
  "payload" text,
  CONSTRAINT "pk_inbox_event" PRIMARY KEY ("consumer", "event_id"),
  CONSTRAINT "ck_inbox_event_status" CHECK ("status" IN ('handled', 'failed'))
);

CREATE TABLE "event_ticket" (
  "ticket_hash" char(64) NOT NULL,
  "subject" varchar(255) NOT NULL,
  "tenant_id" uuid,
  "resources" text NOT NULL,
  "token_expires_at" timestamptz NOT NULL,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "pk_event_ticket" PRIMARY KEY ("ticket_hash")
);

CREATE TABLE "saga_instance" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "saga" varchar(64) NOT NULL,
  "saga_key" varchar(200),
  "status" varchar(16) NOT NULL,
  "step" integer NOT NULL DEFAULT 0,
  "data" text NOT NULL,
  "tenant_id" uuid,
  "attempts" integer NOT NULL DEFAULT 0,
  "next_run_at" timestamptz NOT NULL DEFAULT now(),
  "locked_until" timestamptz,
  "last_error" varchar(500),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_saga_instance" PRIMARY KEY ("id"),
  CONSTRAINT "uq_saga_instance_saga_key" UNIQUE ("saga", "saga_key"),
  CONSTRAINT "ck_saga_instance_status" CHECK ("status" IN ('running', 'compensating', 'completed', 'compensated', 'failed'))
);

CREATE TABLE "access_rule" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "permission" varchar(128) NOT NULL,
  "effect" varchar(8) NOT NULL,
  "role" varchar(64),
  "subject" varchar(255),
  "tenant_id" uuid,
  "reason" varchar(500) NOT NULL,
  "active" boolean NOT NULL DEFAULT true,
  "expires_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "created_by" varchar(255),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by" varchar(255),
  CONSTRAINT "pk_access_rule" PRIMARY KEY ("id"),
  CONSTRAINT "ck_access_rule_effect" CHECK ("effect" IN ('allow', 'deny')),
  CONSTRAINT "ck_access_rule_who" CHECK (("role" IS NULL) <> ("subject" IS NULL))
);

CREATE TABLE "scheduled_job" (
  "name" varchar(64) NOT NULL,
  "schedule" varchar(255) NOT NULL,
  "time_zone" varchar(64) NOT NULL,
  "next_run_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_scheduled_job" PRIMARY KEY ("name")
);

CREATE TABLE "job_run" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "job" varchar(64) NOT NULL,
  "tenant_id" uuid,
  "trigger" varchar(16) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'queued',
  "due_at" timestamptz NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "run_after" timestamptz NOT NULL DEFAULT now(),
  "lock_token" uuid,
  "locked_until" timestamptz,
  "started_at" timestamptz,
  "finished_at" timestamptz,
  "last_error" varchar(500),
  "requested_by" varchar(255),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_job_run" PRIMARY KEY ("id"),
  CONSTRAINT "ck_job_run_status" CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed', 'skipped'))
);

CREATE TABLE "tenant" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "slug" varchar(63) NOT NULL,
  "name" varchar(200) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "quotas" jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT "pk_tenant" PRIMARY KEY ("id"),
  CONSTRAINT "uq_tenant_slug" UNIQUE ("slug"),
  CONSTRAINT "ck_tenant_slug" CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  CONSTRAINT "ck_tenant_status" CHECK ("status" IN ('active', 'suspended'))
);

CREATE TABLE "usage_counter" (
  "period_start" timestamptz NOT NULL,
  "tenant_id" uuid NOT NULL,
  "subject" varchar(255) NOT NULL,
  "route" varchar(255) NOT NULL,
  "requests" bigint NOT NULL DEFAULT 0,
  "client_errors" bigint NOT NULL DEFAULT 0,
  "server_errors" bigint NOT NULL DEFAULT 0,
  "duration_ms" bigint NOT NULL DEFAULT 0,
  CONSTRAINT "pk_usage_counter" PRIMARY KEY ("period_start", "tenant_id", "subject", "route")
);

CREATE INDEX "ix_usage_counter_tenant_period" ON "usage_counter" ("tenant_id", "period_start");

CREATE TABLE "broadcast" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "resource" varchar(128) NOT NULL,
  "match_field" varchar(64) NOT NULL,
  "match_value" varchar(255) NOT NULL,
  "record" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "created_by" varchar(255),
  CONSTRAINT "pk_broadcast" PRIMARY KEY ("id")
);

CREATE TABLE "broadcast_delivery" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "broadcast_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "target" varchar(64) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "run_after" timestamptz NOT NULL DEFAULT now(),
  "lock_token" uuid,
  "locked_until" timestamptz,
  "finished_at" timestamptz,
  "last_error" varchar(500),
  CONSTRAINT "pk_broadcast_delivery" PRIMARY KEY ("id"),
  CONSTRAINT "uq_broadcast_delivery_tenant" UNIQUE ("broadcast_id", "tenant_id"),
  CONSTRAINT "ck_broadcast_delivery_status" CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed', 'skipped', 'superseded'))
);

CREATE TABLE "tenant_member" (
  "tenant_id" uuid NOT NULL,
  "subject" varchar(255) NOT NULL,
  "roles" text[] NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_tenant_member" PRIMARY KEY ("tenant_id", "subject"),
  CONSTRAINT "fk_tenant_member_tenant_id" FOREIGN KEY ("tenant_id") REFERENCES "tenant" ("id") ON DELETE CASCADE
);

CREATE TABLE "audit_log" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "occurred_at" timestamptz NOT NULL DEFAULT now(),
  "request_id" varchar(128),
  "tenant_id" uuid,
  "actor" varchar(255),
  "ip" varchar(64),
  "action" varchar(64) NOT NULL,
  "resource" varchar(128),
  "resource_id" varchar(128),
  "outcome" varchar(16) NOT NULL,
  "details" jsonb,
  CONSTRAINT "pk_audit_log" PRIMARY KEY ("id")
);

CREATE TABLE "sync_change" (
  "resource" varchar(128) NOT NULL,
  "resource_id" uuid NOT NULL,
  "tenant_id" uuid,
  "xid" xid8 NOT NULL,
  "revision" uuid NOT NULL,
  "deleted" boolean NOT NULL DEFAULT false,
  "changed_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_sync_change" PRIMARY KEY ("resource", "resource_id")
);

CREATE TABLE "sync_state" (
  "id" boolean NOT NULL DEFAULT true,
  "epoch" uuid NOT NULL DEFAULT gen_random_uuid(),
  CONSTRAINT "pk_sync_state" PRIMARY KEY ("id"),
  CONSTRAINT "ck_sync_state_id" CHECK ("id")
);

CREATE FUNCTION "sync_record"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  rec jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  -- The table itself (id), or a join table, whose rows are part of the record in this column.
  is_link boolean := TG_ARGV[1] <> 'id';
BEGIN
  INSERT INTO "sync_change" AS c ("resource", "resource_id", "tenant_id", "xid", "revision", "deleted")
  VALUES (TG_ARGV[0], (rec->>TG_ARGV[1])::uuid, (rec->>'tenant_id')::uuid, pg_current_xact_id(), COALESCE(NULLIF(current_setting('app.revision', true), '')::uuid, gen_random_uuid()), NOT is_link AND TG_OP = 'DELETE')
  ON CONFLICT ("resource", "resource_id") DO UPDATE
    SET "xid" = EXCLUDED."xid", "revision" = EXCLUDED."revision", "changed_at" = now(), "deleted" = CASE WHEN is_link THEN c."deleted" ELSE EXCLUDED."deleted" END;
  RETURN NULL;
END
$fn$;

-- An entity for tests of records.
CREATE TABLE "note" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::uuid,
  "title" varchar(200) NOT NULL,
  "secret" varchar(200),
  CONSTRAINT "pk_note" PRIMARY KEY ("id")
);
ALTER TABLE "note" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant" ON "note" USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY "federated" ON "note" FOR SELECT USING (current_setting('app.federated', true) = 'on' AND "tenant_id" = ANY (string_to_array(NULLIF(current_setting('app.federated_tenants', true), ''), ',')::uuid[]));
CREATE TRIGGER "sync_note" AFTER INSERT OR UPDATE OR DELETE ON "note" FOR EACH ROW EXECUTE FUNCTION "sync_record"('notes', 'id');

CREATE TABLE "app_user" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "username" varchar(64) NOT NULL,
  "password_hash" varchar(255) NOT NULL,
  "roles" text[] NOT NULL DEFAULT '{}',
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "failed_logins" integer NOT NULL DEFAULT 0,
  "locked_until" timestamptz,
  "last_login_at" timestamptz,
  "password_changed_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_app_user" PRIMARY KEY ("id"),
  CONSTRAINT "uq_app_user_username" UNIQUE ("username"),
  CONSTRAINT "ck_app_user_username" CHECK ("username" ~ '^[a-z0-9][a-z0-9._@-]{2,63}$'),
  CONSTRAINT "ck_app_user_status" CHECK ("status" IN ('active', 'disabled')),
  CONSTRAINT "ck_app_user_password_hash" CHECK ("password_hash" LIKE 'scrypt$%')
);

CREATE TABLE "app_session" (
  "id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "family_id" uuid NOT NULL,
  "token_hash" char(64) NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "pk_app_session" PRIMARY KEY ("id"),
  CONSTRAINT "uq_app_session_token_hash" UNIQUE ("token_hash"),
  CONSTRAINT "fk_app_session_user_id" FOREIGN KEY ("user_id") REFERENCES "app_user" ("id") ON DELETE CASCADE
);
