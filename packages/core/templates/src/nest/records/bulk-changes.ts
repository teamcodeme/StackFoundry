/** Changes to many records in one transaction (ADR 0070): request bodies and the service methods behind them. */
import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { enumImport } from '../entity/types.js';
import { recordToolsOf } from './model.js';

const bodyClass = (e: EntityModel, item: string, what: string, method: string) => lines(
  `/** One item of ${method} /api/${e.resource}/bulk: the record's id, and ${what}. */`,
  `export class Bulk${e.name}${item}Item extends ${item === 'Update' ? 'Update' : 'Create'}${e.name}Dto {`,
  "  @api.ApiProperty({ type: 'string', format: 'uuid' })",
  "  @v.IsUUID('all')",
  '  id!: string;',
  '}',
  '',
  `export class Bulk${e.name}${item}Dto {`,
  `  @api.ApiProperty({ type: [Bulk${e.name}${item}Item], minItems: 1, maxItems: 100 })`,
  '  @v.IsArray()',
  '  @v.ArrayMinSize(1)',
  '  @v.ArrayMaxSize(100)',
  "  @v.ArrayUnique((item: { id?: unknown } | null) => item?.id, { message: 'items must not name a record twice' })",
  '  @v.ValidateNested({ each: true })',
  `  @Type(() => Bulk${e.name}${item}Item)`,
  `  items!: Bulk${e.name}${item}Item[];`,
  '}',
);

/** dto/bulk-<entity>.dto.generated.ts */
export function bulkChangesDto(e: EntityModel, m: ProjectModel): string {
  const t = recordToolsOf(e, m);
  if (!t.changeMany && !t.replaceMany) return file(lines(GENERATED_TS, `// ${e.name} records cannot be changed, so there is nothing to change in bulk.`, 'export {};'));
  const enums = t.transitions.filter(x => x.enumName !== undefined);
  return file(lines(
    GENERATED_TS,
    "import * as api from '@nestjs/swagger';",
    "import { Type } from 'class-transformer';",
    "import * as v from 'class-validator';",
    ...[...new Map(enums.map(x => [x.enumName!, enumImport(x.enumName!, x.enumKebab!)])).values()],
    t.replaceMany ? `import { Create${e.name}Dto } from './create-${e.kebab}.dto.generated.js';` : undefined,
    t.changeMany ? `import { Update${e.name}Dto } from './update-${e.kebab}.dto.generated.js';` : undefined,
    '',
    t.changeMany ? lines(bodyClass(e, 'Update', 'the properties to change', 'PATCH'), '') : undefined,
    t.replaceMany ? lines(bodyClass(e, 'Replace', 'its new content', 'PUT'), '') : undefined,
    t.transitions.length ? lines(
      `/** The fields that say which state a ${e.name} is in, and their values. */`,
      `export const ${e.name.toUpperCase()}_STATES = {`,
      ...t.transitions.map(x => `  ${x.field}: ${x.enumName === undefined ? '[true, false]' : `Object.values(${x.enumName})`},`),
      '} as const;',
      '',
      `/** Body of POST /api/${e.resource}/bulk-transition. */`,
      `export class ${e.name}TransitionDto {`,
      "  @api.ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 100, uniqueItems: true })",
      '  @v.IsArray()',
      '  @v.ArrayMinSize(1)',
      '  @v.ArrayMaxSize(100)',
      '  @v.ArrayUnique()',
      "  @v.IsUUID('all', { each: true })",
      '  ids!: string[];',
      '',
      `  @api.ApiProperty({ enum: Object.keys(${e.name.toUpperCase()}_STATES) })`,
      `  @v.IsIn(Object.keys(${e.name.toUpperCase()}_STATES))`,
      `  field!: keyof typeof ${e.name.toUpperCase()}_STATES;`,
      '',
      '  /** The new value of the field. */',
      '  @api.ApiProperty({ oneOf: [{ type: \'string\' }, { type: \'boolean\' }] })',
      '  @v.IsDefined()',
      '  to!: unknown;',
      '',
      '  /** Values the field may have now. A record in another state fails the request (409). */',
      "  @api.ApiPropertyOptional({ type: 'array', minItems: 1, items: { oneOf: [{ type: 'string' }, { type: 'boolean' }] } })",
      '  @v.IsOptional()',
      '  @v.IsArray()',
      '  @v.ArrayMinSize(1)',
      '  @v.ArrayMaxSize(100)',
      '  from?: unknown[];',
      '',
      '  /** Why, for the audit log. It stays there, so write no personal data. */',
      "  @api.ApiPropertyOptional({ type: 'string', maxLength: 500 })",
      '  @v.IsOptional()',
      '  @v.IsString()',
      '  @v.MaxLength(500)',
      '  remarks?: string;',
      '}',
    ) : undefined,
  ));
}

