export type GenerationMode = 'api' | 'fullstack';
export const FRONTEND_TARGETS = ['angular', 'react', 'nextjs'] as const;
export type FrontendTarget = typeof FRONTEND_TARGETS[number];
export type GenerationSelection = { readonly mode: 'api'; readonly frontend?: never } | { readonly mode: 'fullstack'; readonly frontend: FrontendTarget };
export type Ownership = 'generated' | 'custom' | 'shared';
export interface LayoutEntry {
  readonly path: string;
  readonly ownership: Ownership;
}
export const LAYOUT_VERSION = 'feature-based-v1' as const;

/** Only normalized, portable kebab-case segments may enter the path planner. */
function checkSegment(value: string): void {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value) ||
      value.length > 64) {
    throw new Error('Invalid portable layout segment: ' + value);
  }
}

/** Pure path contract, not a file writer. Domain/module and entity names are normalized upstream. */
export function planEntityLayout(domain: string, entity: string, selection: GenerationSelection): readonly LayoutEntry[] {
  const { mode, frontend } = selection;
  if (mode === 'api' && frontend !== undefined) throw new Error('API-only mode does not accept a frontend');
  if (mode === 'fullstack' && !FRONTEND_TARGETS.some(target => target === frontend)) throw new Error('Fullstack requires angular, react or nextjs');
  checkSegment(domain);
  checkSegment(entity);
  if (mode !== 'api' && mode !== 'fullstack') throw new Error('Invalid generation mode');
  const api = 'apps/api/src/modules/' + domain + '/entities/' + entity;
  const web = (frontend === 'angular' ? 'apps/web/src/app/features/' : 'apps/web/src/features/') + domain + '/entities/' + entity;
  const g = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'generated' });
  const c = (base: string, file: string): LayoutEntry => ({ path: base + '/' + file, ownership: 'custom' });
  const paths: LayoutEntry[] = [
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
    g('packages/contracts/src/' + domain, entity + '.contract.generated.ts'),
  ];
  if (mode === 'fullstack') {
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
