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
  CONSTRAINT "pk_outbox_event" PRIMARY KEY ("id"),
  CONSTRAINT "uq_outbox_event_event_id" UNIQUE ("event_id"),
  CONSTRAINT "ck_outbox_event_action" CHECK ("action" IN ('created', 'updated', 'deleted'))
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
