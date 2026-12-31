// The rate limit. This suite has a service of its own that allows five requests a minute.
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { describe, it } from 'node:test';
import { Api, model } from '../lib/api.mjs';
import { Channel, STATUS } from '../lib/grpc.mjs';

const address = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

describe('rate limit', { skip: model.rateLimiting ? false : 'the project has no rate limit' }, () => {
  const visit = forwarded => fetch(`${process.env.CONFORMANCE_URL}/api/health/live`, { headers: { 'x-forwarded-for': forwarded } });

  it('counts the address that the proxy saw, not one that the caller made up', async () => {
    const seen = address();
    const statuses = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await visit(`${address()}, ${seen}`)).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    const refused = await visit(seen);
    assert.match(refused.headers.get('content-type'), /^application\/problem\+json/);
    assert.ok(Number(refused.headers.get('retry-after')) > 0, 'it says when to come back');
    assert.equal((await visit(address())).status, 200, 'others are not affected');
  });

  it('counts gRPC calls too, before it looks at their token', { skip: model.grpc ? false : 'the project has no gRPC' }, async () => {
    const channel = new Channel();
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await channel.call(`/${model.grpc.service}/${model.grpc.methods[0].name}`)).status);
    channel.close();
    assert.deepEqual(statuses, [...Array(5).fill(STATUS.UNAUTHENTICATED), STATUS.RESOURCE_EXHAUSTED]);
  });

  it('allows few attempts to sign in, and three times as many to go on with a session', { skip: model.features.identity ? false : 'the project has no users of its own' }, async () => {
    const attempts = async (action, count, body) => {
      const headers = { 'x-forwarded-for': address(), 'content-type': 'application/json' };
      const statuses = [];
      for (let i = 0; i < count; i += 1) statuses.push((await fetch(`${process.env.CONFORMANCE_URL}/api/auth/${action}`, { method: 'POST', headers, body: JSON.stringify(body) })).status);
      return statuses;
    };
    assert.deepEqual(await attempts('login', 3, { username: 'nobody', password: 'wrong password!!' }), [401, 401, 429]);
    assert.deepEqual(await attempts('refresh', 7, {}), [...Array(6).fill(403), 429]);
  });

  it('counts questions in plain language apart, because each costs money', { skip: model.ask ? false : 'the project has no questions' }, async () => {
    const api = await Api.connect();
    const token = await api.admin();
    const headers = { 'x-forwarded-for': address() };
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await api.request('POST', '/api/ask', { token, headers, body: { question: 'How many are there?' } })).status);
    assert.deepEqual(statuses, [503, 503, 429], 'this service has no provider, and still counts');
  });
});
