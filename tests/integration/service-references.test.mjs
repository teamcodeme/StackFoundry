// Two real services of the micro-store topology: orders asks catalog, over gRPC, whether a product exists (ADR 0035, 0046).
// Each is started from its own folder, so they may be written in different languages.
//
//   CATALOG_DIR=<services/catalog> ORDERS_DIR=<services/orders> CATALOG_DATABASE_URL=... ORDERS_DATABASE_URL=... node --test <this file>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createKey, publishKey, signToken, startService } from '../../packages/core/templates/conformance/lib/service.mjs';

const { CATALOG_DIR, ORDERS_DIR, CATALOG_DATABASE_URL, ORDERS_DATABASE_URL } = process.env;
const PORT = Number(process.env.SERVICE_REFERENCES_PORT || 4900);
const ISSUER = 'https://issuer.example.com/realms/references';
const CATALOG = `http://127.0.0.1:${PORT}`;
const ORDERS = `http://127.0.0.1:${PORT + 3}`;

const key = createKey(false);
const stops = [];
let stopCatalog;

/** Starts a service with its REST API, its metrics and its gRPC API on three ports from `port`. */
async function start(directory, name, database, port, settings = {}) {
  const { service } = JSON.parse(readFileSync(join(directory, 'tests/conformance/model.generated.json'), 'utf8'));
  return startService(service.start, `http://127.0.0.1:${port}`, {
    cwd: join(directory, service.directory),
    env: {
      ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'error', DATABASE_SSL: 'false', DATABASE_MIGRATIONS_RUN: 'true', DATABASE_URL: database,
      PORT: String(port), METRICS_PORT: String(port + 1), GRPC_ENABLED: 'true', GRPC_HOST: '127.0.0.1', GRPC_PORT: String(port + 2),
      OIDC_ISSUER_URL: ISSUER, OIDC_AUDIENCE: `${name}-api`, OIDC_JWKS_URL: `http://127.0.0.1:${PORT + 6}/keys`, ...settings,
    },
  });
}

const token = (roles, audience = ['catalog-api', 'orders-api']) => {
  const now = Math.floor(Date.now() / 1000);
  return signToken(key, { iss: ISSUER, aud: audience, sub: 'ann', iat: now, exp: now + 600, jti: randomUUID(), realm_access: { roles } });
};
const admin = token(['ROLE_USER', 'ROLE_ADMIN']);

async function send(url, body, bearer = admin) {
  const answer = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: answer.status, body: await answer.json() };
}

const skip = CATALOG_DIR && ORDERS_DIR && CATALOG_DATABASE_URL && ORDERS_DATABASE_URL ? false : 'needs CATALOG_DIR, ORDERS_DIR and their databases';

before(async () => {
  if (skip) return;
  stops.push((await publishKey(key, PORT + 6)).close);
  stopCatalog = await start(CATALOG_DIR, 'catalog', CATALOG_DATABASE_URL, PORT);
  stops.push(stopCatalog);
  stops.push(await start(ORDERS_DIR, 'orders', ORDERS_DATABASE_URL, PORT + 3, { REFERENCE_CATALOG_GRPC_ADDR: `127.0.0.1:${PORT + 2}` }));
});
after(async () => { for (const stop of stops.reverse()) await stop(); });

test('an order line points only at a product that catalog lets the caller read', { skip }, async () => {
  const code = randomUUID().slice(0, 8);
  const product = await send(`${CATALOG}/api/products`, { sku: `S-${code}`, name: 'Lamp', price: '19.90', stock: 5 });
  assert.equal(product.status, 201, JSON.stringify(product.body));
  const order = await send(`${ORDERS}/api/purchase-orders`, { code: `O-${code}`, status: 'PENDING', placedAt: '2026-12-31T00:00:00Z' });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const line = (productId, bearer) => send(`${ORDERS}/api/order-lines`, { quantity: 1, unitPrice: '19.90', orderId: order.body.id, productId }, bearer);

  const made = await line(product.body.id);
  assert.deepEqual([made.status, made.body.productId], [201, product.body.id], JSON.stringify(made.body));
  assert.deepEqual([(await line(randomUUID())).body.detail], ['productId references an unknown record.']);
  // The token of the caller goes along, and catalog decides about it.
  assert.match((await line(product.body.id, token(['ROLE_ADMIN'], ['orders-api']))).body.detail, /does not accept the caller's token \(it needs the catalog-api audience\)/);

  await stopCatalog();
  assert.equal((await line(product.body.id)).status, 503, 'catalog is away');
  stops.push(await start(CATALOG_DIR, 'catalog', CATALOG_DATABASE_URL, PORT));
  for (const limit = Date.now() + 20_000; ;) {
    const { status } = await line(product.body.id);
    if (status === 201) break;
    assert.equal(status, 503);
    assert.ok(Date.now() < limit, 'catalog is back, but orders does not find it');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
});
