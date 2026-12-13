import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { isFrontendPath } from '@teamcodeme/stackfoundry-generator-core';
import { plannedLayout } from '@teamcodeme/stackfoundry-generator-nest';
import { angular, react, type nest } from '@teamcodeme/stackfoundry-templates';
import { deriveWebDependencies } from './dependencies.js';

type ProjectModel = nest.ProjectModel;
type Rendered = Omit<GeneratedFile, 'ownership'>;

function renderSources(m: ProjectModel): Rendered[] {
  const t = react;
  // Framework-free pieces are shared with the Angular target: runtime config, navigation entries, models, constants,
  // mappers, the serving layer (nginx, CSP, runtime config) and the browser E2E suite.
  const a = angular;
  const out: Rendered[] = [];
  const put = (path: string, content: string, executable = false) => out.push({ path, content, ...(executable ? { executable } : {}) });
  const web = 'apps/web/';
  const src = 'apps/web/src/';
  const shared = m.tenancy.mode === 'shared';
  t.useReactProject(m);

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
  put(src + 'styles/theme.generated.css', t.themeCss());
  put(src + 'app/app.tsx', t.appTsx());
  put(src + 'app/router.generated.tsx', t.routerGenerated());
  put(src + 'app/routes.tsx', t.routesTsx());
  put(src + 'app/routes.generated.tsx', t.routesGenerated(m));
  put(src + 'core/config/runtime-config.generated.ts', a.runtimeConfig(m));
  put(src + 'core/state/store.generated.ts', t.storeFile());
  put(src + 'core/navigation/navigator.generated.ts', t.navigatorFile());
  put(src + 'core/navigation/navigator.generated.spec.ts', t.navigatorSpec());
  put(src + 'core/api/api.generated.ts', t.apiFile(m));
  put(src + 'core/auth/auth-client.generated.ts', t.authClient(m));
  put(src + 'core/auth/require-auth.generated.ts', t.requireAuthFile(m));
  put(src + 'core/auth/can.generated.tsx', t.canTsx());
  put(src + 'core/auth/login-page.generated.tsx', t.loginPage(m));
  put(src + 'core/account/account-store.generated.ts', t.accountStore(m));
  if (shared) {
    put(src + 'core/tenancy/tenant-store.generated.ts', t.tenantStore(m));
    put(src + 'core/tenancy/tenant-switcher.generated.tsx', t.tenantSwitcher());
  }
  put(src + 'layout/shell.generated.tsx', t.shellTsx(m));
  put(src + 'layout/navigation.generated.ts', a.navigation(m));
  put(src + 'pages/home.generated.tsx', t.homeTsx());
  put(src + 'pages/not-found.generated.tsx', t.notFoundTsx());
  put(src + 'pages/route-error.generated.tsx', t.routeErrorTsx(m));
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
    put(`${d}routing/${k}.routes.generated.tsx`, t.routesFile(e));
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

/**
 * Render apps/web/ and tests/generated/e2e/ for a full-stack React project. Like the other renderers, every path is
 * checked against the layout planners (ADR 0014) and gets the ownership they plan.
 */
export function renderReactApp(m: ProjectModel): GeneratedFile[] {
  if (!m.frontend || m.frontend.framework !== 'react') throw new Error('renderReactApp needs a full-stack React model');
  const sources = renderSources(m);
  const rendered: Rendered[] = [{ path: 'apps/web/package.json', content: react.webPackageJson(m, deriveWebDependencies(sources)) }, ...sources];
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
  if (unplanned.length) throw new Error(`react renderer produced paths the layout does not plan: ${unplanned.join(', ')}`);
  const written = new Set(rendered.map(r => r.path));
  const missing = [...exact.keys()].filter(p => !written.has(p));
  if (missing.length) throw new Error(`layout plans web files the react renderer did not produce: ${missing.join(', ')}`);
  return files;
}
