import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { ASK_PERMISSION, MAX_QUESTION_LENGTH } from './model.js';

/** apps/api/src/ask/ask.service.generated.ts */
export function askService(): string {
  return file(`${GENERATED_TS}
// Questions in plain language (ADR 0076): asks the model for a plan, checks it, and runs it as the caller.
import { BadRequestException, Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { loadConfig } from '../config/configuration.generated.js';
import { parseAggregateQuery, parseListQuery } from '../common/query/list-query.generated.js';
import { currentRoles, hiddenFields, isAllowed } from '../security/policies/policies.generated.js';
import { AskModel, ModelError, type AskPrompt } from './ask.model.generated.js';
import { INSTRUCTIONS, askMessage, describeResources, parsePlan, planSchema, requestUrl, type AskAction, type AskPlan, type VisibleResource } from './ask.plan.generated.js';
import { askResources, type AskResource } from './ask.resources.generated.js';

/** Records a condition on another resource may match; their ids become a filter. */
const MAX_RELATED_RECORDS = 100;
/** Matches no record: ids are random. */
const NO_RECORD = '00000000-0000-0000-0000-000000000000';

export interface AskAnswer {
  readonly answerable: boolean;
  /** How the question was understood, or why it cannot be answered. Written by the model. */
  readonly note: string;
  readonly action: AskAction | null;
  /** The request that gives the same result without a model. */
  readonly request: { readonly method: 'GET'; readonly url: string } | null;
  /** What that request answers. */
  readonly result: unknown;
}

const reason = (err: BadRequestException): string => {
  const body = err.getResponse();
  const message = typeof body === 'object' ? (body as { message?: unknown }).message : body;
  return (Array.isArray(message) ? message.join(' ') : String(message)).slice(0, 1000);
};

@Injectable()
export class AskService implements OnModuleInit {
  private readonly logger = new Logger(AskService.name);
  private readonly config = loadConfig().ask;
  private resources: readonly AskResource[] = [];
  private running = 0;

  constructor(private readonly modules: ModuleRef, private readonly model: AskModel) {}

  onModuleInit(): void { this.resources = askResources(this.modules); }

  async ask(question: string, timeZone = 'UTC'): Promise<AskAnswer> {
    if (!this.model.ready) throw new ServiceUnavailableException('Questions are not set up on this server.');
    if (this.running >= this.config.concurrency) throw new ServiceUnavailableException('Too many questions are being answered. Try again in a moment.');
    this.running++;
    try {
      return await this.answer(question, timeZone);
    } finally {
      this.running--;
    }
  }

  private async answer(question: string, timeZone: string): Promise<AskAnswer> {
    const visible = this.visible();
    const message = askMessage(question, timeZone);
    const prompt = { instructions: INSTRUCTIONS, resources: describeResources(visible), schema: planSchema(visible) };
    const signal = AbortSignal.timeout(this.config.timeoutMs);
    let text = await this.plan({ ...prompt, message }, signal);
    for (let attempt = 1; text !== null; attempt++) {
      try {
        const plan = parsePlan(text);
        return plan.answerable ? await this.run(plan, visible) : { answerable: false, note: plan.note, action: null, request: null, result: null };
      } catch (err) {
        // A mistake in the plan: the API says what is wrong, and the model may correct it once.
        if (!(err instanceof BadRequestException)) throw err;
        if (attempt === 2) throw new UnprocessableEntityException('The question could not be turned into a request. Ask it in another way.');
        text = await this.plan({ ...prompt, message: \`\${message}\\n\\nYou answered this before:\\n\${text.slice(0, 8000)}\\n\\nThe API refused it: \${reason(err)}\\nAnswer again without this mistake.\` }, signal);
      }
    }
    return { answerable: false, note: 'The model declined this question.', action: null, request: null, result: null };
  }

  /** The resources the caller may read, without the fields they may not see. */
  private visible(): readonly VisibleResource[] {
    return this.resources.flatMap(of => {
      const roles = currentRoles(of.permission);
      return of.open || isAllowed(roles, of.permission) ? [{ of, hidden: hiddenFields(of.policyEntity, roles) }] : [];
    });
  }

  private async plan(prompt: AskPrompt, signal: AbortSignal): Promise<string | null> {
    const start = performance.now();
    try {
      const { text, ...usage } = await this.model.plan(prompt, signal);
      // Never the question: it may name people.
      this.logger.log({ message: 'Question planned', ...usage, milliseconds: Math.round(performance.now() - start) });
      return text;
    } catch (err) {
      if (!(err instanceof ModelError)) throw err;
      this.logger.warn({ message: 'Question failed', cause: signal.aborted ? 'timeout' : err.message, milliseconds: Math.round(performance.now() - start) });
      throw new ServiceUnavailableException('The model did not answer. Try again in a moment.');
    }
  }

  private async run(plan: AskPlan, visible: readonly VisibleResource[]): Promise<AskAnswer> {
    const target = this.named(plan.resource, visible);
    const parameters: Record<string, string | string[]> = { ...plan.parameters };
    for (const { parameter, parameters: filters } of plan.related) {
      const reference = Object.hasOwn(target.of.references, parameter) && !target.hidden.includes(parameter) ? target.of.references[parameter] : undefined;
      if (reference === undefined) throw new BadRequestException(\`'\${parameter.slice(0, 64)}' does not refer to another resource.\`);
      const name = \`\${parameter}.in\`;
      if (name in parameters) throw new BadRequestException(\`Parameter '\${name}' may be given only once.\`);
      parameters[name] = await this.ids(this.named(reference, visible), filters);
    }
    return {
      answerable: true, note: plan.note, action: plan.action,
      request: { method: 'GET', url: requestUrl(target.of.resource, plan.action, parameters) },
      result: await this.read(target, plan.action, parameters),
    };
  }

  private named(resource: string, visible: readonly VisibleResource[]): VisibleResource {
    const found = visible.find(r => r.of.resource === resource);
    if (!found) throw new BadRequestException(\`There is no resource '\${resource.slice(0, 64)}'.\`);
    return found;
  }

  private read({ of, hidden }: VisibleResource, action: AskAction, parameters: Readonly<Record<string, string | string[]>>): Promise<unknown> {
    switch (action) {
      case 'list': return of.service.findAll(parseListQuery(parameters, of.spec, hidden));
      case 'aggregate': return of.service.aggregate(parseAggregateQuery(parameters, of.spec, hidden));
      case 'trends': return of.tools.trends(parameters);
      case 'pivot': return of.tools.pivot(parameters);
    }
  }

  /** The ids of the records that match, for a filter on a reference to them. */
  private async ids({ of, hidden }: VisibleResource, filters: Readonly<Record<string, string | string[]>>): Promise<string> {
    if (Object.keys(filters).length === 0) throw new BadRequestException('An entry of related needs at least one filter.');
    if (['page', 'size', 'sort'].some(name => name in filters)) throw new BadRequestException('An entry of related takes filters only.');
    const size = Math.min(MAX_RELATED_RECORDS, of.spec.maxPageSize);
    const { items, total } = await of.service.findAll(parseListQuery({ ...filters, size: String(size) }, of.spec, hidden));
    // A part of them would give a wrong result that looks right.
    if (total > size) throw new UnprocessableEntityException(\`The question matches \${total} \${of.resource}, and at most \${size} can be used. Be more specific.\`);
    return items.length ? items.map(item => item.id).join(',') : NO_RECORD;
  }
}
`);
}

