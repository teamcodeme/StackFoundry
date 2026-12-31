import { planBackend } from '../selection/backend.js';
import { delegateFrontend, validateSelection } from '../selection/frontend.js';

/** generated: rewritten by the generator. custom: scaffolded once, then developer-owned. shared: generated with
 * stackfoundry-custom merge zones. external-provider: a delegated tool owns the tree. state: generator bookkeeping. */
export type Ownership = 'generated' | 'custom' | 'shared' | 'external-provider' | 'state';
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

/** Per-entity planning options. `route` is the entity's URL segment (Next.js pages live under it); default: entity. */
export interface EntityLayoutOptions {
  readonly route?: string;
  /** The Go package of the entity; default: its name without dashes. */
  readonly goPackage?: string;
  /** The class of an entity or enum, and the package of an entity below its domain. Default: from the name. */
  readonly className?: string;
  readonly javaPackage?: string;
}

const pascal = (kebab: string): string => kebab.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('');

/** The folder of the Java packages of a project. Its first part comes from the project name. */
export const javaRoot = (selection: { readonly javaPackage?: string | undefined }): string => 'apps/api/src/main/java/' + (selection.javaPackage ?? 'app/api') + '/';

/** Pure path contract, not a file writer. Domain/module and entity names are normalized upstream. */
export function planEntityLayout(domain: string, entity: string, value: unknown, options: EntityLayoutOptions = {}): readonly LayoutEntry[] {
  const selection = validateSelection(value);
  const delegation = delegateFrontend(selection);
  const backend = planBackend(selection.backend);
  const { mode, frontend } = selection;
  checkSegment(domain);
  checkSegment(entity);
  const route = options.route ?? entity;
  checkSegment(route);
  if (mode !== 'api' && mode !== 'fullstack') throw new Error('Invalid generation mode');
  const api = 'apps/api/src/modules/' + domain + '/entities/' + entity;
  const web = (frontend === 'angular' ? 'apps/web/src/app/features/' : 'apps/web/src/features/') + domain + '/entities/' + entity;
  const g = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'generated' });
  const c = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'custom' });
  const go = 'apps/api/internal/modules/' + domain + '/' + (options.goPackage ?? entity.replaceAll('-', ''));
  const java = javaRoot(selection) + 'modules/' + domain.replaceAll('-', '') + '/' + (options.javaPackage ?? entity.replaceAll('-', ''));
  const className = options.className ?? pascal(entity);
  const paths: LayoutEntry[] = backend.ownership !== 'native-layout' ? [] : backend.selection.language === 'java' ? [
    // A Java file is named after its class; its first line says whether it is generated.
    g(java, className + '.java'),
    g(java, className + 'Description.java'),
    c(java, className + 'Rules.java'),
  ] : backend.selection.language === 'golang' ? [
    g(go, entity + '.generated.go'),
    c(go, entity + '.go'),
  ] : [
    g(api, 'models/' + entity + '.entity.generated.ts'),
    g(api, 'dto/create-' + entity + '.dto.generated.ts'),
    g(api, 'dto/update-' + entity + '.dto.generated.ts'),
    g(api, 'dto/bulk-' + entity + '.dto.generated.ts'),
    g(api, 'dto/' + entity + '-response.dto.generated.ts'),
    g(api, 'dto/' + entity + '-query.dto.generated.ts'),
    g(api, 'repositories/' + entity + '.repository.generated.ts'),
    g(api, 'services/' + entity + '.service.generated.ts'),
    g(api, 'services/' + entity + '-tools.service.generated.ts'),
    c(api, 'services/' + entity + '.service.ts'),
    g(api, 'controllers/' + entity + '.controller.generated.ts'),
    g(api, 'controllers/' + entity + '-tools.controller.generated.ts'),
    g(api, 'mappers/' + entity + '.mapper.generated.ts'),
    g(api, 'validators/' + entity + '.validator.generated.ts'),
    g(api, 'constants/' + entity + '.constants.generated.ts'),
    g(api, 'testing/' + entity + '.generated.spec.ts'),
    g(api, entity + '.module.generated.ts'),
    c(api, entity + '.module.ts'),
  ];
  // Backend providers own their actual paths. Shared TypeScript API client contracts are independent.
  paths.push(g('packages/contracts/src/' + domain, entity + '.contract.generated.ts'));
  paths.push(g('packages/contracts/src/sdk/' + domain, entity + '.client.generated.ts'));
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
    if (frontend === 'nextjs') {
      // App Router route files: thin pages that render the feature's components (shared: merged on regeneration).
      const pages = 'apps/web/src/app/(app)/' + route;
      const s = (file: string): LayoutEntry => ({ path: pages + '/' + file, ownership: 'shared' });
      paths.push(s('page.tsx'), s('new/page.tsx'), s('[id]/page.tsx'), s('[id]/edit/page.tsx'));
    }
  }
  return paths;
}

/** Domain-level enum files: one enum for the API and one string-union contract for clients. */
export function planEnumLayout(domain: string, enumName: string, value: unknown, options: Pick<EntityLayoutOptions, 'className'> = {}): readonly LayoutEntry[] {
  const selection = validateSelection(value);
  const backend = planBackend(selection.backend);
  checkSegment(domain);
  checkSegment(enumName);
  const paths: LayoutEntry[] = [];
  if (backend.ownership === 'native-layout') {
    const path = backend.selection.language === 'java' ? javaRoot(selection) + 'enums/' + (options.className ?? pascal(enumName)) + '.java' : backend.selection.language === 'golang' ? 'apps/api/internal/enums/' + enumName + '.generated.go' : 'apps/api/src/modules/' + domain + '/enums/' + enumName + '.enum.generated.ts';
    paths.push({ path, ownership: 'generated' });
  }
  paths.push({ path: 'packages/contracts/src/' + domain + '/' + enumName + '.enum.contract.generated.ts', ownership: 'generated' });
  return paths;
}
