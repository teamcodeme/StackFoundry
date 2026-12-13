import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { isFrontendPath } from '@teamcodeme/stackfoundry-generator-core';
import { plannedLayout } from '@teamcodeme/stackfoundry-generator-nest';
import { angular, nextjs, react, type nest } from '@teamcodeme/stackfoundry-templates';
import { deriveWebDependencies } from './dependencies.js';

type ProjectModel = nest.ProjectModel;
type Rendered = Omit<GeneratedFile, 'ownership'>;

type Target = 'react' | 'nextjs';

function renderSources(m: ProjectModel, target: Target): Rendered[] {
  const t = react;
  const n = nextjs;
  const next = target === 'nextjs';
  // Framework-free pieces are shared with the Angular target: runtime config, navigation entries, models, constants,
  // mappers, the serving layer (nginx, CSP, runtime config) and the browser E2E suite.
  const a = angular;
  const out: Rendered[] = [];
  const put = (path: string, content: string, executable = false) => out.push({ path, content, ...(executable ? { executable } : {}) });
  const web = 'apps/web/';
  const src = 'apps/web/src/';
  const shared = m.tenancy.mode === 'shared';
  t.useReactProject(m);

  if (next) {
    // Tooling, the standalone server image and the App Router route files
    put(web + 'next.config.generated.ts', n.nextConfigGenerated(m));
    put(web + 'next.config.ts', n.nextConfigCustom());
    put(web + 'tsconfig.generated.json', n.nextTsconfigGenerated(m));
    put(web + 'tsconfig.json', n.nextTsconfigCustom());
    put(web + 'vitest.config.generated.ts', n.nextVitestConfig(m));
    put(web + 'Dockerfile.generated', n.nextDockerfile(m));
    put(web + 'Dockerfile.generated.dockerignore', n.nextDockerignore());
    put(web + 'public/.gitkeep', '');
    put(src + 'proxy.ts', n.proxyTs());
    put(src + 'core/security/proxy.generated.ts', n.proxyGenerated(m));
    put(src + 'core/security/proxy.generated.spec.ts', n.proxySpec(m));
    put(src + 'core/config/runtime-config-route.generated.ts', n.runtimeConfigRoute(m));
    put(src + 'core/config/start-gate.generated.tsx', n.startGate());
    put(src + 'core/auth/auth-gate.generated.tsx', n.authGate(m));
    put(src + 'styles.css', t.stylesCss());
    put(src + 'app/layout.tsx', n.rootLayout(m));
    put(src + 'app/not-found.tsx', n.notFoundRoute());
    put(src + 'app/healthz/route.ts', n.healthzRoute());
    put(src + 'app/runtime-config.json/route.ts', n.runtimeConfigJsonRoute());
    put(src + 'app/login/page.tsx', n.loginRoute());
    if (m.auth.mode !== 'jwt') put(src + 'app/auth/callback/page.tsx', n.callbackRoute());
    put(src + 'app/(app)/layout.tsx', n.appLayout());
    put(src + 'app/(app)/page.tsx', n.homeRoute());
    put(src + 'app/(app)/error.tsx', n.errorRoute());
  } else {
    // Tooling, serving and runtime config
    put(web + 'index.html', t.indexHtml(m));
    put(web + 'vite.config.generated.ts', t.viteConfigGenerated(m));
    put(web + 'vite.config.ts', t.viteConfigCustom());
    put(web + 'tsconfig.generated.json', t.webTsconfigGenerated(m));
    put(web + 'tsconfig.json', t.webTsconfigCustom());
    put(web + 'Dockerfile.generated', a.webDockerfile(m));
    put(web + 'Dockerfile.generated.dockerignore', a.webDockerignore());
    put(web + 'nginx/default.generated.conf.template', a.nginxTemplate());
    put(web + 'nginx/security-headers.generated.conf', a.securityHeaders());
    put(web + 'nginx/runtime-config.generated.sh', a.runtimeConfigScript(m), true);
    put(web + 'public/runtime-config.json', a.runtimeConfigJson(m));

    // Application shell
    put(src + 'main.tsx', t.mainTsx());
    put(src + 'styles.css', t.stylesCss());
    put(src + 'app/app.tsx', t.appTsx());
    put(src + 'app/router.generated.tsx', t.routerGenerated());
    put(src + 'app/routes.tsx', t.routesTsx());
    put(src + 'app/routes.generated.tsx', t.routesGenerated(m));
    put(src + 'core/auth/require-auth.generated.ts', t.requireAuthFile(m));
  }
  put(src + 'styles/theme.generated.css', t.themeCss());
  put(src + 'core/config/runtime-config.generated.ts', a.runtimeConfig(m));
  put(src + 'core/state/store.generated.ts', t.storeFile());
  put(src + 'core/navigation/navigator.generated.ts', t.navigatorFile());
  put(src + 'core/navigation/navigator.generated.spec.ts', t.navigatorSpec());
  put(src + 'core/navigation/router.generated.tsx', t.routerAdapterFile(target));
  put(src + 'core/api/api.generated.ts', t.apiFile(m));
  put(src + 'core/auth/auth-client.generated.ts', t.authClient(m));
  put(src + 'core/auth/can.generated.tsx', t.canTsx());
  put(src + 'core/auth/login-page.generated.tsx', t.loginPage(m));
  put(src + 'core/account/account-store.generated.ts', t.accountStore(m));
  if (shared) {
    put(src + 'core/tenancy/tenant-store.generated.ts', t.tenantStore(m));
    put(src + 'core/tenancy/tenant-switcher.generated.tsx', t.tenantSwitcher());
  }
  put(src + 'layout/shell.generated.tsx', t.shellTsx(m));
  put(src + 'layout/navigation.generated.ts', a.navigation(m));
  // src/pages/ is the Pages Router in Next.js, so that target keeps these screens in src/views/.
  const views = src + (next ? 'views/' : 'pages/');
  put(views + 'home.generated.tsx', t.homeTsx());
  put(views + 'not-found.generated.tsx', t.notFoundTsx());
  put(views + 'route-error.generated.tsx', next ? n.routeErrorNext(m) : t.routeErrorTsx(m));
  put(src + 'shared/base/list-query.generated.ts', t.listQueryFile(m));
  put(src + 'shared/base/list-query.generated.spec.ts', t.listQuerySpec(m));
  put(src + 'shared/base/rules.generated.ts', t.rulesFile());
  put(src + 'shared/base/format.generated.ts', t.formatFile());
  put(src + 'shared/base/use-async.generated.ts', t.useAsyncFile());
  put(src + 'shared/base/use-title.generated.ts', t.useTitleFile(m));
  put(src + 'shared/ui/confirm-dialog.generated.tsx', t.confirmDialogTsx());
  put(src + 'shared/ui/field.generated.tsx', t.fieldTsx());
  put(src + 'shared/ui/pager.generated.tsx', t.pagerTsx());
  put(src + 'shared/.gitkeep', '');

  // Entities: features/<domain>/entities/<entity>/ (CRUDForge structure)
  for (const e of m.entities) {
    const d = t.featureDir(m, e);
    const k = e.kebab;
    put(`${d}models/${k}.model.generated.ts`, a.modelFile(e, m));
    put(`${d}constants/${k}.constants.generated.ts`, a.constantsFile(e, m));
    put(`${d}services/${k}.api.generated.ts`, t.entityApiFile(e));
    put(`${d}validators/${k}.schema.generated.ts`, t.validatorsFile(e));
    put(`${d}mappers/${k}.mapper.generated.ts`, a.mapperFile(e));
    put(`${d}hooks/use-${k}.generated.ts`, t.hooksFile(e, m));
    if (next) {
      put(`${d}routing/${k}.routes.generated.ts`, n.entityPagesFile(e));
      const pages = n.entityRoutes(m, e);
      const at = `${src}app/(app)/${e.resource}/`;
      put(at + 'page.tsx', pages.list);
      put(at + 'new/page.tsx', pages.new);
      put(at + '[id]/page.tsx', pages.detail);
      put(at + '[id]/edit/page.tsx', pages.edit);
    } else {
      put(`${d}routing/${k}.routes.generated.tsx`, t.routesFile(e));
    }
    put(`${d}custom/${k}-extensions.tsx`, a.extensionsFile(e));
    put(`${d}testing/${k}.generated.spec.tsx`, t.specFile(e));
    const c = (group: string, role: string, content: string) => put(`${d}components/${group}/${k}-${role}.generated.tsx`, content);
    c('presentation/list', 'list', t.listTsx(e, m));
    c('presentation/detail', 'detail', t.detailTsx(e, m));
    c('presentation/card', 'card', t.cardTsx(e));
    c('forms/form', 'form', t.formTsx(e, m));
    c('forms/form-page', 'form-page', t.formPageTsx(e, m));
    c('interaction/actions', 'actions', t.actionsTsx(e, m));
    c('interaction/filter', 'filter', t.filterTsx(e, m));
  }

  // Browser end-to-end tests: the same suite as the Angular target.
  const e2e = 'tests/generated/e2e/';
  put(e2e + 'playwright.config.ts', a.playwrightConfig());
  put(e2e + 'global-setup.generated.ts', a.e2eGlobalSetup(m));
  put(e2e + 'support.generated.ts', a.e2eSupport(m));
  put(e2e + 'auth.e2e.spec.ts', a.authE2e(m));
  put(e2e + 'security.e2e.spec.ts', a.securityE2e(m));
  put(e2e + 'entities.e2e.spec.ts', a.entitiesE2e(m));
  return out;
}

