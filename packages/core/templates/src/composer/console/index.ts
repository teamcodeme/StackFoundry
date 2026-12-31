/**
 * The admin screen of the managed gateway (ADR 0062): static files the composer serves below /gateway/. Plain modules
 * without a build step or a dependency, like the composer itself.
 */
import { apiModule, domModule, mainModule, sessionModule } from './core.js';
import { modelModule } from './model.js';
import { pageCss, pageHtml } from './page.js';
import { apisView } from './views/apis.js';
import { clientsView } from './views/clients.js';
import { blocksView, historyView, plansView, usageView } from './views/control.js';
import { servicesView } from './views/services.js';
import { composeView, copyView, partsView } from './views/editors.js';

const SCRIPTS: Readonly<Record<string, () => string>> = {
  main: mainModule, session: sessionModule, api: apiModule, dom: domModule, model: modelModule, parts: partsView,
  apis: apisView, copy: copyView, compose: composeView, clients: clientsView, services: servicesView, plans: plansView, blocks: blocksView, usage: usageView, history: historyView,
};

/** Paths under apps/composer/. */
export const consoleFiles = (title: string): { path: string; content: string }[] => [
  { path: 'src/console/index.generated.html', content: pageHtml(title) },
  { path: 'src/console/style.generated.css', content: pageCss() },
  ...Object.entries(SCRIPTS).map(([name, content]) => ({ path: `src/console/${name}.generated.mjs`, content: content() })),
];
