// The edge of the service: headers, errors, CORS, and requests that are broken or too large.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, usable } from '../lib/api.mjs';

describe('http', () => {
  let api;
  let records;
  before(async () => { api = await Api.connect(); records = api.records(usable()[0].name); });
  afterEach(() => api.clear());

  it('sends the headers that protect a browser, and a request id', async () => {
    const { status, headers } = await api.request('GET', '/api/health/live');
    assert.equal(status, 200);
    assert.match(headers['content-security-policy'], /default-src 'none'/);
    assert.match(headers['strict-transport-security'], /max-age=31536000/);
    assert.deepEqual([headers['x-content-type-options'], headers['referrer-policy'], headers['cache-control']], ['nosniff', 'no-referrer', 'no-store']);
    assert.match(headers['x-request-id'], /^[A-Za-z0-9._-]{8,128}$/);
    assert.equal(headers['x-powered-by'], undefined);
  });

  it('keeps the request id of a caller only when it is harmless', async () => {
    const idFor = async id => (await api.request('GET', '/api/health/live', { headers: { 'x-request-id': id } })).headers['x-request-id'];
    assert.equal(await idFor('conformance-1234'), 'conformance-1234');
    for (const bad of ['bad id; x=y', '<script>alert(1)</script>', 'x'.repeat(500)]) assert.notEqual(await idFor(bad), bad);
  });

  it('answers errors as problem+json, and tells nothing about its insides', async () => {
    const missing = await api.request('GET', '/api/does-not-exist', { token: await api.admin() });
    assert.equal(missing.status, 404);
    assert.match(missing.headers['content-type'], /^application\/problem\+json/);
    const broken = await records.call('POST', '', undefined, { raw: '{"broken"', headers: { 'content-type': 'application/json' } });
    assert.equal(broken.status, 400);
    for (const { body } of [missing, broken]) assert.doesNotMatch(JSON.stringify(body), /\.(js|ts|go|java|py)\b|stack|Traceback|Exception|SELECT /);
  });

  it('lets no unknown website read answers', async () => {
    const preflight = await fetch(`${process.env.CONFORMANCE_URL}${records.base}`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    const plain = await records.call('GET', '', undefined, { headers: { origin: 'https://evil.example' } });
    for (const allowed of [preflight.headers.get('access-control-allow-origin'), plain.headers['access-control-allow-origin']]) assert.ok(!['*', 'https://evil.example'].includes(allowed));
  });

  it('refuses a body that is too large', async () => {
    const body = JSON.stringify({ big: 'x'.repeat(model.bodyLimitBytes + 1024) });
    assert.equal(await statusOfLarge(`${process.env.CONFORMANCE_URL}${records.base}`, body, {
      authorization: `Bearer ${records.caller.token}`, 'content-type': 'application/json', ...(records.caller.tenant ? { [model.tenancy.header]: records.caller.tenant } : {}),
    }), 413);
  });
});

/**
 * Posts a large body, headers first. A service may refuse the announced size and close the connection at once: a client
 * that is still sending then loses the answer. The body follows only when the service waits for it.
 */
function statusOfLarge(url, body, headers) {
  return new Promise((resolve, reject) => {
    const call = request(url, { method: 'POST', agent: false, headers: { ...headers, 'content-length': Buffer.byteLength(body) } });
    const send = setTimeout(() => call.end(body), 500);
    call.once('response', response => {
      clearTimeout(send);
      resolve(response.statusCode);
      call.destroy();
    });
    call.on('error', error => {
      clearTimeout(send);
      reject(error);
    });
    call.flushHeaders();
  });
}
