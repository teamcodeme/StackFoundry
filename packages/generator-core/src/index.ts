import { readSelection } from './selection.js';
import { planAuthentication } from './auth.js';
import type { AuthMode } from './auth.js';
export * from './auth.js';
import { planBackend } from './backend.js';
import type { BackendSelection } from './backend.js';
export * from './backend.js';

export type GenerationMode = 'api' | 'fullstack';
export const FRONTEND_TARGETS = Object.freeze(['angular', 'react', 'nextjs'] as const);
export type FrontendTarget = typeof FRONTEND_TARGETS[number];
export type AngularProvider = 'native' | 'crudforge';
export type GenerationSelection = (
  | { readonly mode: 'api'; readonly frontend?: never; readonly frontendGenerator?: never }
  | { readonly mode: 'fullstack'; readonly frontend: 'angular'; readonly frontendGenerator?: AngularProvider }
  | { readonly mode: 'fullstack'; readonly frontend: 'react' | 'nextjs'; readonly frontendGenerator?: 'native' }) & { readonly backend?: BackendSelection; readonly auth?: AuthMode };

export interface FrontendDelegation {
  readonly provider: 'crudforge';
  readonly packageName: '@crudforge/cli';
  readonly executable: 'crudforge';
  readonly outputRoot: 'apps/web';
  readonly configPath: 'config/crudforge.config.yml';
  readonly ownership: 'external-provider';
  readonly requiresVerifiedVersion: true;
}

/** Selection validation and provider boundary only; never executes or installs a CLI. */
function validateSelection(value: unknown): GenerationSelection {
  const selection = readSelection(value, ['mode', 'frontend', 'frontendGenerator', 'backend', 'auth'], 'generation selection');
  planBackend(selection.backend);
  planAuthentication(selection.auth);
  const { mode, frontend, frontendGenerator } = selection;
  if (mode === 'api') {
    if (frontend !== undefined || frontendGenerator !== undefined) throw new Error('API-only mode does not accept a frontend or provider');
    return selection as GenerationSelection;
  }
  if (mode !== 'fullstack' || !FRONTEND_TARGETS.some(target => target === frontend)) {
    throw new Error('Fullstack requires angular, react or nextjs');
  }
  if (frontendGenerator !== undefined && frontendGenerator !== 'native' && frontendGenerator !== 'crudforge') {
    throw new Error('Unsupported frontend generator');
  }
  if (frontendGenerator === 'crudforge' && frontend !== 'angular') throw new Error('CRUDForge is an Angular-only provider');
  return selection as GenerationSelection;
}

export function planFrontendDelegation(value: unknown): FrontendDelegation | null {
  return delegateFrontend(validateSelection(value));
}

function delegateFrontend(selection: GenerationSelection): FrontendDelegation | null {
  if (selection.frontendGenerator !== 'crudforge') return null;
  return {
    provider: 'crudforge',
    packageName: '@crudforge/cli',
    executable: 'crudforge',
    outputRoot: 'apps/web',
    configPath: 'config/crudforge.config.yml',
    ownership: 'external-provider',
    requiresVerifiedVersion: true,
  };
}
export type Ownership = 'generated' | 'custom' | 'shared';
export interface LayoutEntry {
  readonly path: string;
  readonly ownership: Ownership;
}
export const LAYOUT_VERSION = 'feature-based-v1' as const;

/** Only normalized, portable kebab-case segments may enter the path planner. */
function checkSegment(value: string): void {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value) ||
      value.length > 64) {
    throw new Error('Invalid portable layout segment');
  }
}

/** Pure path contract, not a file writer. Domain/module and entity names are normalized upstream. */
export function planEntityLayout(domain: string, entity: string, value: unknown): readonly LayoutEntry[] {
  const selection = validateSelection(value);
  const delegation = delegateFrontend(selection);
  const backend = planBackend(selection.backend);
  const { mode, frontend } = selection;
  checkSegment(domain);
  checkSegment(entity);
  if (mode !== 'api' && mode !== 'fullstack') throw new Error('Invalid generation mode');
  const api = 'apps/api/src/modules/' + domain + '/entities/' + entity;
  const web = (frontend === 'angular' ? 'apps/web/src/app/features/' : 'apps/web/src/features/') + domain + '/entities/' + entity;
  const g = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'generated' });
  const c = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'custom' });
  const paths: LayoutEntry[] = backend.ownership === 'native-layout' ? [
    g(api, 'models/' + entity + '.entity.generated.ts'),
    g(api, 'dto/create-' + entity + '.dto.generated.ts'),
    g(api, 'dto/update-' + entity + '.dto.generated.ts'),
    g(api, 'dto/' + entity + '-response.dto.generated.ts'),
    g(api, 'dto/' + entity + '-query.dto.generated.ts'),
    g(api, 'repositories/' + entity + '.repository.generated.ts'),
    g(api, 'services/' + entity + '.service.generated.ts'),
    c(api, 'services/' + entity + '.service.ts'),
    g(api, 'controllers/' + entity + '.controller.generated.ts'),
    g(api, 'mappers/' + entity + '.mapper.generated.ts'),
    g(api, 'validators/' + entity + '.validator.generated.ts'),
    g(api, 'constants/' + entity + '.constants.generated.ts'),
    g(api, 'testing/' + entity + '.generated.spec.ts'),
    g(api, entity + '.module.generated.ts'),
    c(api, entity + '.module.ts'),
  ] : [];
  // Backend providers own their actual paths. Shared TypeScript API client contracts are independent.
  paths.push(g('packages/contracts/src/' + domain, entity + '.contract.generated.ts'));
  // External provider reports its own actual paths. Never invent native Angular files for it.
  if (mode === 'fullstack' && delegation === null) {
    paths.push(
      g(web, 'models/' + entity + '.model.generated.ts'),
      g(web, 'services/' + entity + '.api.generated.ts'),
      g(web, 'validators/' + entity + '.schema.generated.ts'),
      g(web, 'mappers/' + entity + '.mapper.generated.ts'),
      g(web, 'constants/' + entity + '.constants.generated.ts'),
      g(web, 'routing/' + entity + '.routes.generated.' + (frontend === 'react' ? 'tsx' : 'ts')),
    );
    const components = [
      ['presentation/list', 'list'], ['presentation/detail', 'detail'],
      ['presentation/card', 'card'], ['forms/form', 'form'],
      ['forms/form-page', 'form-page'], ['interaction/actions', 'actions'],
      ['interaction/filter', 'filter'],
    ] as const;
    for (const [group, role] of components) {
      const stem = 'components/' + group + '/' + entity + '-' + role;
      if (frontend === 'angular') {
        for (const ext of ['ts', 'html', 'scss'] as const) {
          paths.push(g(web, stem + '.component.generated.' + ext));
        }
      } else {
        paths.push(g(web, stem + '.generated.tsx'));
      }
    }
    if (frontend === 'angular') {
      paths.push(
        g(web, 'services/' + entity + '-form.service.generated.ts'),
        c(web, 'custom/' + entity + '-extensions.ts'),
        g(web, 'testing/' + entity + '.generated.spec.ts'),
      );
    } else {
      paths.push(
        g(web, 'hooks/use-' + entity + '.generated.ts'),
        c(web, 'custom/' + entity + '-extensions.tsx'),
        g(web, 'testing/' + entity + '.generated.spec.tsx'),
      );
    }
  }
  return paths;
}
