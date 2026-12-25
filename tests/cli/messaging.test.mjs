// Messaging (P5, ADR 0031): a transactional outbox recorded by triggers, a relay to NATS JetStream, live events over
// server-sent events, an AsyncAPI contract and a replay script for broker loss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';
import { parseConfig } from '../../packages/core/compiler/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-messaging-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) {
    const config = at(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
  }
  return dir;
}
const migrations = dir => readdirSync(at(dir, 'apps/api/src/database/migrations')).filter(f => /^\d{4}-.*\.generated\.ts$/.test(f)).map(f => read(dir, `apps/api/src/database/migrations/${f}`)).join('\n');

test('messaging: every entity table records its changes in the outbox, in the same transaction', () => {
  const dir = project('demo-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const sql = migrations(dir);
    assert.match(sql, /CREATE TABLE "outbox_event"/);
    assert.match(sql, /"event_id" uuid NOT NULL DEFAULT gen_random_uuid\(\)/, 'a random event id survives a restore that rewinds the sequence');
    assert.match(sql, /CREATE INDEX "ix_outbox_event_pending" ON "outbox_event" \("id"\) WHERE "published_at" IS NULL/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION "outbox_record"\(\) RETURNS trigger/);
    assert.match(sql, /CREATE TRIGGER "outbox_product_order" AFTER INSERT OR UPDATE OR DELETE ON "product_order" FOR EACH ROW EXECUTE FUNCTION "outbox_record"\('ProductOrder'\)/);
    assert.doesNotMatch(sql, /'(created|updated|deleted)'.*field|to_jsonb\(NEW\)->'name'/, 'thin events: ids only');

    for (const f of ['broker', 'outbox-relay', 'events.controller', 'events', 'messaging.module']) assert.ok(existsSync(at(dir, `apps/api/src/messaging/${f}.generated.ts`)), f);
    const relay = read(dir, 'apps/api/src/messaging/outbox-relay.generated.ts');
    assert.match(relay, /pg_try_advisory_xact_lock/, 'one relay at a time keeps commit order');
    assert.match(relay, /ORDER BY id LIMIT \$1 FOR UPDATE SKIP LOCKED/);
    assert.match(relay, /msgID|row\.event_id, JSON\.stringify/, 'published with the event id for deduplication');
    const broker = read(dir, 'apps/api/src/messaging/broker.generated.ts');
    assert.match(broker, /duplicate_window/);
    const events = read(dir, 'apps/api/src/messaging/events.controller.generated.ts');
    assert.match(events, /@RequirePermission\('events:read'\)/);
    assert.equal(events.match(/@RequirePermission\('events:read'\)/g).length, 2, 'the stream and the WebSocket tickets');
    const feed = read(dir, 'apps/api/src/messaging/live-feed.generated.ts');
    assert.match(feed, /rowOwner\(r\.token, roles, subject\) === undefined/, 'owner-scoped resources only for callers who see every row');
    // WebSockets (ADR 0041): single-use hashed tickets in the database, origin check, bounded frames and buffers.
    const socket = read(dir, 'apps/api/src/messaging/events-socket.generated.ts');
    assert.match(socket, /randomBytes\(32\)/);
    assert.match(socket, /createHash\('sha256'\)/, 'only the ticket hash is stored');
    assert.match(socket, /WITH used AS \(DELETE FROM event_ticket WHERE ticket_hash = \$1 AND expires_at > now\(\)/, 'a ticket works once, before it expires');
    assert.match(socket, /maxPayload: 4096/);
    assert.match(socket, /MAX_BUFFERED_BYTES/);
    assert.match(socket, /private originAllowed/);
    assert.match(migrations(dir), /CREATE TABLE "event_ticket"/);
    assert.match(read(dir, 'apps/api/package.json'), /"ws": "8\.23\.4"/);
    // Sagas (ADR 0042): durable instances, leased claims, reverse compensation, your definitions kept.
    assert.match(migrations(dir), /CREATE TABLE "saga_instance"/);
    const runner = read(dir, 'apps/api/src/sagas/saga-runner.generated.ts');
    assert.match(runner, /FOR UPDATE SKIP LOCKED/);
    assert.match(runner, /locked_until = now\(\) \+ make_interval/);
    assert.match(runner, /status: 'compensating'/);
    assert.match(read(dir, 'apps/api/src/sagas/sagas.ts'), /export const SAGAS/);
    assert.match(read(dir, 'disaster-recovery/runbooks/messaging-recovery.md'), /## Sagas \(ADR 0042\)/);
    assert.match(read(dir, 'apps/api/package.json'), /"@types\/ws": "8\.18\.2"/);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'events:read': \{ public: false, roles: \[/);

    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /MESSAGING_URL needs a user and password in production/);
    assert.match(config, /MESSAGING_URL must use tls:\/\/ in production/);
    assert.match(config, /if \(production && !url\)/, 'production needs a broker');

    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    assert.match(compose, /^ {2}nats:$/m);
    assert.match(compose, /nats-server -js -sd \/data -m 8222 --user api --pass "\$\$MESSAGING_PASSWORD"/);
    assert.match(compose, /MESSAGING_URL: nats:\/\/api:\$\{MESSAGING_PASSWORD:\?set MESSAGING_PASSWORD\}@nats:4222/);
    assert.doesNotMatch(compose.split(/^ {2}nats:$/m)[1].split(/^ {2}\S/m)[0], /ports:/, 'the broker is not published on the host');
    assert.match(read(dir, '.env.example'), /^MESSAGING_PASSWORD=$/m);

    const asyncapi = read(dir, 'packages/contracts/asyncapi/asyncapi.generated.yaml');
    assert.match(asyncapi, /^asyncapi: '3\.0\.0'$/m);
    assert.match(asyncapi, /address: sf\.demo-store\.product-order\.created/);

    const replay = at(dir, 'disaster-recovery/messaging/replay-events.generated.sh');
    assert.ok(statSync(replay).mode & 0o100);
    const refused = spawnSync('bash', [replay, "x'; DROP TABLE product"], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /UTC ISO 8601/);
    assert.match(read(dir, 'disaster-recovery/runbooks/messaging-recovery.md'), /replay-events\.generated\.sh/);
    assert.match(read(dir, 'tests/generated/messaging/outbox.test.ts'), /TEST_MESSAGING_URL/);
    assert.match(read(dir, '.github/workflows/ci.generated.yml'), /TEST_MESSAGING_URL: nats:\/\/ci:/);
    // Event consumers (ADR 0039): an inbox keyed by (consumer, event id), claimed in the handler's transaction.
    assert.match(migrations(dir), /CREATE TABLE "inbox_event"/);
    assert.match(migrations(dir), /CONSTRAINT "pk_inbox_event" PRIMARY KEY \("consumer", "event_id"\)/);
    const consumer = read(dir, 'apps/api/src/messaging/event-consumer.generated.ts');
    assert.match(consumer, /ON CONFLICT \(consumer, event_id\) DO UPDATE SET status = 'handled'[\s\S]*WHERE inbox_event\.status <> 'handled' RETURNING event_id/, 'a handled id is never handled again');
    assert.match(consumer, /ack_policy: AckPolicy\.Explicit/);
    assert.match(consumer, /msg\.term\('parked in inbox_event'\)/);
    assert.match(read(dir, 'apps/api/src/messaging/event-handlers.ts'), /export const EVENT_HANDLERS: readonly EventHandler\[\] = \[\];/);
    assert.match(read(dir, 'apps/api/src/messaging/messaging.module.generated.ts'), /EventConsumer/);
    assert.match(read(dir, 'disaster-recovery/runbooks/messaging-recovery.md'), /## Event consumers \(ADR 0039\)/);
    assert.match(read(dir, 'tests/generated/messaging/consumers.test.ts'), /handles an event id once/);
    // Your handlers survive regeneration.
    writeFileSync(at(dir, 'apps/api/src/messaging/event-handlers.ts'), read(dir, 'apps/api/src/messaging/event-handlers.ts') + '\n// mine\n');
    assert.equal(cli(dir, 'generate').exitCode, 0);
    assert.match(read(dir, 'apps/api/src/messaging/event-handlers.ts'), /\/\/ mine/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('messaging: shared tenancy publishes on tenant subjects and records the tenant of each change', () => {
  const dir = project('tenant-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(migrations(dir), /\(rec->>'tenant_id'\)::uuid, TG_ARGV\[0\]/);
    const events = read(dir, 'apps/api/src/messaging/events.generated.ts');
    assert.match(events, /\[base\(prefix\), \.\.\.\(tenantId \? \['t', tenantId\] : \['global'\]\), token, action\]\.join\(SEP\)/);
    assert.match(events, /const SEP = '\/';/, 'tenant-store uses MQTT');
    const controller = read(dir, 'apps/api/src/messaging/live-feed.generated.ts');
    assert.match(controller, /event\.data\.tenantId === null \|\| event\.data\.tenantId === tenant/, 'never another tenant\'s events');
    assert.match(controller, /WHERE event_id = \$1 AND \(tenant_id IS NULL OR tenant_id = \$2\)/, 'a resume anchor from another tenant is unknown');
    assert.match(controller, /WHERE id > \$1 AND \(tenant_id IS NULL OR tenant_id = \$2\)/, 'a resume replays only this tenant\'s and shared events');
    assert.match(read(dir, 'packages/contracts/asyncapi/asyncapi.generated.yaml'), /\/t\/\{tenantId\}\//);
    // MQTT consumers (ADR 0040): a persistent QoS 1 session per handler, held by one instance (advisory lock), acknowledged after handling.
    assert.match(migrations(dir), /CREATE TABLE "inbox_event"/);
    const consumer = read(dir, 'apps/api/src/messaging/event-consumer.generated.ts');
    assert.match(consumer, /from 'mqtt'/);
    assert.match(consumer, /clean: false,/);
    assert.match(consumer, /pg_try_advisory_lock\(hashtext\(\$1\)\)/);
    assert.match(consumer, /client\.handleMessage = /, 'PUBACK only after the delivery is handled');
    assert.doesNotMatch(consumer, /jetstream/);
    assert.match(read(dir, 'apps/api/src/messaging/event-handlers.ts'), /subjects: \['sf\/<other-project>\/product\/#'\]/);
    assert.match(read(dir, 'disaster-recovery/runbooks/messaging-recovery.md'), /## Event consumers \(ADR 0039, 0040\)[\s\S]*Session lost on the broker/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('messaging: refused where one outbox cannot see every tenant table, and off by default', () => {
  const base = readFileSync(new URL('../fixtures/generator/demo-store/config/stackfoundry.config.yaml', import.meta.url), 'utf8');
  const schema = parseConfig(base.replace(/^tenancy:\n(?: {2}.*\n)*/m, '').concat('tenancy:\n  mode: schema\n'));
  assert.equal(schema.ok, false);
  assert.match(JSON.stringify(schema.diagnostics ?? schema.errors ?? schema), /messaging \(transactional outbox\) supports tenancy single and shared/);

  const dir = project('demo-store', text => text.replace(/^ {2}messaging: nats\n/m, ''));
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.doesNotMatch(migrations(dir), /outbox/);
    assert.ok(!existsSync(at(dir, 'apps/api/src/messaging')));
    assert.doesNotMatch(read(dir, 'infrastructure/docker/compose.generated.yaml'), /nats/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('messaging: mqtt publishes the same outbox over MQTT 5 with / topics and a hardened Mosquitto', () => {
  const dir = project('demo-store', c => c.replace('messaging: nats', 'messaging: mqtt'));
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(migrations(dir), /CREATE TABLE "outbox_event"/, 'the outbox is provider-neutral');
    const broker = read(dir, 'apps/api/src/messaging/broker.generated.ts');
    assert.match(broker, /from 'mqtt'/);
    assert.match(broker, /protocolVersion: 5/);
    assert.match(broker, /qos: 1/, 'at least once');
    assert.match(broker, /'event-id': id/, 'the event id travels with the message for deduplication');
    assert.match(broker, /queueQoSZero: false/, 'the outbox, not the client, queues while offline');
    assert.doesNotMatch(broker, /@nats-io/);
    const events = read(dir, 'apps/api/src/messaging/events.generated.ts');
    assert.match(events, /const SEP = '\/';/);
    assert.match(events, /const ALL = '#';/);
    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /MESSAGING_URL must be an mqtt:\/\/ or mqtts:\/\/ URL/);
    assert.match(config, /MESSAGING_URL must use mqtts:\/\/ in production/);
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    assert.match(compose, /^ {2}mqtt:$/m);
    assert.doesNotMatch(compose, /^ {2}nats:$/m);
    const svc = compose.split(/^ {2}mqtt:$/m)[1].split(/^ {2}\S/m)[0];
    assert.match(svc, /allow_anonymous false/);
    assert.match(svc, /max_queued_messages 100000/, 'consumer sessions keep a long backlog while away');
    assert.match(svc, /user: "1883:1883"/);
    assert.match(svc, /read_only: true/);
    assert.doesNotMatch(svc, /ports:/, 'the broker is not published on the host');
    assert.match(compose, /MESSAGING_URL: mqtt:\/\/api:\$\{MESSAGING_PASSWORD:\?set MESSAGING_PASSWORD\}@mqtt:1883/);
    assert.match(compose, /^ {2}mqtt-data:$/m);
    const api = read(dir, 'packages/contracts/asyncapi/asyncapi.generated.yaml');
    assert.match(api, /protocol: mqtt/);
    assert.match(api, /address: sf\/demo-store\/product-order\/created/);
    assert.match(read(dir, '.github/workflows/ci.generated.yml'), /eclipse-mosquitto:2\.0/);
    assert.match(read(dir, 'apps/api/package.json'), /"mqtt": "5\.18\.1"/);
    assert.doesNotMatch(read(dir, 'apps/api/package.json'), /@nats-io/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