function checked(m: ProjectModel, target: Target): GeneratedFile[] {
  const sources = renderSources(m, target);
  const manifest = target === 'nextjs' ? nextjs.nextPackageJson(m, deriveWebDependencies(sources, target)) : react.webPackageJson(m, deriveWebDependencies(sources, target));
  const rendered: Rendered[] = [{ path: 'apps/web/package.json', content: manifest }, ...sources];
  const plan = plannedLayout(m).filter(p => isFrontendPath(p.path));
  const exact = new Map(plan.filter(p => !p.path.endsWith('/')).map(p => [p.path, p.ownership]));
  const trees = plan.filter(p => p.path.endsWith('/'));
  const files: GeneratedFile[] = [];
  const unplanned: string[] = [];
  for (const r of rendered) {
    const ownership = exact.get(r.path) ?? trees.find(t => r.path.startsWith(t.path))?.ownership;
    if (!ownership || ownership === 'external-provider') { unplanned.push(r.path); continue; }
    files.push({ ...r, ownership });
  }
  if (unplanned.length) throw new Error(`${target} renderer produced paths the layout does not plan: ${unplanned.join(', ')}`);
  const written = new Set(rendered.map(r => r.path));
  const missing = [...exact.keys()].filter(p => !written.has(p));
  if (missing.length) throw new Error(`layout plans web files the ${target} renderer did not produce: ${missing.join(', ')}`);
  return files;
}

/**
 * Render apps/web/ and tests/generated/e2e/ for a full-stack React (Vite) project. Like the other renderers, every
 * path is checked against the layout planners (ADR 0014) and gets the ownership they plan.
 */
export function renderReactApp(m: ProjectModel): GeneratedFile[] {
  if (!m.frontend || m.frontend.framework !== 'react') throw new Error('renderReactApp needs a full-stack React model');
  return checked(m, 'react');
}

/**
 * Render apps/web/ and tests/generated/e2e/ for a full-stack Next.js project (ADR 0020): the React screens on the App
 * Router, served by the standalone Next.js server with the same CSP, headers and same-origin /api as the nginx targets.
 */
export function renderNextApp(m: ProjectModel): GeneratedFile[] {
  if (!m.frontend || m.frontend.framework !== 'nextjs') throw new Error('renderNextApp needs a full-stack Next.js model');
  return checked(m, 'nextjs');
}
