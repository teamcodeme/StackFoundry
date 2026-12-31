/**
 * The managed gateway (ADR 0059): APIs, copies and clients made while the gateway runs. Each file here holds one runtime
 * module of apps/composer/src/management/, as plain Node ESM (no template literals, so it can live in String.raw).
 */
import { apisModule } from './apis.js';
import { blocksModule } from './blocks.js';
import { clientsModule } from './clients.js';
import { consoleModule } from './console.js';
import { copiesModule } from './copies.js';
import { definitionsModule } from './definitions.js';
import { discoveryModule } from './discovery.js';
import { entryModule } from './entry.js';
import { httpModule } from './http.js';
import { keycloakModule } from './keycloak.js';
import { liveModule } from './live.js';
import { migrateModule } from './migrate.js';
import { plansModule } from './plans.js';
import { routerModule } from './router.js';
import { servicesModule } from './services.js';
import { storeModule } from './store.js';
import { usageModule } from './usage.js';

export type { GatewayCatalog } from './definitions.js';
export { DISCOVERY_ENVIRONMENT, DISCOVERY_LABEL } from './discovery.js';
export { GATEWAY_ADMIN_ROLE } from './http.js';
export * from './compose.js';
export { storeBackupCron, storeRecoveryFiles } from './recovery.js';
export { managementTest } from './test.js';

const MODULES: Readonly<Record<string, () => string>> = {
  index: entryModule, http: httpModule, live: liveModule, router: routerModule, definitions: definitionsModule, copies: copiesModule,
  discovery: discoveryModule, services: servicesModule,
  apis: apisModule, clients: clientsModule, blocks: blocksModule, plans: plansModule, usage: usageModule, console: consoleModule, store: storeModule, keycloak: keycloakModule, migrate: migrateModule,
};

/** Paths under apps/composer/. */
export const MANAGEMENT_MODULES = Object.keys(MODULES).map(name => `src/management/${name}.generated.mjs`);

export const managementModules = (): { path: string; content: string }[] =>
  Object.entries(MODULES).map(([name, content]) => ({ path: `src/management/${name}.generated.mjs`, content: content() }));
