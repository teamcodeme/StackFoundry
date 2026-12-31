// The rate limit. This suite has a service of its own that allows five requests a minute.
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { describe, it } from 'node:test';
import { model } from '../lib/api.mjs';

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
});
