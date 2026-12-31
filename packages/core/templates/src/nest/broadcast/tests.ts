/** tests/generated/tenancy/broadcast.test.ts */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { BROADCASTS_PATH, broadcastTargets } from './model.js';

export function broadcastTest(m: ProjectModel): string {
  const usable = broadcastTargets(m).filter(t => t.entity.exampleBlocker === undefined && t.matches.some(f => f.kind === 'string'));
  const target = usable.find(t => t.entity.fields.some(f => f.kind === 'string' && !f.unique && !f.access)) ?? usable[0];
  if (!target) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('broadcasts', () => {", "  it.skip('needs a @Federated entity with fixtures', () => {});", '});'));
  const { entity: e, refused } = target;
  const match = target.matches.find(f => f.kind === 'string')!;
  const locked = e.fields.find(f => f.access?.write && !f.access.write.includes(m.tenancy.platformRole));
  const lockedNames = e.fields.filter(f => f.access?.write && !f.access.write.includes(m.tenancy.platformRole)).map(f => f.name);
  const other = e.fields.find(f => f !== match && f.kind === 'string' && f.pattern === undefined && !f.unique && !lockedNames.includes(f.name) && (f.maxLength ?? 255) >= 8);
  const body = `${e.camel}Body`;
  return file(`${GENERATED_TS}
// Broadcasts (ADR 0073) on ${e.name}: one record saved in many tenants, each with its own result, newest version last.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ModuleRef } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AuditService } from '../../../apps/api/src/audit/audit.service.generated.js';
import { BroadcastService, type BroadcastView, type DeliveryView } from '../../../apps/api/src/broadcast/broadcast.service.generated.js';
import { UnitOfWork } from '../../../apps/api/src/database/unit-of-work.generated.js';
import { ${body} } from '../support/fixtures.generated.js';
import { startTestApp, type TestApp } from '../support/test-app.js';

const PATH = '${BROADCASTS_PATH}';
const SEND = '/api/${e.resource}/broadcast';
/** What the platform role cannot set, or what belongs to one tenant. */
const LEFT_OUT = [${[...refused, ...lockedNames].map(q).join(', ')}];

describe('broadcasts', () => {
  let t: TestApp;
  let token: string;
  let worker: BroadcastService;
  let first: string;
  let second: string;

  const call = (method: string, path: string, body?: unknown) => t.request(method, path, { token, body, tenant: null });
  const record = async (change: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const all = { ...(await ${body}(t.dataSource)) as Record<string, unknown>, ...change };
    return Object.fromEntries(Object.entries(all).filter(([name]) => !LEFT_OUT.includes(name) || name in change));
  };
  const send = async (body: Record<string, unknown>, tenants?: string[]): Promise<BroadcastView> => {
    const res = await call('POST', SEND, { match: '${match.name}', record: body, ...(tenants ? { tenants } : {}) });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    return res.body as BroadcastView;
  };
  const results = async (id: string): Promise<Map<string, DeliveryView>> => {
    const res = await call('GET', \`\${PATH}/\${id}/deliveries\`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return new Map((res.body as DeliveryView[]).map(d => [d.tenantId, d]));
  };
  /** The records of a tenant with this value, read through the API by the platform administrator. */
  const stored = async (tenant: string, value: unknown): Promise<Record<string, unknown>[]> => {
    const res = await t.request('GET', \`/api/${e.resource}?${match.name}.equals=\${encodeURIComponent(String(value))}\`, { token, tenant });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body as { items: Record<string, unknown>[] }).items;
  };

  before(async () => {
    t = await startTestApp({ BROADCAST_WORKER: 'false', BROADCAST_RETRY_MS: '10', BROADCAST_CONCURRENCY: '4' });
    await t.reset();
    worker = t.app.get(BroadcastService);
    first = t.tenantId;
    second = await t.createTenant();
${m.tenancy.mode === 'hybrid' ? '    // One of the tenants has a database of its own.\n    await t.dedicateTenant(second);\n' : ''}    // Administrators of the platform who are also members can read the tenants' records.
    token = await t.token([...t.adminRoles, '${m.tenancy.platformRole}']);
    await t.dataSource.query("INSERT INTO tenant_member (tenant_id, subject, roles) SELECT $1, subject, roles FROM tenant_member WHERE tenant_id = $2 ON CONFLICT DO NOTHING", [second, first]);
  });
  beforeEach(async () => { await t.dataSource.query('DELETE FROM broadcast_delivery'); await t.dataSource.query('DELETE FROM broadcast'); });
  after(async () => { await t?.close(); });

  it('saves the record in every tenant, and replaces it the next time', async () => {
    const body = await record();
    const sent = await send(body, [first, second]);
    assert.deepEqual([sent.resource, sent.match, sent.value, sent.tenants.queued], ['${e.resource}', '${match.name}', body['${match.name}'], 2]);
    assert.equal(await worker.pass(), 2);
    assert.deepEqual([...(await results(sent.id)).values()].map(d => d.status), ['succeeded', 'succeeded']);
    const before = await Promise.all([first, second].map(tenant => stored(tenant, body['${match.name}'])));
    assert.deepEqual(before.map(rows => rows.length), [1, 1]);
    assert.notEqual(before[0]![0]!['id'], before[1]![0]!['id']);
${other ? `
    await send({ ...body, ${other.name}: 'changed!' }, [first, second]);
    await worker.pass();
    const now = await Promise.all([first, second].map(tenant => stored(tenant, body['${match.name}'])));
    assert.deepEqual(now.map(rows => rows.map(r => [r['id'], r['${other.name}']])), before.map(rows => rows.map(r => [r['id'], 'changed!'])));` : ''}
  });

  it('goes to every active tenant by default, once over all replicas', async () => {
    const body = await record();
    const sent = await send(body);
    const [{ n }] = await t.dataSource.query("SELECT count(*)::int AS n FROM tenant WHERE status = 'active'") as [{ n: number }];
    assert.equal(sent.tenants.queued, n);
    const other = new BroadcastService(t.app.get(DataSource), t.app.get(UnitOfWork, { strict: false }), t.app.get(ModuleRef), t.app.get(AuditService, { strict: false }));
    const attempts = await Promise.all([worker.pass(), other.pass()]);
    assert.equal(attempts[0]! + attempts[1]!, n);
    assert.equal((await stored(second, body['${match.name}'])).length, 1);
  });

  it('never lets an older version win', async () => {
    const body = await record();
    const older = await send(body, [first]);
    const newer = await send(body, [first]);
    assert.equal(await worker.pass(), 1);
    assert.deepEqual([(await results(older.id)).get(first)?.status, (await results(newer.id)).get(first)?.status], ['superseded', 'succeeded']);
    // Not even when somebody retries the older one afterwards.
    await t.dataSource.query("UPDATE broadcast_delivery SET status = 'failed' WHERE broadcast_id = $1", [older.id]);
    assert.equal((await call('POST', \`\${PATH}/\${older.id}/retry\`)).status, 202);
    assert.equal(await worker.pass(), 0);
    assert.equal((await results(older.id)).get(first)?.status, 'superseded');
  });

  it('takes over from a process that died, and gives up after eight attempts', async () => {
    const sent = await send(await record(), [first, second]);
    await t.dataSource.query("UPDATE broadcast_delivery SET status = 'running', attempts = CASE WHEN tenant_id = $2 THEN 8 ELSE 1 END, lock_token = gen_random_uuid(), locked_until = now() - interval '1 second' WHERE broadcast_id = $1", [sent.id, second]);
    await worker.pass();
    const after = await results(sent.id);
    assert.deepEqual([after.get(first)?.status, after.get(first)?.attempts, after.get(second)?.status], ['succeeded', 2, 'failed']);
    assert.equal((await call('GET', \`\${PATH}/\${sent.id}/deliveries?status=failed\`)).body.length, 1);
    assert.equal((await call('POST', \`\${PATH}/\${sent.id}/retry\`)).body.tenants.queued, 1);
    await worker.pass();
    assert.equal((await call('GET', \`\${PATH}/\${sent.id}\`)).body.tenants.succeeded, 2);
  });

  it('one tenant that cannot take it does not stop the others', async () => {
    const third = await t.createTenant();
    const sent = await send(await record(), [first, second, third]);
    await t.dataSource.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [third]);
    await t.dataSource.query('UPDATE tenant SET quotas = $2 WHERE id = $1', [second, JSON.stringify({ '${e.resource}': 0 })]);
    try {
      await worker.pass();
      const after = await results(sent.id);
      assert.equal(after.get(first)?.status, 'succeeded');
      assert.equal(after.get(third)?.status, 'skipped');
      assert.notEqual(after.get(second)?.status, 'succeeded');
      assert.ok(after.get(second)?.error);
    } finally { await t.dataSource.query("UPDATE tenant SET quotas = '{}' WHERE id = $1", [second]); }
  });

  it('checks the request before it stores anything', async () => {
    const good = await record();
    const wrong: [string, unknown][] = [
      ['an unknown match field', { match: 'id', record: good }], ['no match value', { match: '${match.name}', record: { ...good, ${match.name}: null } }],
      ['a record that is not valid', { match: '${match.name}', record: { ...good, nothing: 1 } }], ['no record', { match: '${match.name}' }],
      ['an unknown tenant', { match: '${match.name}', record: good, tenants: [randomUUID()] }], ['no tenants', { match: '${match.name}', record: good, tenants: [] }],${refused.length ? `
      ['a reference to a record of one tenant', { match: '${match.name}', record: { ...good, ${refused[0]!}: ${e.relations.some(r => r.dtoProperty === refused[0] && r.side === 'many-to-many-owner') ? '[randomUUID()]' : 'randomUUID()'} } }],` : ''}
    ];
    for (const [what, body] of wrong) assert.equal((await call('POST', SEND, body)).status, 400, what);
${locked ? `    const full = await ${body}(t.dataSource) as Record<string, unknown>;
    if (full['${locked.name}'] != null) assert.equal((await call('POST', SEND, { match: '${match.name}', record: { ...good, ${locked.name}: full['${locked.name}'] } })).status, 400, 'a field the platform role may not set');
` : ''}    assert.deepEqual((await call('GET', PATH)).body, []);
    assert.equal((await call('GET', \`\${PATH}/\${randomUUID()}\`)).status, 404);
    assert.equal((await call('GET', \`\${PATH}?limit=0\`)).status, 400);
  });

  it('is for the platform role only, and the audit log names who sent what', async () => {
    const body = { match: '${match.name}', record: await record() };
    for (const [method, path] of [['POST', SEND], ['GET', PATH], ['GET', \`\${PATH}/\${randomUUID()}\`], ['POST', \`\${PATH}/\${randomUUID()}/retry\`]] as const) {
      const sent = method === 'POST' ? body : undefined;
      assert.equal((await t.request(method, path, { token: await t.admin(), body: sent, tenant: null })).status, 403, path);
      assert.equal((await t.request(method, path, { body: sent, tenant: null })).status, 401, path);
    }
    const { id } = await send(body.record, [first]);
    const [entry] = await t.dataSource.query("SELECT actor, details FROM audit_log WHERE action = 'broadcast.requested' AND details->>'id' = $1", [id]) as { actor: string | null; details: { tenants: number } }[];
    assert.ok(entry?.actor);
    assert.equal(entry.details.tenants, 1);
  });
});
`);
}
