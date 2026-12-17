import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

/**
 * tests/generated/security/keycloak.integration.test.ts (auth.mode keycloak): the API against a REAL Keycloak server.
 * The test creates two throwaway realms through the admin API, signs users in with the password grant, and checks
 * that genuine Keycloak tokens are accepted and mapped to roles, and that tokens for another audience, from another
 * realm, or with a broken signature are refused. Skipped unless KEYCLOAK_TEST_URL is set.
 */
export function keycloakIntegrationTest(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const e = m.entities.find(x => x.scope === 'tenant' && !x.exampleBlocker && x.actions.includes('create') && !x.publicActions.includes('read'))
    ?? m.entities.find(x => x.scope === 'tenant' && !x.exampleBlocker && x.actions.includes('create'));
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('Keycloak integration', () => {", "  it.skip('no entity with a valid example to probe with', () => {});", '});'));
  const base = `/api/${e.resource}`;
  const api = `${m.name}-api`;
  return file(`${GENERATED_TS}
// Real Keycloak, real tokens. Run a disposable Keycloak and point the test at it, for example:
//   docker run -d -p 8080:8080 -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin quay.io/keycloak/keycloak:26.4 start-dev
//   KEYCLOAK_TEST_URL=http://localhost:8080 npm run test:keycloak
// Env: KEYCLOAK_TEST_URL, KEYCLOAK_TEST_ADMIN_USER / KEYCLOAK_TEST_ADMIN_PASSWORD (default admin / admin).
// Never point it at a production Keycloak: it creates and deletes realms.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { startTestApp, type TestApp } from '../support/test-app.js';
import { ${e.camel}Body } from '../support/fixtures.generated.js';

const kc = (process.env['KEYCLOAK_TEST_URL'] ?? '').replace(/\\/+$/, '');
const API_CLIENT = ${q(api)};
const TEST_CLIENT = ${q(m.name + '-test')};
const OTHER_CLIENT = ${q(m.name + '-other')};
const password = randomBytes(18).toString('base64url');

async function form(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const json = await res.json() as Record<string, unknown>;
  if (!res.ok) throw new Error(\`\${url}: \${res.status} \${JSON.stringify(json)}\`);
  return json;
}

async function admin(method: string, path: string, token: string, body?: unknown): Promise<void> {
  const res = await fetch(\`\${kc}/admin\${path}\`, {
    method, headers: { authorization: \`Bearer \${token}\`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok && res.status !== 404) throw new Error(\`\${method} \${path}: \${res.status} \${await res.text()}\`);
}

/** A realm like a real deployment: the API client owns roles, the SPA-style test client puts the API in the audience. */
function realm(name: string) {
  const audience = { name: 'api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', config: { 'included.client.audience': API_CLIENT, 'access.token.claim': 'true', 'id.token.claim': 'false' } };
  const user = (username: string, extra: Record<string, unknown>) => ({
    username, enabled: true, emailVerified: true, email: \`\${username}@example.test\`, firstName: username, lastName: 'Test', requiredActions: [],
    credentials: [{ type: 'password', value: password, temporary: false }], ...extra,
  });
  return {
    realm: name, enabled: true, sslRequired: 'none', accessTokenLifespan: 300,
    roles: { realm: [{ name: 'ROLE_USER' }, { name: 'ROLE_ADMIN' }], client: { [API_CLIENT]: [{ name: 'ROLE_ADMIN' }] } },
    clients: [
      { clientId: API_CLIENT, enabled: true, publicClient: false, bearerOnly: true, standardFlowEnabled: false, directAccessGrantsEnabled: false },
      { clientId: TEST_CLIENT, enabled: true, publicClient: true, standardFlowEnabled: false, directAccessGrantsEnabled: true, protocolMappers: [audience] },
      { clientId: OTHER_CLIENT, enabled: true, publicClient: true, standardFlowEnabled: false, directAccessGrantsEnabled: true },
    ],
    users: [
      user('reader', { realmRoles: ['ROLE_USER'] }),
      user('editor', { realmRoles: ['ROLE_USER'], clientRoles: { [API_CLIENT]: ['ROLE_ADMIN'] } }),
    ],
  };
}

describe('Keycloak integration (real server)', { skip: kc ? false : 'set KEYCLOAK_TEST_URL to a disposable Keycloak' }, () => {
  const name = ${q(m.name + '-it-')} + randomUUID().slice(0, 8);
  const other = name + '-other';
  let t: TestApp;
  let adminToken = '';
  const signIn = async (realmName: string, username: string, clientId = TEST_CLIENT): Promise<string> => {
    const json = await form(\`\${kc}/realms/\${realmName}/protocol/openid-connect/token\`, { grant_type: 'password', client_id: clientId, username, password, scope: 'openid' });
    return String(json['access_token']);
  };
${shared ? `  /** Shared tenancy: Keycloak says who the user is; membership of the test tenant says what they may do there. */
  const member = async (token: string, roles: readonly string[]): Promise<string> => {
    const sub = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())['sub'] as string;
    await t.dataSource.query('INSERT INTO tenant_member (tenant_id, subject, roles) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, subject) DO UPDATE SET roles = EXCLUDED.roles', [t.tenantId, sub, roles]);
    return token;
  };
` : ''}
  before(async () => {
    const json = await form(\`\${kc}/realms/master/protocol/openid-connect/token\`, {
      grant_type: 'password', client_id: 'admin-cli',
      username: process.env['KEYCLOAK_TEST_ADMIN_USER'] ?? 'admin', password: process.env['KEYCLOAK_TEST_ADMIN_PASSWORD'] ?? 'admin',
    });
    adminToken = String(json['access_token']);
    await admin('POST', '/realms', adminToken, realm(name));
    await admin('POST', '/realms', adminToken, realm(other));
    const issuer = \`\${kc}/realms/\${name}\`;
    t = await startTestApp({ OIDC_ISSUER_URL: issuer, OIDC_JWKS_URL: \`\${issuer}/protocol/openid-connect/certs\`, OIDC_AUDIENCE: API_CLIENT, KEYCLOAK_CLIENT_ID: API_CLIENT });
    await t.reset();
  });
  after(async () => {
    await t?.close();
    if (adminToken) for (const r of [name, other]) await admin('DELETE', \`/realms/\${r}\`, adminToken);
  });

  it('accepts a Keycloak access token and maps realm roles (ROLE_USER can read, not write)', async () => {
    const token = ${shared ? "await member(await signIn(name, 'reader'), ['ROLE_USER'])" : "await signIn(name, 'reader')"};
    const list = await t.request('GET', ${q(base)}, { token });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const write = await t.request('POST', ${q(base)}, { token, body: await ${e.camel}Body(t.dataSource) });
    assert.equal(write.status, 403);
  });

  it(${q(shared ? 'takes write access from tenant membership, granted to a Keycloak subject' : 'maps client roles of the API client (resource_access) to API roles')}, async () => {
    const token = ${shared ? "await member(await signIn(name, 'editor'), ['ROLE_ADMIN'])" : "await signIn(name, 'editor')"};
    const created = await t.request('POST', ${q(base)}, { token, body: await ${e.camel}Body(t.dataSource) });
    assert.equal(created.status, 201, JSON.stringify(created.body));
  });

  it('refuses a token issued to another client (wrong audience)', async () => {
    // The reader holds no role of the API client, so Keycloak does not add the API to the audience by itself.
    const token = ${shared ? "await member(await signIn(name, 'reader', OTHER_CLIENT), ['ROLE_USER'])" : "await signIn(name, 'reader', OTHER_CLIENT)"};
    const aud = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString())['aud'] as unknown;
    assert.ok(!(Array.isArray(aud) ? aud : [aud]).includes(API_CLIENT), 'the probe token must not carry the API audience');
    assert.equal((await t.request('GET', ${q(base)}, { token })).status, 401);
  });

  it('refuses a token from another realm (wrong issuer and keys)', async () => {
    const token = ${shared ? "await member(await signIn(other, 'editor'), ['ROLE_ADMIN'])" : "await signIn(other, 'editor')"};
    assert.equal((await t.request('GET', ${q(base)}, { token })).status, 401);
  });

  it('refuses a Keycloak token whose payload was altered', async () => {
    const [h, p, s] = (await signIn(name, 'reader')).split('.');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    claims.realm_access = { roles: ['ROLE_ADMIN'] };
    const forged = [h, Buffer.from(JSON.stringify(claims)).toString('base64url'), s].join('.');
    assert.equal((await t.request('GET', ${q(base)}, { token: forged })).status, 401);
  });
});
`);
}
