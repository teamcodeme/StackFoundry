import { go, nest } from '@teamcodeme/stackfoundry-templates';

type Model = nest.ProjectModel;

/** What the Go backend does not offer yet. Nothing is left out silently: a project that asks for it is refused. */
const LATER: readonly (readonly [name: string, asked: (m: Model) => boolean])[] = [
  ['mode: fullstack', m => m.frontend !== undefined],
  ['tenancy.mode: schema', m => m.tenancy.mode === 'schema'],
  ['tenancy.mode: database', m => m.tenancy.mode === 'database'],
  ['tenancy.mode: hybrid', m => m.tenancy.mode === 'hybrid'],
  ['tenancy.federation', m => m.entities.some(e => e.features.federated)],
  ['a gateway topology', m => m.topology !== undefined],
  ['integrations.cache', m => m.cache !== undefined],
  ['integrations.messaging', m => m.messaging !== undefined],
  ['integrations.search', m => m.search !== undefined],
  ['integrations.storage', m => m.storage !== undefined],
  ['persistence.document', m => m.documents !== undefined],
  ['api.graphql', m => m.graphql === true],
  ['api.grpc', m => m.grpc === true],
  ['api.messagepack', m => m.messagePack === true],
  ['ai', m => m.ask !== undefined],
  ['offline', m => m.offline !== undefined],
  ['jobs', m => m.jobs === true],
  ['security.accessRules', m => m.security.accessRules === true],
  ['observability.tracing', m => m.observability.tracing],
  ['observability.metering', m => m.observability.metering === true],
  ['deployment.kubernetes', m => m.kubernetes],
  ['deployment.serverless', m => m.serverless !== undefined],
];

export function problemsOf(m: Model): string[] {
  return [
    ...LATER.filter(([, asked]) => asked(m)).map(([name]) => `${name} is not available for the Go backend yet; use backend nodejs/nestjs/native, or remove it`),
    ...go.patternProblems(m),
    ...sharedPackages(m),
    ...m.entities.filter(e => go.ENTITY_PACKAGE_NAMES.some(name => name === e.name)).map(e => `${e.name}: this entity name is taken in the generated Go code; choose another one`),
  ];
}

/** `ProductOrder` and `Productorder` would be the same Go package. */
function sharedPackages(m: Model): string[] {
  const packages = new Map<string, string>();
  return m.entities.flatMap(e => {
    const name = nest.goPackage(e.kebab);
    const other = packages.get(name);
    packages.set(name, e.name);
    return other ? [`${other} and ${e.name} would be the same Go package '${name}'; rename one of them`] : [];
  });
}
