import { java, type nest } from '@teamcodeme/stackfoundry-templates';

type Model = nest.ProjectModel;

/** What the Java backend does not offer yet. Nothing is left out silently: a project that asks for it is refused. */
const LATER: readonly (readonly [name: string, asked: (m: Model) => boolean])[] = [
  ['mode: fullstack', m => m.frontend !== undefined],
  ['a gateway topology', m => m.topology !== undefined],
  ['deployment.serverless: aws-lambda', m => m.serverless === 'aws-lambda'],
];

export function problemsOf(m: Model): string[] {
  return [
    ...LATER.filter(([, asked]) => asked(m)).map(([name]) => `${name} is not available for the Java backend yet; use backend nodejs/nestjs/native, or remove it`),
    ...java.patternProblems(m),
    ...java.documentPatternProblems(m),
    ...sharedPackages(m),
    ...[...entitiesOf(m), ...m.enums].filter(x => java.TAKEN_CLASSES.includes(x.name)).map(x => `${x.name}: the name is taken in Java; choose another one`),
  ];
}

const entitiesOf = (m: Model) => [...m.entities, ...(m.documents?.entities ?? [])];

/** `ProductOrder` and `Productorder` would be the same Java package. */
function sharedPackages(m: Model): string[] {
  const packages = new Map<string, string>();
  return entitiesOf(m).flatMap(e => {
    const name = java.packageName(e.kebab, 'entity');
    const other = packages.get(name);
    packages.set(name, e.name);
    return other ? [`${other} and ${e.name} would be the same Java package '${name}'; rename one of them`] : [];
  });
}
