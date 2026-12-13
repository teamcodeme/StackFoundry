import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { isFrontendPath } from '@teamcodeme/stackfoundry-generator-core';
import { plannedLayout } from '@teamcodeme/stackfoundry-generator-nest';
import { angular, type nest } from '@teamcodeme/stackfoundry-templates';
import { deriveWebDependencies } from './dependencies.js';

type ProjectModel = nest.ProjectModel;
type Rendered = Omit<GeneratedFile, 'ownership'>;

function renderSources(m: ProjectModel): Rendered[] {
  const t = angular;
  const out: Rendered[] = [];
  const put = (path: string, content: string, executable = false) => out.push({ path, content, ...(executable ? { executable } : {}) });
  const web = 'apps/web/';
  const app = 'apps/web/src/app/';
  const shared = m.tenancy.mode === 'shared';
  t.useEntities(m);

  // Tooling, serving and runtime config
  put(web + 'angular.json', t.angularJson());
  put(web + 'tsconfig.generated.json', t.webTsconfigGenerated(m));
  put(web + 'tsconfig.json', t.webTsconfigCustom());
  put(web + 'tsconfig.app.generated.json', t.webTsconfigApp());
  put(web + 'tsconfig.spec.generated.json', t.webTsconfigSpec());
  put(web + 'proxy.conf.generated.json', t.proxyConf());
  put(web + 'Dockerfile.generated', t.webDockerfile(m));
  put(web + 'Dockerfile.generated.dockerignore', t.webDockerignore());
  put(web + 'nginx/default.generated.conf.template', t.nginxTemplate());
  put(web + 'nginx/security-headers.generated.conf', t.securityHeaders());
  put(web + 'nginx/runtime-config.generated.sh', t.runtimeConfigScript(m), true);
  put(web + 'public/runtime-config.json', t.runtimeConfigJson(m));

  // Application shell
  put(web + 'src/index.html', t.indexHtml(m));
  put(web + 'src/main.ts', t.mainTs());
  put(web + 'src/styles.scss', t.stylesScss());
  put(web + 'src/styles/theme.generated.scss', t.themeScss());
  put(app + 'app.ts', t.appTs());
  put(app + 'app.config.generated.ts', t.appConfigGenerated());
  put(app + 'app.config.ts', t.appConfigCustom());
  put(app + 'app.routes.generated.ts', t.appRoutesGenerated(m));
  put(app + 'app.routes.ts', t.appRoutes());
  put(app + 'core/config/runtime-config.generated.ts', t.runtimeConfig(m));
  put(app + 'core/http/problem.generated.ts', t.problemFile(m));
  put(app + 'core/auth/auth.service.generated.ts', t.authService(m));
  put(app + 'core/auth/auth.interceptor.generated.ts', t.authInterceptor(m));
  put(app + 'core/auth/auth.interceptor.generated.spec.ts', t.authInterceptorSpec(m));
  put(app + 'core/auth/auth.guard.generated.ts', t.authGuard(m));
  put(app + 'core/auth/has-permission.directive.generated.ts', t.hasPermissionDirective());
  put(app + 'core/auth/login.component.generated.ts', t.loginComponent(m));
  put(app + 'core/auth/login.component.generated.html', t.loginHtml(m));
  put(app + 'core/account/account.service.generated.ts', t.accountService(m));
  if (shared) {
    put(app + 'core/tenancy/tenant.service.generated.ts', t.tenantService(m));
    put(app + 'core/tenancy/tenant-switcher.component.generated.ts', t.tenantSwitcher());
  }
  put(app + 'layout/shell.component.generated.ts', t.shellComponent(m));
  put(app + 'layout/shell.component.generated.html', t.shellHtml(m));
  put(app + 'layout/shell.component.generated.scss', t.shellScss());
  put(app + 'layout/navigation.generated.ts', t.navigation(m));
  put(app + 'pages/home.component.generated.ts', t.homeComponent());
  put(app + 'pages/not-found.component.generated.ts', t.notFoundComponent());
  put(app + 'shared/base/list-query.generated.ts', t.listQuery(m));
  put(app + 'shared/base/list-query.generated.spec.ts', t.listQuerySpec(m));
  put(app + 'shared/ui/confirm-dialog.component.generated.ts', t.confirmDialog());
  put(app + 'shared/.gitkeep', '');

  // Entities: features/<domain>/entities/<entity>/ (CRUDForge structure)
  for (const e of m.entities) {
    const d = t.featureDir(m, e);
    const k = e.kebab;
    put(`${d}models/${k}.model.generated.ts`, t.modelFile(e, m));
    put(`${d}constants/${k}.constants.generated.ts`, t.constantsFile(e, m));
    put(`${d}services/${k}.api.generated.ts`, t.apiService(e, m));
    put(`${d}services/${k}-form.service.generated.ts`, t.formService(e));
    put(`${d}validators/${k}.schema.generated.ts`, t.validatorsFile(e));
    put(`${d}mappers/${k}.mapper.generated.ts`, t.mapperFile(e));
    put(`${d}routing/${k}.routes.generated.ts`, t.routesFile(e));
    put(`${d}custom/${k}-extensions.ts`, t.extensionsFile(e));
    put(`${d}testing/${k}.generated.spec.ts`, t.specFile(e));
    const c = (group: string, role: string, ts: string, html: string, scss: string) => {
      const stem = `${d}components/${group}/${k}-${role}.component.generated.`;
      put(stem + 'ts', ts);
      put(stem + 'html', html);
      put(stem + 'scss', scss);
    };
    c('presentation/list', 'list', t.listTs(e, m), t.listHtml(e), t.listScss());
    c('presentation/detail', 'detail', t.detailTs(e), t.detailHtml(e), t.detailScss());
    c('presentation/card', 'card', t.cardTs(e), t.cardHtml(e), t.cardScss());
    c('forms/form', 'form', t.formTs(e, m), t.formHtml(e), t.formScss());
    c('forms/form-page', 'form-page', t.formPageTs(e), t.formPageHtml(e), t.formPageScss());
    c('interaction/actions', 'actions', t.actionsTs(e), t.actionsHtml(e), t.actionsScss());
    c('interaction/filter', 'filter', t.filterTs(e, m), t.filterHtml(e), t.filterScss());
  }

  // Browser end-to-end tests
  const e2e = 'tests/generated/e2e/';
  put(e2e + 'playwright.config.ts', t.playwrightConfig());
  put(e2e + 'global-setup.generated.ts', t.e2eGlobalSetup(m));
  put(e2e + 'support.generated.ts', t.e2eSupport(m));
  put(e2e + 'auth.e2e.spec.ts', t.authE2e(m));
  put(e2e + 'security.e2e.spec.ts', t.securityE2e(m));
  put(e2e + 'entities.e2e.spec.ts', t.entitiesE2e(m));
  return out;
}

/**
 * Render apps/web/ and tests/generated/e2e/ for a full-stack Angular project. Like the NestJS renderer, every path
 * is checked against the layout planners (ADR 0014) and gets the ownership they plan.
 */
export function renderAngularApp(m: ProjectModel): GeneratedFile[] {
  if (!m.frontend || m.frontend.framework !== 'angular') throw new Error('renderAngularApp needs a full-stack Angular model');
  const sources = renderSources(m);
  const rendered: Rendered[] = [{ path: 'apps/web/package.json', content: angular.webPackageJson(m, deriveWebDependencies(sources)) }, ...sources];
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
  if (unplanned.length) throw new Error(`angular renderer produced paths the layout does not plan: ${unplanned.join(', ')}`);
  const written = new Set(rendered.map(r => r.path));
  const missing = [...exact.keys()].filter(p => !written.has(p));
  if (missing.length) throw new Error(`layout plans web files the angular renderer did not produce: ${missing.join(', ')}`);
  return files;
}
