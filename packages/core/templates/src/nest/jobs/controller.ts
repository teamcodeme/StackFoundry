/** The HTTP side of scheduled jobs (ADR 0071): the API for administrators and the call for an external scheduler. */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';
import { JOB_STATUSES, jobsRoute } from './model.js';

/** apps/api/src/jobs/jobs.controller.generated.ts */
export function jobsController(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const r = jobsRoute(m);
  return file(`${GENERATED_TS}
// Scheduled jobs over HTTP (ADR 0071). ${r.role} lists and starts jobs. An external scheduler has a token of its own that can
// only run what is due anyway, so a stolen token cannot start a job at another time.
import { createHash, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Controller, Get, Headers, HttpCode, NotFoundException, Param, Post, Query, UnauthorizedException } from '@nestjs/common';
import * as api from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.generated.js';
import { currentContext } from '../common/request-context/request-context.generated.js';
import { loadConfig } from '../config/configuration.generated.js';
import { Public, RequirePermission${multi ? ', TenantScope' : ''} } from '../security/decorators.generated.js';
import type { JobDefinition } from './job.types.generated.js';
import { JobRunner, type JobRunStatus, type JobRunView, type JobView } from './job-runner.generated.js';

const STATUSES: readonly string[] = [${JOB_STATUSES.map(s => `'${s}'`).join(', ')}];${multi ? '\nconst UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;' : ''}

function only(query: Record<string, unknown>, ...names: string[]): Record<string, string | undefined> {
  for (const [name, value] of Object.entries(query)) {
    if (!names.includes(name)) throw new BadRequestException(\`Unknown parameter '\${name}'.\`);
    if (typeof value !== 'string') throw new BadRequestException(\`Parameter '\${name}' must be given once.\`);
  }
  return query as Record<string, string | undefined>;
}

@api.ApiTags('${multi ? 'Platform' : 'Admin'}')
@api.ApiBearerAuth()${multi ? "\n@TenantScope('none')" : ''}
@Controller('${r.controller}')
export class JobsController {
  constructor(private readonly runner: JobRunner, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('${r.permission}')
  @api.ApiOkResponse({ description: 'Every job with its next time, its waiting and running runs, and its last result' })
  list(): Promise<JobView[]> {
    return this.runner.list();
  }

  @Get(':name/runs')
  @RequirePermission('${r.permission}')
  @api.ApiOkResponse({ description: 'Runs of a job, newest first' })
  runs(@Param('name') name: string, @Query() query: Record<string, unknown>): Promise<JobRunView[]> {
    this.job(name);
    const { limit = '50', status } = only(query, 'limit', 'status');
    if (!/^\\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) throw new BadRequestException("Parameter 'limit' must be 1 to 100.");
    if (status !== undefined && !STATUSES.includes(status)) throw new BadRequestException(\`Parameter 'status' must be one of \${STATUSES.join(', ')}.\`);
    return this.runner.runs(name, Number(limit), status as JobRunStatus | undefined);
  }

  @Post(':name/run')
  @HttpCode(202)
  @RequirePermission('${r.permission}')
  @api.ApiAcceptedResponse({ description: 'The runs that wait now; a run that already waited is not added again' })
  async run(@Param('name') name: string, @Query() query: Record<string, unknown>): Promise<{ queued: number; ids: string[] }> {
    ${multi ? 'const job = ' : ''}this.job(name);${multi ? `
    const { tenant } = only(query, 'tenant');
    if (tenant !== undefined && !job.forEachTenant) throw new BadRequestException('This job does not run for a tenant.');
    if (tenant !== undefined && !UUID.test(tenant)) throw new BadRequestException("Parameter 'tenant' must be the id of a tenant.");` : '\n    only(query);'}
    const ids = await this.runner.request(name, currentContext()?.principal?.subject ?? ''${multi ? ', tenant' : ''});${multi ? "\n    if (tenant !== undefined && ids.length === 0) throw new NotFoundException('There is no active tenant with this id.');" : ''}
    await this.audit.security('jobs.run', 'success', { job: name${multi ? ', tenant: tenant ?? null' : ''} });
    return { queued: ids.length, ids };
  }

  private job(name: string): JobDefinition {
    const job = this.runner.find(name);
    if (!job) throw new NotFoundException('There is no job with this name.');
    return job;
  }
}

@api.ApiTags('Jobs')${multi ? "\n@TenantScope('none')" : ''}
@Controller('jobs')
export class JobsTriggerController {
  private readonly token = loadConfig().jobs.triggerToken;

  constructor(private readonly runner: JobRunner, private readonly audit: AuditService) {}

  /** Off (404) unless JOBS_TRIGGER_TOKEN is set. Answers when the runs have ended. */
  @Post('run-due')
  @HttpCode(200)
  @Public()
  @api.ApiHeader({ name: 'X-Jobs-Token', required: true })
  @api.ApiOkResponse({ description: 'What the runs that were due came to' })
  async runDue(@Headers('x-jobs-token') given: unknown): Promise<{ succeeded: number; failed: number; skipped: number }> {
    if (this.token === undefined) throw new NotFoundException();
    if (typeof given !== 'string' || !same(given, this.token)) {
      await this.audit.security('jobs.trigger', 'failure');
      throw new UnauthorizedException('The token of the external scheduler is missing or wrong.');
    }
    return this.runner.runDue();
  }
}

/** Compares digests, so that neither the time nor the length tells anything about the token. */
function same(a: string, b: string): boolean {
  const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}
`);
}

/** apps/api/src/jobs/jobs.module.generated.ts */
export function jobsModule(): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { UnitOfWork } from '../database/unit-of-work.generated.js';
import { JobRunner } from './job-runner.generated.js';
import { JobsController, JobsTriggerController } from './jobs.controller.generated.js';

@Module({ controllers: [JobsController, JobsTriggerController], providers: [JobRunner, UnitOfWork], exports: [JobRunner] })
export class JobsModule {}
`);
}
