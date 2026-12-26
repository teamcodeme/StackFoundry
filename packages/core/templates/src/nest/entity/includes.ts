import { OWNER_PROPERTY, type EntityModel, type ProjectModel, type RelationModel } from '../model.js';
import { lines, q } from '../shared/code.js';
import { ownerMany, ownerSingle } from './types.js';

/**
 * Relations a read may expand with `?include=` (ADR 0049): the owner sides this entity's responses already show as
 * `{ id }` references, pointing at another relational entity of the same API.
 */
export function includableRelations(e: EntityModel, m: ProjectModel): RelationModel[] {
  return e.relations.filter(r => (ownerSingle(r) || ownerMany(r)) && m.entities.some(x => x.name === r.target));
}

/** The entities expand() loads. */
export function includeTargets(e: EntityModel, m: ProjectModel): EntityModel[] {
  return [...new Set(includableRelations(e, m).map(r => r.target))].map(name => m.entities.find(x => x.name === name)!);
}

/** constants file: relation name -> the read permission of its target, or null when the target is publicly readable. */
export function includesConstant(e: EntityModel, m: ProjectModel): string | undefined {
  const rels = includableRelations(e, m);
  if (!rels.length) return undefined;
  const targets = includeTargets(e, m);
  return lines(
    '',
    '/** Relations `?include=` may expand (ADR 0049), with the permission needed to read each target (null: public). */',
    `export const ${e.name.toUpperCase()}_INCLUDES: Readonly<Record<string, string | null>> = {`,
    ...rels.map(r => {
      const t = targets.find(x => x.name === r.target)!;
      return `  ${r.name}: ${t.publicActions.includes('read') ? 'null' : q(`${t.kebab}:read`)},`;
    }),
    '};',
  );
}

/** Imports the service needs for expand(), besides the target models: the include helpers and the target mappers. */
export function includesImports(e: EntityModel, m: ProjectModel, src: string): string[] {
  if (!includableRelations(e, m).length) return [];
  return [
    `import { expandRefs, includeIds, withoutKeys } from '${src}common/query/list-query.generated.js';`,
    ...includeTargets(e, m).filter(t => t.name !== e.name).map(t => `import { to${t.name}Response } from '../../${t.kebab}/mappers/${t.kebab}.mapper.generated.js';`),
  ];
}

/**
 * Service method: loads the records named by `include` in one query per relation and shows each exactly as the
 * target's own read would for this caller: its row scope (rows: owner) and its hidden fields apply. A related
 * record the caller may not see stays a plain `{ id }` reference.
 */
export function expandMethod(e: EntityModel, m: ProjectModel, scopeArg: string): string | undefined {
  const rels = includableRelations(e, m);
  if (!rels.length) return undefined;
  const targets = includeTargets(e, m);
  return lines(
    '',
    '  /** `?include=` (ADR 0049): the named relations shown as full records, loaded after the (cached) read. */',
    '  async expand<T extends object>(items: readonly T[], include: readonly string[]): Promise<T[]> {',
    '    if (include.length === 0 || items.length === 0) return [...items];',
    '    return this.uow.run(async manager => {',
    '      const out = items.map(item => ({ ...item }) as Record<string, unknown>);',
    ...rels.map(r => {
      const t = targets.find(x => x.name === r.target)!;
      const owned = t.policy.rows === 'owner';
      // The target's own many-to-many references are not loaded here: they are left out rather than shown empty.
      const drop = t.relations.filter(ownerMany).map(x => q(x.name));
      return lines(
        `      if (include.includes(${q(r.name)})) {`,
        `        const ids = includeIds(out, ${q(r.name)});`,
        owned ? `        const owner = currentRowOwner(${q(t.kebab)}, 'read');` : undefined,
        `        const rows = ids.length ? await manager.getRepository(${t.name}).findBy({ id: In(ids)${owned ? `, ...(owner !== undefined ? { ${OWNER_PROPERTY}: owner } : {})` : ''} }) : [];`,
        `        const hidden = hiddenFields(${q(t.kebab)}, currentRoles(${q(`${t.kebab}:read`)}));`,
        `        expandRefs(out, ${q(r.name)}, new Map(rows.map(row => [row.id, withoutKeys(redact(to${t.name}Response(row), hidden), [${drop.join(', ')}])])));`,
        '      }',
      );
    }),
    '      return out as T[];',
    `    }${scopeArg});`,
    '  }',
  );
}
