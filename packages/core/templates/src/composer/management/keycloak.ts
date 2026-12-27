import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/keycloak.generated.mjs */
export const keycloakModule = (): string => GENERATED_JS + String.raw`// Keycloak clients of the gateway's APIs (ADR 0059), through the admin REST API with the composer-admin service account
// (realm-management: manage-clients only). It never touches a client without the attribute stackfoundry.managed.
// An API assignment is a hardcoded-role mapper on the client, so no right over users or realm roles is needed.
export class KeycloakError extends Error {
  constructor(status, detail) { super(detail); this.status = status; }
}

const MANAGED = 'stackfoundry.managed';
const MAPPER = 'api ';

export function createKeycloak(config, audience) {
  let cached;

  async function send(url, init) {
    try {
      return await fetch(url, Object.assign({ redirect: 'error', signal: AbortSignal.timeout(8000) }, init));
    } catch {
      throw new KeycloakError(503, 'Keycloak is unavailable.');
    }
  }

  async function token(fresh) {
    if (!fresh && cached && Date.now() < cached.expiresAt - 10000) return cached.token;
    if (!config.clientSecret) throw new KeycloakError(503, 'COMPOSER_ADMIN_CLIENT_SECRET is not set: clients cannot be managed.');
    const basic = Buffer.from(encodeURIComponent(config.clientId) + ':' + encodeURIComponent(config.clientSecret)).toString('base64');
    const res = await send(config.tokenUrl, { method: 'POST', headers: { authorization: 'Basic ' + basic, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: 'grant_type=client_credentials' });
    const body = await res.json().catch(() => undefined);
    if (!res.ok || !body || typeof body.access_token !== 'string') throw new KeycloakError(503, 'Keycloak refused the composer-admin account.');
    cached = { token: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 60) * 1000 };
    return cached.token;
  }

  /** One admin call. ok: the statuses that are answers; anything else is an error. Answers { status, body }. */
  async function admin(method, path, body, ok = []) {
    for (let attempt = 0; ; attempt++) {
      const headers = { authorization: 'Bearer ' + await token(attempt > 0), accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await send(config.adminUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (res.status === 401 && attempt === 0) { await res.body?.cancel(); continue; }
      const text = await res.text();
      let parsed;
      try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
      if (res.ok || ok.includes(res.status)) return { status: res.status, body: parsed };
      if (res.status === 403) throw new KeycloakError(503, 'The composer-admin account may not manage clients: give it the realm-management role manage-clients.');
      throw new KeycloakError(503, 'Keycloak answered ' + res.status + '.');
    }
  }

  async function find(clientId) {
    const { body } = await admin('GET', '/clients?clientId=' + encodeURIComponent(clientId));
    return Array.isArray(body) ? body.find(c => c.clientId === clientId) : undefined;
  }

  async function managed(clientId) {
    const c = await find(clientId);
    if (!c) throw new KeycloakError(404, 'Keycloak has no client ' + clientId + '.');
    if (!c.attributes || c.attributes[MANAGED] !== 'true') throw new KeycloakError(409, 'The Keycloak client ' + clientId + ' was not made here, so it is managed in Keycloak only.');
    return c;
  }

  const roleMapper = api => ({
    name: MAPPER + api, protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-role-mapper', consentRequired: false,
    config: { role: audience + '.api:' + api },
  });

  let audienceClient;
  async function apiClient() {
    if (audienceClient) return audienceClient;
    const c = await find(audience);
    if (!c) throw new KeycloakError(503, 'The realm has no client ' + audience + ': import infrastructure/keycloak/realm.generated.json.');
    audienceClient = c.id;
    return audienceClient;
  }

  return {
    /** The role people get for an API (client role api:<name> of the audience client). */
    async ensureRole(api) {
      await admin('POST', '/clients/' + await apiClient() + '/roles', { name: 'api:' + api, description: 'Calls the API ' + api + ' of the gateway (ADR 0059).' }, [409]);
    },
    async deleteRole(api) {
      await admin('DELETE', '/clients/' + await apiClient() + '/roles/' + encodeURIComponent('api:' + api), undefined, [404]);
    },
    /** A confidential client with the client-credentials grant only. Keycloak makes and keeps its secret. */
    async createClient(clientId, name) {
      const made = await admin('POST', '/clients', {
        clientId, name, description: 'An API client made with the gateway management API (ADR 0059).', enabled: true, protocol: 'openid-connect',
        publicClient: false, clientAuthenticatorType: 'client-secret', serviceAccountsEnabled: true, standardFlowEnabled: false, implicitFlowEnabled: false,
        directAccessGrantsEnabled: false, frontchannelLogout: false, fullScopeAllowed: false, redirectUris: [], webOrigins: [], attributes: { [MANAGED]: 'true' },
        protocolMappers: [{ name: 'audience ' + audience, protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', consentRequired: false, config: { 'included.client.audience': audience, 'access.token.claim': 'true', 'id.token.claim': 'false', 'introspection.token.claim': 'true' } }],
      }, [409]);
      if (made.status === 409) throw new KeycloakError(409, 'Keycloak already has a client ' + clientId + '.');
    },
    async secret(clientId) {
      const c = await managed(clientId);
      return (await admin('GET', '/clients/' + c.id + '/client-secret')).body.value;
    },
    async rotateSecret(clientId) {
      const c = await managed(clientId);
      return (await admin('POST', '/clients/' + c.id + '/client-secret')).body.value;
    },
    /** Makes the client's API roles exactly these. */
    async assign(clientId, apis) {
      const c = await managed(clientId);
      const current = (c.protocolMappers || []).filter(m => m.protocolMapper === 'oidc-hardcoded-role-mapper' && m.name.startsWith(MAPPER));
      const wanted = new Set(apis);
      for (const m of current) if (!wanted.has(m.name.slice(MAPPER.length))) await admin('DELETE', '/clients/' + c.id + '/protocol-mappers/models/' + m.id, undefined, [404]);
      for (const api of wanted) if (!current.some(m => m.name === MAPPER + api)) await admin('POST', '/clients/' + c.id + '/protocol-mappers/models', roleMapper(api), [409]);
    },
    async deleteClient(clientId) {
      const c = await find(clientId);
      if (!c) return;
      if (!c.attributes || c.attributes[MANAGED] !== 'true') throw new KeycloakError(409, 'The Keycloak client ' + clientId + ' was not made here, so it is managed in Keycloak only.');
      await admin('DELETE', '/clients/' + c.id, undefined, [404]);
    },
  };
}
`;
