import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/index.generated.mjs: wires the managed gateway into the composer's server. */
export const entryModule = (): string => GENERATED_JS + String.raw`// The managed gateway (ADR 0059): serves the APIs made at runtime next to the generated ones, and /api/gateway/* to manage them.
import { readFileSync } from 'node:fs';
import { apiRoutes } from './apis.generated.mjs';
import { blockRoutes } from './blocks.generated.mjs';
import { clientRoutes } from './clients.generated.mjs';
import { register } from './http.generated.mjs';
import { serveConsole } from './console.generated.mjs';
import { createKeycloak } from './keycloak.generated.mjs';
import { createLive } from './live.generated.mjs';
import { planRoutes } from './plans.generated.mjs';
import { createStore } from './store.generated.mjs';
import { createUsage } from './usage.generated.mjs';

export function loadCatalog() {
  return JSON.parse(readFileSync(new URL('../catalog.generated.json', import.meta.url), 'utf8'));
}

/** server: { app, config, compositions, verify, unauthorized, problem, serve, serviceToken }. Returns what serve asks on every call. */
export async function manage(server) {
  const { app, config, compositions, problem, serve, serviceToken } = server;
  const { database, keycloak: keycloakConfig, pollMs, syncMs, keepDays } = config.gateway;
  const log = app.log;
  const catalog = loadCatalog();
  const store = createStore(database, log);
  const keycloak = createKeycloak(keycloakConfig, config.clientId);
  const live = await createLive({ store, catalog, compositions, pollMs, log });
  const usage = createUsage({ store, syncMs, keepDays, log });
  await usage.sync();
  app.addHook('onClose', async () => { await usage.close(); await live.close(); await store.close(); });

  async function dynamic(req, reply) {
    if (!live.ready()) { reply.header('retry-after', '5'); return problem(reply, 503, 'Service Unavailable', 'The gateway definitions are not loaded yet.', req.id); }
    const hit = live.find(req.raw.url.split('?')[0]);
    return hit ? serve(hit.api, hit.params, req, reply) : problem(reply, 404, 'Not Found', 'No composed API at this path.', req.id);
  }
  app.get('/api/compose/*', dynamic);
  app.get('/open/*', dynamic);

  if (config.gateway.console) serveConsole(app, { issuer: config.issuer, consoleClientId: config.gateway.consoleClientId });

  const preview = (api, requestId) => ({ upstreams: config.upstreams, serviceToken, requestId, deadline: Date.now() + api.timeoutMs, stepTimeoutMs: config.stepTimeoutMs });
  register(Object.assign({ changed: live.refresh }, server), [].concat(
    apiRoutes({ store, catalog, compositions, keycloak, preview }),
    clientRoutes({ store, compositions, keycloak, tokenUrl: keycloakConfig.tokenUrl, refresh: live.refresh, used: usage.used, log }),
    blockRoutes({ store }),
    planRoutes({ store, keepDays, sync: usage.sync }),
  ));
  return {
    isBlocked: live.isBlocked,
    mayCall: live.mayCall,
    successorUrl: live.successorUrl,
    record: usage.record,
    /** The plan of the calling client, if it has one, and whether this call still fits it. */
    planOf: live.planOf,
    take: (claims, plan) => usage.take(claims.azp, plan),
  };
}
`;
