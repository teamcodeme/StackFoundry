/**
 * Keycloak realm import for gateway topologies (P5, ADR 0046 build 2). One realm per topology (the project name), with:
 * - a client per service, `<service>-api`, that only names the audience its tokens must carry (no login flow);
 * - a confidential client per service that calls others, `<service>-service`, with the client-credentials grant only,
 *   an audience mapper per service it calls, and a service account that holds only the `service:<entity>:read` roles
 *   its reference checks need;
 * - every role the services' access policies name.
 * Client secrets are never written: they are placeholders that Keycloak fills from its environment at import.
 */
import { GATEWAY_ADMIN_ROLE } from '../composer/management/index.js';
import { file } from '../nest/shared/code.js';

export interface RealmServiceModel {
  /** Service name, e.g. catalog. */
  readonly name: string;
  /** Roles the service's policies name (ROLE_USER, ROLE_ADMIN, service:<entity>:read, custom roles). */
  readonly roles: readonly string[];
  /** Services this one reads with its own account, and the roles it holds there. */
  readonly calls: readonly { readonly service: string; readonly roles: readonly string[] }[];
}

export interface RealmModel {
  readonly realm: string;
  readonly services: readonly RealmServiceModel[];
  /** How a service's code works with its own account, in its language. */
  readonly ownAccount: string;
  /** Composed APIs (build 3): the composer-api audience client and an api:<name> role per API. */
  readonly composer?: {
    readonly roles: readonly string[];
    /** The composer's own account (build 4): the read roles its service steps need, per service. */
    readonly account?: readonly { readonly service: string; readonly role: string }[] | undefined;
    /** Machine clients granted composed APIs (client credentials). */
    readonly clients?: readonly { readonly clientId: string; readonly roles: readonly string[] }[] | undefined;
    /** gateway.management (ADR 0059): the admin role and the account that makes API clients. */
    readonly management?: boolean | undefined;
    /** gateway.discover (ADR 0068): the account for services of other projects. */
    readonly discovery?: boolean | undefined;
  } | undefined;
}

/** <SERVICE>_SERVICE_CLIENT_SECRET: the secret of a service's own client, in Keycloak's and the service's environment. */
export const serviceSecretVariable = (service: string): string => `${service.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_SERVICE_CLIENT_SECRET`;
export const serviceClientId = (service: string): string => `${service}-service`;

/** <CLIENT>_CLIENT_SECRET: the secret of an API client, in Keycloak's environment at import. */
export const clientSecretVariable = (clientId: string): string => `${clientId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_CLIENT_SECRET`;

/** The composer's account for Keycloak's admin API: it may manage clients, not users, roles of the realm or its keys. */
export const GATEWAY_ADMIN_CLIENT = 'composer-admin';
/** The admin screen's client (ADR 0062): people sign in with it, so it has no secret. */
export const GATEWAY_CONSOLE_CLIENT = 'gateway-console';
const GATEWAY_ADMIN_SECRET = 'COMPOSER_ADMIN_CLIENT_SECRET';
/** Reads services of other projects (ADR 0068). It starts with no right at all: each project gives its own. */
export const GATEWAY_DISCOVERY_CLIENT = 'composer-discovery';
const REALM_MANAGEMENT = 'realm-management';
const GATEWAY_ADMIN_RIGHTS = ['manage-clients'];

const audience = (client: string) => ({
  name: `audience ${client}`,
  protocol: 'openid-connect',
  protocolMapper: 'oidc-audience-mapper',
  consentRequired: false,
  config: { 'included.client.audience': client, 'access.token.claim': 'true', 'id.token.claim': 'false', 'introspection.token.claim': 'true' },
});

/** Machine accounts besides the services: the composer's own and the API clients (client credentials). */
function machineAccounts(r: RealmModel): { clientId: string; name: string; description: string; secretVariable: string; audiences: string[]; roles: string[] }[] {
  const out: { clientId: string; name: string; description: string; secretVariable: string; audiences: string[]; roles: string[] }[] = [];
  const account = r.composer?.account ?? [];
  if (account.length) out.push({
    clientId: 'composer-service', name: 'composer service account',
    description: 'The composer\'s own account for open APIs and as: service steps (ADR 0046).',
    secretVariable: serviceSecretVariable('composer'),
    audiences: [...new Set(account.map(a => `${a.service}-api`))].sort(),
    roles: [...new Set(account.map(a => a.role))].sort(),
  });
  for (const c of r.composer?.clients ?? []) out.push({
    clientId: c.clientId, name: `${c.clientId} (API client)`,
    description: `A machine client of the composed APIs: ${c.roles.join(', ')} (ADR 0046).`,
    secretVariable: clientSecretVariable(c.clientId),
    audiences: ['composer-api'],
    roles: [...c.roles],
  });
  return out;
}

/** Services that call others with their own account. */
export const callingServices = (r: RealmModel): RealmServiceModel[] => r.services.filter(s => s.calls.length > 0);

