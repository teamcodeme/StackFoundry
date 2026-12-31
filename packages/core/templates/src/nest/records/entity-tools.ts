/** The record tools of one entity (ADR 0069): the service that describes it to RecordTools, and its endpoints. */
import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { SRC } from '../entity/types.js';
import { recordToolsOf } from './model.js';
import { RECORD_TOOL_SCHEMAS, toolOperations, toolStatus, type ToolMethod, type ToolOperation } from './operations.js';

const UP = (e: EntityModel) => e.name.toUpperCase();
const list = (values: readonly string[]) => `[${values.map(q).join(', ')}]`;
const object = (values: object) => `{ ${Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${literal(v)}`).join(', ')} }`;
function literal(v: unknown): string {
  if (typeof v === 'string') return q(v);
  if (Array.isArray(v)) return `[${v.map(literal).join(', ')}]`;
  return v !== null && typeof v === 'object' ? object(v) : String(v);
}
const rows = (name: string, values: readonly object[]) => (values.length ? lines(`      ${name}: [`, ...values.map(v => `        ${object(v)},`), '      ],') : `      ${name}: [],`);

/** services/<entity>-tools.service.generated.ts */
export function toolsService(e: EntityModel, m: ProjectModel): string {
  const t = recordToolsOf(e, m);
  const R = `${e.name}ResponseDto`;
  const cached = m.cache !== undefined && t.personal.length > 0;
  const files = t.personal.some(p => p.rule === 'file');
  const views = t.timeline && e.features.trackViews;
  return file(lines(
    GENERATED_TS,
    `import { Injectable${t.clone ? ', ValidationPipe' : ''} } from '@nestjs/common';`,
    `import { UnitOfWork } from '${SRC}database/unit-of-work.generated.js';`,
    `import { AuditService } from '${SRC}audit/audit.service.generated.js';`,
    cached ? `import { CacheService } from '${SRC}cache/cache.service.generated.js';` : undefined,
    files ? `import { ObjectStorage } from '${SRC}storage/object-storage.generated.js';` : undefined,
    `import type { ListQuery } from '${SRC}common/query/list-query.generated.js';`,
    `import { RecordTools } from '${SRC}common/records/record-tools.generated.js';`,
    t.clone ? `import { VALIDATION } from '${SRC}common/validation/validation-options.generated.js';` : undefined,
    views ? `import { currentRoles, isAllowed } from '${SRC}security/policies/policies.generated.js';` : undefined,
    `import { ${e.name} } from '../models/${e.kebab}.entity.generated.js';`,
    t.clone ? `import { Create${e.name}Dto } from '../dto/create-${e.kebab}.dto.generated.js';` : undefined,
    `import type { ${R} } from '../dto/${e.kebab}-response.dto.generated.js';`,
    `import { ${[`${UP(e)}_LIST_SPEC`, views ? `${UP(e)}_PERMISSIONS` : '', 'POLICY_ENTITY', 'RESOURCE'].filter(Boolean).join(', ')} } from '../constants/${e.kebab}.constants.generated.js';`,
    `import { ${e.name}Service } from './${e.kebab}.service.js';`,
    '',
    `/** Record tools of ${e.name}. They read and create through ${e.name}Service, so what you override there holds here too. */`,
    '@Injectable()',
    `export class ${e.name}ToolsService extends RecordTools<${e.name}, ${R}> {`,
    '  constructor(',
    `    private readonly service: ${e.name}Service,`,
    '    uow: UnitOfWork,',
    '    audit: AuditService,',
    cached ? '    private readonly cache: CacheService,' : undefined,
    files ? '    private readonly storage: ObjectStorage,' : undefined,
    '  ) {',
    '    super({',
    `      entity: ${e.name},`,
    `      name: ${q(e.name)},`,
    '      resource: RESOURCE,',
    '      policyEntity: POLICY_ENTITY,',
    `      scope: ${q(e.scope)},`,
    `      list: ${UP(e)}_LIST_SPEC,`,
    `      owned: ${e.policy.rows === 'owner'},`,
    `      drafts: ${e.features.draftable},`,
    rows('columns', t.columns),
    `      suggest: ${list(t.suggest)},`,
    `      unique: ${list(t.unique)},`,
    `      mustChange: ${list(t.mustChange)},`,
    rows('dependents', t.impact ? t.dependents : []),
    rows('personal', t.personal),
    '    }, uow, audit);',
    '  }',
    '',
    `  protected find(id: string): Promise<${R}> {`,
    '    return this.service.findOne(id);',
    '  }',
    '',
    `  protected rows(query: ListQuery): Promise<${R}[]> {`,
    '    return this.service.findRows(query);',
    '  }',
    t.clone ? lines(
      '',
      `  protected override copy(source: ${R}): Record<string, unknown> {`,
      '    return {',
      ...t.copied.map(([name, value]) => `      ${name}: ${value},`),
      '    };',
      '  }',
      '',
      `  protected override async createFrom(body: Record<string, unknown>): Promise<${R}> {`,
      `    return this.service.create(await new ValidationPipe(VALIDATION).transform(body, { type: 'body', metatype: Create${e.name}Dto }) as Create${e.name}Dto);`,
      '  }',
    ).replace('copy(source:', t.copied.length ? 'copy(source:' : 'copy(_source:') : undefined,
    views ? lines(
      '',
      '  protected override seen(id: string): Promise<{ receiver: string; seenAt: string | null }[]> | undefined {',
      `    return isAllowed(currentRoles(${UP(e)}_PERMISSIONS.update), ${UP(e)}_PERMISSIONS.update) ? this.service.receipts(id) : undefined;`,
      '  }',
    ) : undefined,
    cached ? lines('', '  protected override async changed(): Promise<void> {', `    await this.cache.changed(RESOURCE, ${q(e.scope)});`, '  }') : undefined,
    files ? lines('', '  protected override async removeFile(key: string): Promise<void> {', '    await this.storage.remove(key);', '  }') : undefined,
    '}',
  ));
}

const PROBLEMS = {
  invalid: "  @api.ApiBadRequestResponse({ description: 'Invalid input' })",
  token: "  @api.ApiUnauthorizedResponse({ description: 'Missing or invalid token' })",
  denied: "  @api.ApiForbiddenResponse({ description: 'Not allowed' })",
  missing: "  @api.ApiNotFoundResponse({ description: 'Not found' })",
  taken: "  @api.ApiConflictResponse({ description: 'A unique value is taken' })",
  busy: "  @api.ApiServiceUnavailableResponse({ description: 'Too many exports are running' })",
};

/** Return type of the endpoints that do not return the record or a file. */
const RESULT_TYPES: Partial<Record<ToolMethod, string>> = {
  autocomplete: '{ field: string; values: string[] }', checkUnique: '{ field: string; available: boolean }',
  impact: 'Impact', timeline: 'Timeline', anonymize: '{ id: string; fields: string[]; records: number }',
};

function endpoint(op: ToolOperation, e: EntityModel): string {
  const id = "@Param('id', new ParseUUIDPipe()) id: string";
  const R = `${e.name}ResponseDto`;
  const query = op.query.length > 0 || op.filters !== 'none';
  const parameters = [op.record ? id : '', op.name === 'clone' ? '@Body() body?: unknown' : '', query ? '@Query() query: Record<string, unknown>' : ''].filter(Boolean).join(', ');
  const args = [op.record ? 'id' : '', op.name === 'clone' ? 'body' : '', query ? 'query' : ''].filter(Boolean).join(', ');
  const ok = op.result === 'record' ? `  @api.ApiCreatedResponse({ type: ${R} })`
    : op.result === 'file' ? `  @api.ApiOkResponse({ description: ${q(op.resultText)} })`
      : `  @api.ApiOkResponse({ description: ${q(op.resultText)}, schema: ${literal(RECORD_TOOL_SCHEMAS[op.result])} })`;
  return lines(
    '',
    `  @${op.method === 'GET' ? 'Get' : 'Post'}(${q(op.path)})`,
    `  @RequirePermission(${UP(e)}_PERMISSIONS.${op.action})`,
    op.method === 'POST' && toolStatus(op) === 200 ? '  @HttpCode(200)' : undefined,
    `  @api.ApiOperation({ summary: ${q(op.summary)} })`,
    ...op.query.map(p => `  @api.ApiQuery({ name: ${q(p.name)}, required: ${p.required}, schema: ${literal(p.schema)}, description: ${q(p.description)} })`),
    op.filters !== 'none' ? `  @${e.name}ListQuery()` : undefined,
    op.name === 'clone' ? "  @api.ApiBody({ required: false, schema: { type: 'object' }, description: 'Values that differ from the original, as in a create' })" : undefined,
    ok,
    PROBLEMS.invalid, PROBLEMS.token, PROBLEMS.denied,
    op.record ? PROBLEMS.missing : undefined,
    op.name === 'clone' ? PROBLEMS.taken : undefined,
    op.name === 'export' ? PROBLEMS.busy : undefined,
    ...(op.name === 'export' ? [
      `  async export(${parameters}): Promise<StreamableFile> {`,
      '    const { stream, type, filename } = await this.tools.export(query);',
      '    return new StreamableFile(stream, { type, disposition: `attachment; filename="${filename}"` });',
    ] : [
      `  ${op.name}(${parameters}): Promise<${RESULT_TYPES[op.name] ?? R}> {`,
      `    return this.tools.${op.name}(${args});`,
    ]),
    '  }',
  );
}

/** controllers/<entity>-tools.controller.generated.ts */
export function toolsController(e: EntityModel, m: ProjectModel): string {
  const operations = toolOperations(e, m);
  const has = (name: ToolMethod) => operations.some(op => op.name === name);
  const shared = m.tenancy.mode !== 'single';
  const named = (names: readonly (string | false)[]) => names.filter(Boolean).join(', ');
  return file(lines(
    GENERATED_TS,
    `import { ${named([has('clone') && 'Body', 'Controller', 'Get', has('anonymize') && 'HttpCode', operations.some(op => op.record) && 'Param, ParseUUIDPipe', operations.some(op => op.method === 'POST') && 'Post', 'Query', 'StreamableFile'])} } from '@nestjs/common';`,
    "import * as api from '@nestjs/swagger';",
    `import { RequirePermission${shared && e.scope === 'global' ? ', TenantScope' : ''} } from '${SRC}security/decorators.generated.js';`,
    has('impact') || has('timeline') ? `import type { ${named([has('impact') && 'Impact', has('timeline') && 'Timeline'])} } from '${SRC}common/records/record-tools.generated.js';` : undefined,
    `import { ${e.name}ToolsService } from '../services/${e.kebab}-tools.service.generated.js';`,
    has('clone') ? `import { ${e.name}ResponseDto } from '../dto/${e.kebab}-response.dto.generated.js';` : undefined,
    `import { ${e.name}ListQuery } from '../dto/${e.kebab}-query.dto.generated.js';`,
    `import { ${UP(e)}_PERMISSIONS } from '../constants/${e.kebab}.constants.generated.js';`,
    '',
    `/** Record tools of ${e.name} (ADR 0069). They always need a signed-in caller, also where reading is public. */`,
    `@api.ApiTags(${q(e.name)})`,
    '@api.ApiBearerAuth()',
    shared ? (e.scope === 'global'
      ? `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: false, description: 'Tenant id; optional for shared reference data' })\n@TenantScope('global')`
      : `@api.ApiHeader({ name: ${q(m.tenancy.header)}, required: true, description: 'Tenant id (a tenant you are a member of)' })`) : undefined,
    `@Controller(${q(e.resource)})`,
    `export class ${e.name}ToolsController {`,
    `  constructor(private readonly tools: ${e.name}ToolsService) {}`,
    ...operations.map(op => endpoint(op, e)),
    '}',
  ));
}