/** apps/api/src/ask/ask.controller.generated.ts */
export function askController(m: ProjectModel): string {
  const limited = m.security.rateLimiting;
  return file(lines(
    GENERATED_TS,
    '// POST /api/ask (ADR 0076). Reads only, with the permissions of the caller.',
    "import { Body, Controller, HttpCode, Post } from '@nestjs/common';",
    "import * as api from '@nestjs/swagger';",
    limited && "import { Throttle } from '@nestjs/throttler';",
    "import { IsNotEmpty, IsOptional, IsString, IsTimeZone, MaxLength } from 'class-validator';",
    limited && "import { loadConfig } from '../config/configuration.generated.js';",
    "import { RequirePermission } from '../security/decorators.generated.js';",
    "import { AskService, type AskAnswer } from './ask.service.generated.js';",
    '',
    limited && '/** Questions per client and minute (AI_REQUESTS_PER_MINUTE): each one costs money and seconds. */\nconst ASK_LIMIT = loadConfig().ask.perMinute;\n',
    'export class AskDto {',
    `  @api.ApiProperty({ maxLength: ${MAX_QUESTION_LENGTH}, example: 'How many were made last month?' })`,
    `  @IsString() @IsNotEmpty() @MaxLength(${MAX_QUESTION_LENGTH})`,
    '  question!: string;',
    '',
    "  @api.ApiPropertyOptional({ example: 'Asia/Colombo', description: 'Time zone of the person who asks (default UTC)' })",
    '  @IsOptional() @IsTimeZone()',
    '  timeZone?: string;',
    '}',
    '',
    "@api.ApiTags('ask')",
    '@api.ApiBearerAuth()',
    "@Controller('ask')",
    'export class AskController {',
    '  constructor(private readonly service: AskService) {}',
    '',
    '  @Post()',
    '  @HttpCode(200)',
    limited && '  @Throttle({ default: { limit: ASK_LIMIT, ttl: 60_000 } })',
    `  @RequirePermission(${q(ASK_PERMISSION)})`,
    "  @api.ApiOperation({ summary: 'A question in plain language, answered with a list or a report' })",
    '  ask(@Body() body: AskDto): Promise<AskAnswer> {',
    '    return this.service.ask(body.question, body.timeZone);',
    '  }',
    '}',
  ));
}

/** apps/api/src/ask/ask.module.generated.ts */
export function askModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { AskController } from './ask.controller.generated.js';",
    "import { AskModel } from './ask.model.generated.js';",
    "import { AskService } from './ask.service.generated.js';",
    '',
    '@Module({',
    '  controllers: [AskController],',
    '  providers: [AskService, { provide: AskModel, useFactory: () => new AskModel(loadConfig().ask) }],',
    '})',
    'export class AskModule {}',
  ));
}