const noLogin = {
  enabled: true,
  protocol: 'openid-connect',
  publicClient: false,
  standardFlowEnabled: false,
  implicitFlowEnabled: false,
  directAccessGrantsEnabled: false,
  frontchannelLogout: false,
};

/** infrastructure/keycloak/realm.generated.json */
export function realmImport(r: RealmModel): string {
  const roles = [...new Set([...r.services.flatMap(s => s.roles), ...(r.composer?.roles ?? []), ...(r.composer?.management ? [GATEWAY_ADMIN_ROLE] : [])])].sort();
  const realm = {
    realm: r.realm,
    enabled: true,
    sslRequired: 'external',
    registrationAllowed: false,
    loginWithEmailAllowed: true,
    duplicateEmailsAllowed: false,
    resetPasswordAllowed: true,
    bruteForceProtected: true,
    permanentLockout: false,
    failureFactor: 5,
    accessTokenLifespan: 300,
    ssoSessionIdleTimeout: 1800,
    ssoSessionMaxLifespan: 36000,
    revokeRefreshToken: true,
    passwordPolicy: 'length(12) and notUsername and notEmail and passwordHistory(5)',
    roles: { realm: roles.map(name => ({ name, description: name.startsWith('service:') ? 'Service accounts only: read access for another service (ADR 0046).' : name === GATEWAY_ADMIN_ROLE ? 'Manages the gateway: APIs, clients and blocks (ADR 0059). Give it to few people.' : name.startsWith('api:') ? 'Calls the composed API ' + name.slice(4) + ' (ADR 0046).' : 'From the services\' access policies (ADR 0021).' })) },
    clients: [
      ...r.services.map(s => ({
        clientId: `${s.name}-api`,
        name: `${s.name} API (audience)`,
        description: `Tokens for the ${s.name} service carry this audience. No one signs in with this client.`,
        ...noLogin,
        serviceAccountsEnabled: false,
      })),
      ...(r.composer ? [{
        clientId: 'composer-api',
        name: 'Composed APIs (audience)',
        description: 'Tokens for /api/compose carry this audience. No one signs in with this client.',
        ...noLogin,
        serviceAccountsEnabled: false,
      }] : []),
      ...callingServices(r).map(s => ({
        clientId: serviceClientId(s.name),
        name: `${s.name} service account`,
        description: `The ${s.name} service's own account (client credentials) for calls no user is waiting on.`,
        ...noLogin,
        serviceAccountsEnabled: true,
        clientAuthenticatorType: 'client-secret',
        secret: `\${${serviceSecretVariable(s.name)}}`,
        fullScopeAllowed: false,
        protocolMappers: s.calls.map(c => audience(`${c.service}-api`)),
      })),
      ...machineAccounts(r).map(a => ({
        clientId: a.clientId,
        name: a.name,
        description: a.description,
        ...noLogin,
        serviceAccountsEnabled: true,
        clientAuthenticatorType: 'client-secret',
        secret: `\${${a.secretVariable}}`,
        fullScopeAllowed: false,
        protocolMappers: a.audiences.map(audience),
      })),
      ...(r.composer?.management ? [{
        clientId: GATEWAY_ADMIN_CLIENT,
        name: 'Gateway management account',
        description: 'The composer makes and changes API clients with this account (ADR 0059).',
        ...noLogin,
        serviceAccountsEnabled: true,
        clientAuthenticatorType: 'client-secret',
        secret: `\${${GATEWAY_ADMIN_SECRET}}`,
        fullScopeAllowed: false,
      }, {
        clientId: GATEWAY_CONSOLE_CLIENT,
        name: 'Gateway admin screen',
        description: 'People with the role gateway:admin sign in to /gateway/ with this client (ADR 0062).',
        ...noLogin,
        publicClient: true,
        standardFlowEnabled: true,
        serviceAccountsEnabled: false,
        fullScopeAllowed: false,
        redirectUris: ['${GATEWAY_PUBLIC_URL:http://localhost:8080}/gateway/'],
        webOrigins: ['${GATEWAY_PUBLIC_URL:http://localhost:8080}'],
        attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': '+' },
        protocolMappers: [audience('composer-api')],
      }] : []),
      ...(r.composer?.discovery ? [{
        clientId: GATEWAY_DISCOVERY_CLIENT,
        name: 'Gateway account for other projects',
        description: 'The composer reads connected services of other projects with this account (ADR 0068). It may read nothing until such a project allows it.',
        ...noLogin,
        serviceAccountsEnabled: true,
        clientAuthenticatorType: 'client-secret',
        secret: '${COMPOSER_DISCOVERY_CLIENT_SECRET}',
        fullScopeAllowed: false,
      }] : []),
    ],
    // fullScopeAllowed is off: a service token carries only the roles mapped here.
    scopeMappings: [
      ...callingServices(r).map(s => ({ client: serviceClientId(s.name), roles: [...new Set(s.calls.flatMap(c => c.roles))].sort() })),
      ...machineAccounts(r).map(a => ({ client: a.clientId, roles: a.roles })),
      ...(r.composer?.management ? [{ client: GATEWAY_CONSOLE_CLIENT, roles: [GATEWAY_ADMIN_ROLE] }] : []),
    ],
    ...(r.composer?.management ? { clientScopeMappings: { [REALM_MANAGEMENT]: [{ client: GATEWAY_ADMIN_CLIENT, roles: GATEWAY_ADMIN_RIGHTS }] } } : {}),
    users: [
      ...callingServices(r).map(s => ({
        username: `service-account-${serviceClientId(s.name)}`,
        enabled: true,
        serviceAccountClientId: serviceClientId(s.name),
        realmRoles: [...new Set(s.calls.flatMap(c => c.roles))].sort(),
      })),
      ...machineAccounts(r).map(a => ({ username: `service-account-${a.clientId}`, enabled: true, serviceAccountClientId: a.clientId, realmRoles: a.roles })),
      ...(r.composer?.management ? [{ username: `service-account-${GATEWAY_ADMIN_CLIENT}`, enabled: true, serviceAccountClientId: GATEWAY_ADMIN_CLIENT, clientRoles: { [REALM_MANAGEMENT]: GATEWAY_ADMIN_RIGHTS } }] : []),
    ],
  };
  return file(JSON.stringify(realm, null, 2));
}

