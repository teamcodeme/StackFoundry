// What operators see: health, live status, metrics, scheduled jobs and usage.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { Api, model, multiTenant, pathEnding, until } from '../lib/api.mjs';
import { has, operations } from '../lib/contract.mjs';

const METRICS = process.env.CONFORMANCE_METRICS_URL;
const secrets = JSON.parse(process.env.CONFORMANCE_SECRETS);
const [probe] = model.entities;

describe('operations', () => {
  let api;
  let operator;
  let stranger;
  before(async () => {
    api = await Api.connect();
    operator = await api.operator();
    stranger = { token: await api.token(['ROLE_NOT_GRANTED']), tenant: operator.tenant };
  });

  it('tells a load balancer that it is alive and ready', async () => {
    for (const path of ['/api/health/live', '/api/health/ready']) assert.equal((await api.request('GET', path)).status, 200, path);
  });

  const status = operations().find(([, path]) => path.endsWith('/status'))?.[1];
  if (status) {
    it('reports load, requests and dependencies to operators, without addresses or passwords', async () => {
      assert.equal((await api.request('GET', status, stranger)).status, 403);
      const { body } = await api.request('GET', status, operator);
      assert.ok(body.load.memoryMb > 0 && body.requests.count > 0, JSON.stringify(body));
      assert.deepEqual([body.dependencies[0].name, body.dependencies[0].status], ['database', 'up']);
      assert.equal(body.status, body.dependencies.some(d => d.status === 'down') ? 'degraded' : 'up');
      assert.doesNotMatch(JSON.stringify(body), /:\/\/|password/i);
    });

    it('streams the status', async () => {
      const open = token => fetch(`${process.env.CONFORMANCE_URL}${status}/stream`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      const refused = await open(stranger.token);
      assert.equal(refused.status, 403);
      const stream = await open(operator.token);
      assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
      let text = '';
      for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        if (text.split('event: status').length > 2) break;
      }
      assert.equal(JSON.parse(/^data: (.*)$/m.exec(text)[1]).status !== undefined, true);
    });
  }

  if (model.features.metrics) it('keeps metrics on a port of their own, behind a token, without ids', async () => {
    for (const path of ['/metrics', '/api/metrics']) assert.notEqual((await fetch(process.env.CONFORMANCE_URL + path)).status, 200, path);
    const read = authorization => fetch(METRICS, { headers: authorization ? { authorization } : {} });
    assert.deepEqual([(await read()).status, (await read(`Bearer ${secrets.metrics}x`)).status], [401, 401]);
    const id = randomUUID();
    await api.request('GET', `/api/${probe.resource}/${id}`, { token: await api.admin() });
    await api.request('GET', `/api/admin/policies`, { token: api.badTokens().expired });
    const text = await (await read(`Bearer ${secrets.metrics}`)).text();
    assert.match(text, new RegExp(`http_server_request_duration_seconds_count\\{[^}]*route="/api/${probe.resource}/:id"`));
    assert.match(text, /stackfoundry_security_events_total\{[^}]*outcome="failure"/);
    assert.ok(text.includes(`project="${model.name}"`) && !text.includes(id));
  });

  if (model.features.jobs) {
    it('shows and starts jobs for operators only', async () => {
      const path = pathEnding('/jobs');
      assert.equal((await api.request('GET', path, stranger)).status, 403);
      const jobs = await api.request('GET', path, operator);
      assert.equal(jobs.status, 200);
      for (const wrong of ['unknown/runs', 'unknown/run']) assert.equal((await api.request(wrong.endsWith('s') ? 'GET' : 'POST', `${path}/${wrong}`, operator)).status, 404, wrong);
      const [job] = jobs.body;
      if (!job) return;
      const { status: started, body } = await api.request('POST', `${path}/${job.name}/run`, operator);
      assert.equal(started, 202);
      const ended = await until(`the job ${job.name}`, async () => (await api.request('GET', `${path}/${job.name}/runs`, operator)).body.find(run => body.ids.includes(run.id) && run.finishedAt));
      assert.ok(ended.requestedBy);
    });

    it('lets an outside scheduler run what is due, with its token and nothing else', async () => {
      const run = options => api.request('POST', '/api/jobs/run-due', { tenant: null, ...options });
      for (const headers of [{}, { 'x-jobs-token': `${secrets.jobs}x` }]) assert.equal((await run({ headers })).status, 401);
      assert.equal((await run({ token: operator.token })).status, 401, 'a token of a person is not enough');
      assert.equal((await run({ headers: { 'x-jobs-token': secrets.jobs } })).status, 200);
    });
  }

  if (model.features.metering) it('counts requests for each caller and route, but not health probes', async () => {
    const sub = `usage-${randomUUID()}`;
    const token = await api.token(['ROLE_NOT_GRANTED'], { sub });
    for (let i = 0; i < 3; i += 1) assert.equal((await api.request('GET', '/api/admin/usage', { token })).status, 403);
    await api.request('GET', '/api/health/live', { token });
    const admin = await api.admin();
    const report = async query => (await api.request('GET', `/api/admin/usage?${query}`, { token: admin })).body.items;
    const mine = (await report('groupBy=subject')).find(item => item.key === sub);
    assert.deepEqual([mine.requests, mine.clientErrors, mine.serverErrors], [3, 3, 0]);
    const routes = await report('groupBy=route');
    assert.ok(routes.some(item => item.key === 'GET /api/admin/usage') && !routes.some(item => item.key.includes('/api/health')));
    for (const bad of ['from=yesterday', 'from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z', 'groupBy=password', 'extra=1']) assert.equal((await api.request('GET', `/api/admin/usage?${bad}`, { token: admin })).status, 400, bad);
    if (!multiTenant || !has('GET', '/api/platform/usage')) return;
    assert.equal((await api.request('GET', '/api/platform/usage', { token: admin, tenant: null })).status, 403);
    const all = await api.request('GET', '/api/platform/usage?groupBy=tenant', operator);
    assert.ok(all.body.items.some(item => item.key === api.tenant));
  });
});
