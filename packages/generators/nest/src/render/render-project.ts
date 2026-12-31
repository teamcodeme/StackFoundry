import type { GeneratedFile, LayoutEntry } from '@teamcodeme/stackfoundry-generator-core';
import { isFrontendPath, planEntityLayout, planEnumLayout, planProjectLayout } from '@teamcodeme/stackfoundry-generator-core';
import { java, nest } from '@teamcodeme/stackfoundry-templates';
import type { Backend } from '../backend.js';
import type { RenderedFile } from './files.js';
import { projectFiles } from './project-files.js';

type ProjectModel = nest.ProjectModel;

/** The selection the layout planners need, from the model (mode, frontend, auth and tenancy). */
export function selectionOf(m: ProjectModel): Record<string, unknown> {
  const backend = m.language === 'golang' ? { backend: { language: 'golang', framework: 'gin', provider: 'native' } }
    : m.language === 'java' ? { backend: { language: 'java', framework: 'spring-boot', provider: 'native' }, javaPackage: java.basePackage(m).replaceAll('.', '/') } : {};
  const cache = { ...backend, ...(m.cache ? { cache: m.cache.provider } : {}), ...(m.messaging ? { messaging: m.messaging.provider } : {}), ...(m.observability.metrics ? { metrics: true } : {}), ...(m.observability.tracing ? { tracing: true } : {}), ...(m.search ? { search: true } : {}), ...(m.topology?.references?.length ? { references: true } : {}), ...(m.graphql ? { graphql: true } : {}), ...(m.grpc ? { grpc: true } : {}), ...(m.documents ? { documents: true } : {}), ...(m.storage ? { storage: true } : {}), ...(m.kubernetes && !m.topology ? { kubernetes: true } : {}), ...(m.serverless === 'aws-lambda' ? { serverless: true } : m.serverless ? { cloudRun: true } : {}), ...(m.observability.metering ? { metering: true } : {}), ...(m.jobs ? { jobs: true } : {}), ...(m.messagePack ? { messagePack: true } : {}), ...(m.ask ? { ask: true } : {}), ...(m.offline ? { offline: true } : {}), ...(m.security.accessRules ? { accessRules: true } : {}), ...(nest.hasBroadcast(m) ? { broadcast: true } : {}), ...(nest.sharesRateLimits(m) ? { sharedRateLimits: true } : {}), ...(m.mobile ? { mobile: true } : {}), ...(m.apiManager ? { wso2: true } : {}) };
  return m.frontend
    ? { mode: 'fullstack', frontend: m.frontend.framework, frontendGenerator: m.frontend.provider, auth: m.auth.mode, tenancy: m.tenancy.mode, ...cache }
    : { mode: 'api', auth: m.auth.mode, tenancy: m.tenancy.mode, ...cache };
}

/** The layout this project must have: project plan + every entity and enum. */
export function plannedLayout(m: ProjectModel): LayoutEntry[] {
  const selection = selectionOf(m);
  return [
    ...planProjectLayout(selection),
    ...m.entities.flatMap(e => planEntityLayout(m.domain, e.kebab, selection, { route: e.resource, goPackage: nest.goPackage(e.kebab), className: e.name, javaPackage: java.packageName(e.kebab, 'entity') })),
    ...m.enums.flatMap(en => planEnumLayout(m.domain, en.kebab, selection, { className: en.name })),
  ];
}

/**
 * Joins the files of a project and gives each its owner (everything but the frontend tree in full-stack mode). Every path is
 * checked against the layout planners: the generator writes exactly what they plan (ADR 0014), with the ownership they plan.
 * A mismatch is a generator bug and throws.
 */
export function renderProject(m: ProjectModel, backend: Backend, migrations: readonly GeneratedFile[]): GeneratedFile[] {
  const written = migrations.map(({ ownership: _owner, ...file }) => file);
  const rendered: RenderedFile[] = [
    { path: 'package.json', content: nest.rootPackageJson(m) },
    { path: 'packages/contracts/package.json', content: nest.contractsPackageJson(m) },
    ...(m.mobile ? [{ path: 'packages/sdk-angular/package.json', content: nest.sdkAngularPackageJson(m) }] : []),
    ...projectFiles(m, backend.commands(m)),
    ...backend.files(m, written),
    ...written,
  ];
  // The frontend renderer writes and checks apps/web/ and tests/generated/e2e/ itself.
  const plan = plannedLayout(m).filter(p => !isFrontendPath(p.path));
  const exact = new Map(plan.filter(p => !p.path.endsWith('/')).map(p => [p.path, p.ownership]));
  const trees = plan.filter(p => p.path.endsWith('/'));
  const files: GeneratedFile[] = [];
  const unplanned: string[] = [];
  for (const r of rendered) {
    const ownership = exact.get(r.path) ?? trees.find(t => r.path.startsWith(t.path))?.ownership;
    if (!ownership || ownership === 'external-provider') { unplanned.push(r.path); continue; }
    files.push({ ...r, ownership });
  }
  if (unplanned.length) throw new Error(`renderer produced paths the layout does not plan: ${unplanned.join(', ')}`);
  const paths = new Set(rendered.map(r => r.path));
  const writerOwned = new Set(['config/stackfoundry.config.yaml', '.stackfoundry/manifest.json']);
  const missing = [...exact.keys()].filter(p => !paths.has(p) && !writerOwned.has(p));
  if (missing.length) throw new Error(`layout plans files the renderer did not produce: ${missing.join(', ')}`);
  return files;
}