export interface BulkContext { readonly owned: boolean; readonly fieldPolicy: boolean; readonly scopeArg: string; readonly remoteCall: string | undefined }

/** Methods of the generated service. They use change() and overwrite(), the same steps a single PATCH and PUT take. */
export function bulkServiceMethods(e: EntityModel, m: ProjectModel, o: BulkContext): string | undefined {
  const t = recordToolsOf(e, m);
  const R = `${e.name}ResponseDto`;
  const STATES = `${e.name.toUpperCase()}_STATES`;
  const many = (name: string, item: string, dto: string, mode: string, step: string, text: string) => lines(
    '',
    `  /** ${text} */`,
    `  async ${name}(items: readonly Bulk${e.name}${item}Item[]): Promise<${R}[]> {`,
    `    const changes: { id: string; dto: ${dto} }[] = [];`,
    `    for (const { id, ...${o.fieldPolicy ? 'body' : 'dto'} } of items) {`,
    o.fieldPolicy ? "      const dto = await this.writable(body, 'update');" : undefined,
    `      validate${e.name}(dto, ${q(mode)});`,
    o.remoteCall ? `  ${o.remoteCall}` : undefined,
    '      changes.push({ id, dto });',
    '    }',
    '    await this.uow.run(async manager => {',
    '      await this.repository.lock(manager, changes.map(change => change.id));',
    `      for (const { id, dto } of changes) await this.${step}(manager, id, dto);`,
    `    }${o.scopeArg});`,
    '    return this.changed(changes.map(change => change.id));',
    '  }',
  );
  const out = [
    t.changeMany ? many('updateMany', 'Update', `Update${e.name}Dto`, 'update', 'change', 'Bulk change (PATCH), all or nothing: every body is checked first, then one transaction changes them all (at most 100).') : undefined,
    t.replaceMany ? many('replaceMany', 'Replace', `Create${e.name}Dto`, 'create', 'overwrite', 'Bulk replace (PUT), all or nothing.') : undefined,
    t.changeMany || t.replaceMany ? lines(
      '',
      '  /** Audits a bulk change and returns the records in the order of the request. */',
      `  protected async changed(ids: readonly string[]): Promise<${R}[]> {`,
      '    for (const id of ids) {',
      "      await this.audit.change('update', RESOURCE, id);",
      '    }',
      `    const out: ${R}[] = [];`,
      '    for (const id of ids) out.push(await this.findOne(id));',
      '    return out;',
      '  }',
    ) : undefined,
    t.transitions.length ? lines(
      '',
      '  /** Moves records to another state in one transaction: all of them, or none. The audit log keeps the states and the remarks. */',
      `  async transition({ ids, field, to, from, remarks }: ${e.name}TransitionDto): Promise<${R}[]> {`,
      `    const states: readonly unknown[] = ${STATES}[field];`,
      '    for (const value of [to, ...(from ?? [])]) {',
      '      if (!states.includes(value)) throw new BadRequestException(`${field} must be one of ${states.join(\', \')}`);',
      '    }',
      o.fieldPolicy ? lines(
        '    // Not dropped silently, as in a PATCH: the field is all this request is about.',
        '    const refused = [...readOnlyFields(POLICY_ENTITY, currentRoles(`${POLICY_ENTITY}:update`)), ...hiddenFields(POLICY_ENTITY, currentRoles(`${POLICY_ENTITY}:read`))];',
        "    if (refused.includes(field)) throw new ForbiddenException(`You may not change '${field}'.`);",
      ) : undefined,
      '    const before = await this.uow.run(async manager => {',
      '      await this.repository.lock(manager, ids);',
      '      const found: unknown[] = [];',
      '      for (const id of ids) {',
      `        const entity = await this.load(id, manager${o.owned ? ", 'update'" : ''});`,
      '        const state: unknown = entity[field];',
      "        if (from && !from.includes(state)) throw new ConflictException(`${field} of ${id} is ${String(state)}, so it cannot become ${String(to)}.`);",
      `        Object.assign(entity, { [field]: to }${e.features.audited ? ', this.stamp()' : ''});`,
      `        await manager.save(${e.name}, entity);`,
      '        found.push(state);',
      '      }',
      '      return found;',
      `    }${o.scopeArg});`,
      '    for (const [i, id] of ids.entries()) {',
      "      await this.audit.change('transition', RESOURCE, id, { field, from: before[i] ?? null, to, ...(remarks ? { remarks } : {}) });",
      '    }',
      `    const out: ${R}[] = [];`,
      '    for (const id of ids) out.push(await this.findOne(id));',
      '    return out;',
      '  }',
    ) : undefined,
  ].filter(x => x !== undefined);
  return out.length ? out.join('\n') : undefined;
}
