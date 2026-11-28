export type GenerationMode = 'api' | 'fullstack';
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
export function planEntityLayout(domain: string, entity: string, mode: GenerationMode): readonly LayoutEntry[] {
  checkSegment(domain);
  checkSegment(entity);
  if (mode !== 'api' && mode !== 'fullstack') throw new Error('Invalid generation mode');
  const api = 'apps/api/src/modules/' + domain + '/entities/' + entity;
  const web = 'apps/web/src/features/' + domain + '/entities/' + entity;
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
      g(web, 'hooks/use-' + entity + '.generated.ts'),
      g(web, 'components/presentation/list/' + entity + '-list.generated.tsx'),
      g(web, 'components/presentation/detail/' + entity + '-detail.generated.tsx'),
      g(web, 'components/presentation/card/' + entity + '-card.generated.tsx'),
      g(web, 'components/forms/form/' + entity + '-form.generated.tsx'),
      g(web, 'components/forms/form-page/' + entity + '-form-page.generated.tsx'),
      g(web, 'components/interaction/actions/' + entity + '-actions.generated.tsx'),
      g(web, 'components/interaction/filter/' + entity + '-filter.generated.tsx'),
      g(web, 'validators/' + entity + '.schema.generated.ts'),
      g(web, 'mappers/' + entity + '.mapper.generated.ts'),
      g(web, 'constants/' + entity + '.constants.generated.ts'),
      g(web, 'routing/' + entity + '.routes.generated.ts'),
      c(web, 'custom/' + entity + '-extensions.tsx'),
      g(web, 'testing/' + entity + '.generated.spec.tsx'),
    );
  }
  return paths;
}
