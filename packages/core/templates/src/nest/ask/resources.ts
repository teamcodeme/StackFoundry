import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { ownerSingle } from '../entity/types.js';
import { askEntities } from './model.js';

const record = (pairs: readonly (readonly [string, string])[]): string => (pairs.length ? `{ ${pairs.map(([k, v]) => `${k}: ${q(v)}`).join(', ')} }` : '{}');

function entry(e: EntityModel, entities: readonly EntityModel[]): string {
  const references = e.relations.filter(ownerSingle).flatMap((r): [string, string][] => {
    const target = entities.find(x => x.name === r.target);
    return target && r.dtoProperty ? [[r.dtoProperty, target.resource]] : [];
  });
  const [service, tools] = [`${e.name}Service`, `${e.name}ToolsService`].map(name => `modules.get(${name}, { strict: false })`);
  return lines(
    '    {',
    `      resource: ${q(e.resource)}, name: ${q(e.name)}, about: ${e.doc ? q(e.doc) : 'null'},`,
    `      permission: ${q(`${e.kebab}:read`)}, open: ${e.publicActions.includes('read')}, policyEntity: ${q(e.kebab)}, spec: ${e.name.toUpperCase()}_LIST_SPEC,`,
    `      references: ${record(references)},`,
    `      notes: ${record(e.fields.filter(f => f.doc).map(f => [f.name, f.doc!]))},`,
    `      service: ${service}, tools: ${tools},`,
    '    },',
  );
}

/** apps/api/src/ask/ask.resources.generated.ts */
export function askResourcesFile(m: ProjectModel): string {
  const entities = askEntities(m);
  const dir = (e: EntityModel) => `../modules/${m.domain}/entities/${e.kebab}`;
  return file(lines(
    GENERATED_TS,
    '// What a question can be about (ADR 0076): the lists and reports of the REST API, with the services behind them.',
    "import type { ModuleRef } from '@nestjs/core';",
    "import type { AggregateQuery, ListQuery, ListSpec } from '../common/query/list-query.generated.js';",
    ...entities.map(e => lines(
      `import { ${e.name.toUpperCase()}_LIST_SPEC } from '${dir(e)}/constants/${e.kebab}.constants.generated.js';`,
      `import { ${e.name}Service } from '${dir(e)}/services/${e.kebab}.service.js';`,
      `import { ${e.name}ToolsService } from '${dir(e)}/services/${e.kebab}-tools.service.generated.js';`,
    )),
    '',
    'type Raw = Readonly<Record<string, unknown>>;',
    '',
    'export interface AskResource {',
    '  readonly resource: string;',
    '  readonly name: string;',
    '  readonly about: string | null;',
    '  readonly permission: string;',
    '  /** Reading it needs no permission. */',
    '  readonly open: boolean;',
    '  readonly policyEntity: string;',
    '  readonly spec: ListSpec;',
    '  /** Filter that holds the id of another record, and the resource of that record. */',
    '  readonly references: Readonly<Record<string, string>>;',
    '  /** What the schema says about a field. */',
    '  readonly notes: Readonly<Record<string, string>>;',
    '  readonly service: {',
    '    findAll(query: ListQuery): Promise<{ readonly items: readonly { readonly id: string }[]; readonly total: number }>;',
    '    aggregate(query: AggregateQuery): Promise<unknown>;',
    '  };',
    '  readonly tools: { trends(raw: Raw): Promise<unknown>; pivot(raw: Raw): Promise<unknown> };',
    '}',
    '',
    'export function askResources(modules: ModuleRef): readonly AskResource[] {',
    '  return [',
    ...entities.map(e => entry(e, entities)),
    '  ];',
    '}',
  ));
}