/** The realm section of docs/topology.generated.md. */
export function realmDoc(r: RealmModel): string[] {
  const callers = callingServices(r);
  const machines = machineAccounts(r);
  return [
    '## Keycloak realm',
    '',
    `\`infrastructure/keycloak/realm.generated.json\` is the \`${r.realm}\` realm: a \`<service>-api\` audience client per service, every role the access policies name${callers.length ? ', and a service account per service that calls others' : ''}. Import it once (\`kc.sh start --import-realm\` with the file in \`/opt/keycloak/data/import/\`); after that, manage the realm in Keycloak.`,
    ...(callers.length ? [
      '',
      '| Service account | Calls | Roles |',
      '|---|---|---|',
      ...callers.map(s => `| \`${serviceClientId(s.name)}\` | ${s.calls.map(c => c.service).join(', ')} | ${[...new Set(s.calls.flatMap(c => c.roles))].sort().map(x => `\`${x}\``).join(', ')} |`),
      '',
      `Client secrets are not in the file. Keycloak reads them from its environment at import (${callers.map(s => `\`${serviceSecretVariable(s.name)}\``).join(', ')}), and each service reads its own as \`SERVICE_CLIENT_SECRET\`. Use 32 or more random characters (\`openssl rand -base64 32\`). To rotate one: regenerate the secret on the client in Keycloak, update the service's secret, restart the service.`,
      '',
      `A service uses its own account only inside \`${r.ownAccount}\` (event handlers, sagas, jobs). Requests from users always forward the caller's token, so a user can never read more through a service than they could directly.`,
    ] : []),
    ...(machines.length ? [
      '',
      '| Machine client | Audience | Roles | Secret (Keycloak environment) |',
      '|---|---|---|---|',
      ...machines.map(a => `| \`${a.clientId}\` | ${a.audiences.join(', ')} | ${a.roles.map(x => `\`${x}\``).join(', ')} | \`${a.secretVariable}\` |`),
    ] : []),
    ...(r.composer?.management ? [
      '',
      `The managed gateway (ADR 0059) adds the realm role \`${GATEWAY_ADMIN_ROLE}\` (give it to the people who manage APIs) and the client \`${GATEWAY_ADMIN_CLIENT}\` (secret \`${GATEWAY_ADMIN_SECRET}\`). That account holds only the \`${REALM_MANAGEMENT}\` role \`manage-clients\`. Clients made with the gateway carry the attribute \`stackfoundry.managed=true\`; it changes no others.`,
      '',
      `People sign in to the admin screen at \`/gateway/\` with the client \`${GATEWAY_CONSOLE_CLIENT}\` (code flow with PKCE, no secret). Set \`GATEWAY_PUBLIC_URL\` in Keycloak's environment at import to the gateway's address, such as \`https://api.example.com\`; without it, only \`http://localhost:8080\` works. A realm that was imported before keeps its clients: add this one by hand from \`realm.generated.json\`.`,
    ] : []),
    ...(r.composer?.discovery ? [
      '',
      `The gateway reads connected services of other projects (ADR 0068) with the client \`${GATEWAY_DISCOVERY_CLIENT}\` (secret \`COMPOSER_DISCOVERY_CLIENT_SECRET\`). It has no role until such a project gives it some with its \`infrastructure/keycloak/allow-gateway.generated.sh\`. Each service is a client scope of its own, so a token for one service is refused by every other one.`,
    ] : []),
  ];
}
