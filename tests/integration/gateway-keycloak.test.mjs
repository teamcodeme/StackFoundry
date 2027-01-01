// The managed gateway (ADR 0059) end to end on a real Keycloak and real services: a person with the role gateway:admin
// copies an API while the gateway runs, gives a new client access to it, and takes it away again.
// Needs a running micro-store: GATEWAY_E2E_URL (the gateway, or the composer itself), GATEWAY_E2E_KEYCLOAK (Keycloak's
// base URL, bootstrap admin admin/admin) and at least one product in the catalog. Skipped otherwise. CI runs it.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before, describe, it } from 'node:test';

const GATEWAY = process.env.GATEWAY_E2E_URL;
const KEYCLOAK = process.env.GATEWAY_E2E_KEYCLOAK;
const PROJECT = process.env.GATEWAY_E2E_PROJECT || 'micro-store';
const REALM = `${KEYCLOAK}/realms/${PROJECT}`;
const ADMIN = `${KEYCLOAK}/admin/realms/${PROJECT}`;
const suffix = randomBytes(4).toString('hex');

const json = async (url, { method = 'GET', token, body } = {}) => {
  const res = await fetch(url, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: text && /json/.test(res.headers.get('content-type') ?? '') ? JSON.parse(text) : undefined };
};
const must = async (status, request) => {
  const r = await request;
  assert.equal(r.status, status, r.text);
  return r.body;
};
/** The token endpoint's answer: { status, body }. */
const grant = async (base, form) => {
  const res = await fetch(`${base}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams(form) });
  return { status: res.status, body: await res.json() };
};
const clientGrant = (clientId, secret) => grant(REALM, { grant_type: 'client_credentials', client_id: clientId, client_secret: secret });
const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

describe('the managed gateway on a real Keycloak', { skip: GATEWAY && KEYCLOAK ? false : 'set GATEWAY_E2E_URL and GATEWAY_E2E_KEYCLOAK' }, () => {
  const api = `e2e-products-${suffix}`;
  const partner = `e2e-partner-${suffix}`;
  const path = `/e2e/${suffix}/products`;
  const definition = { kind: 'copy', name: api, path, source: { service: 'catalog', resource: 'products' }, fields: ['id', 'name'] };
  const password = `${randomBytes(12).toString('hex')}-Aa1`;
  let realmAdmin, signInClient, manager, made;

  /** A user of the realm who signs in through a test client whose tokens are for the gateway. */
  async function person(username) {
    await must(201, json(`${ADMIN}/users`, { method: 'POST', token: realmAdmin, body: {
      username, enabled: true, email: `${username}@example.com`, emailVerified: true, firstName: 'E2E', lastName: 'Test', credentials: [{ type: 'password', value: password, temporary: false }],
    } }));
    const [user] = await must(200, json(`${ADMIN}/users?exact=true&username=${username}`, { token: realmAdmin }));
    const signIn = async () => {
      const r = await grant(REALM, { grant_type: 'password', client_id: signInClient, username, password });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.access_token;
    };
    return { id: user.id, signIn };
  }
  const manage = (method, url, body) => json(`${GATEWAY}/api/gateway${url}`, { method, token: manager, body });
  const call = token => json(`${GATEWAY}/api/compose${path}`, { token });

  before(async () => {
    realmAdmin = (await grant(`${KEYCLOAK}/realms/master`, { grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'admin' })).body.access_token;
    signInClient = `e2e-sign-in-${suffix}`;
    await must(201, json(`${ADMIN}/clients`, { method: 'POST', token: realmAdmin, body: {
      clientId: signInClient, publicClient: true, directAccessGrantsEnabled: true, standardFlowEnabled: false,
      protocolMappers: [{ name: 'audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', config: { 'included.client.audience': 'composer-api', 'access.token.claim': 'true' } }],
    } }));
    const user = await person(`e2e-manager-${suffix}`);
    const role = await must(200, json(`${ADMIN}/roles/gateway:admin`, { token: realmAdmin }));
    await must(204, json(`${ADMIN}/users/${user.id}/role-mappings/realm`, { method: 'POST', token: realmAdmin, body: [role] }));
    manager = await user.signIn();
  });

  it('publishes a copy of the product API and gives a new client access to it', async () => {
    const preview = await must(200, manage('POST', '/preview', { definition }));
    assert.ok(preview.data.items.length > 0, 'the catalog needs a product');
    await must(201, manage('POST', '/apis', { definition }));
    await must(200, manage('POST', `/apis/${api}/state`, { state: 'published' }));
    made = await must(201, manage('POST', '/clients', { clientId: partner, name: 'E2E partner', apis: [api] }));
    const token = (await clientGrant(partner, made.clientSecret)).body.access_token;
    const c = claims(token);
    assert.deepEqual([].concat(c.aud), ['composer-api'], 'the token is of no use at a service');
    assert.deepEqual(c.resource_access, { 'composer-api': { roles: [`api:${api}`] } });
    assert.deepEqual(c.realm_access?.roles ?? [], []);
    const { items } = await must(200, call(token));
    assert.deepEqual(Object.keys(items[0]).sort(), ['id', 'name'], 'price and stock stay inside');
    const one = await must(200, json(`${GATEWAY}/api/compose${path}/${items[0].id}`, { token }));
    assert.deepEqual(one, items[0]);
  });

  it('lets a person in through the API role in Keycloak', async () => {
    const user = await person(`e2e-reader-${suffix}`);
    assert.equal((await call(await user.signIn())).status, 403);
    const [audience] = await must(200, json(`${ADMIN}/clients?clientId=composer-api`, { token: realmAdmin }));
    const role = await must(200, json(`${ADMIN}/clients/${audience.id}/roles/api:${api}`, { token: realmAdmin }));
    await must(204, json(`${ADMIN}/users/${user.id}/role-mappings/clients/${audience.id}`, { method: 'POST', token: realmAdmin, body: [role] }));
    await must(200, call(await user.signIn()));
  });

  it('takes the API away at once, and a new secret ends the old one', async () => {
    const token = (await clientGrant(partner, made.clientSecret)).body.access_token;
    await must(200, manage('PUT', `/clients/${partner}/apis`, { apis: [] }));
    assert.equal((await call(token)).status, 403, 'the token it still holds stops working');
    assert.equal(claims((await clientGrant(partner, made.clientSecret)).body.access_token).resource_access, undefined);
    await must(200, manage('PUT', `/clients/${partner}/apis`, { apis: [api] }));
    const { clientSecret } = await must(200, manage('POST', `/clients/${partner}/secret`));
    assert.equal((await clientGrant(partner, made.clientSecret)).status, 401);
    await must(200, call((await clientGrant(partner, clientSecret)).body.access_token));
    made = { ...made, clientSecret };
  });

  it('cannot touch what it did not make: Keycloak\'s own and the realm import\'s clients', async () => {
    for (const clientId of ['composer-api', 'catalog-api', 'realm-management']) {
      assert.equal((await manage('POST', '/clients', { clientId })).status, 409, clientId);
      assert.equal((await manage('DELETE', `/clients/${clientId}`)).status, 404, clientId);
    }
  });

  it('cleans up: the client and the API\'s role are gone from Keycloak', async () => {
    await must(204, manage('DELETE', `/clients/${partner}`));
    assert.equal((await clientGrant(partner, made.clientSecret)).status, 401);
    for (const state of ['deprecated', 'retired']) await must(200, manage('POST', `/apis/${api}/state`, { state }));
    await must(204, manage('DELETE', `/apis/${api}`));
    const [audience] = await must(200, json(`${ADMIN}/clients?clientId=composer-api`, { token: realmAdmin }));
    assert.equal((await json(`${ADMIN}/clients/${audience.id}/roles/api:${api}`, { token: realmAdmin })).status, 404);
  });
});
