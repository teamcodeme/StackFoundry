/** The HTTP side of broadcasts (ADR 0073). */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';
import { BROADCAST_PERMISSION, DELIVERY_STATUSES, broadcastTargets } from './model.js';

/** apps/api/src/broadcast/broadcast.controller.generated.ts */
export function broadcastController(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Broadcasts over HTTP (ADR 0073), for ${m.tenancy.platformRole} only: save one record in many tenants, and see what came of it.
import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import * as api from '@nestjs/swagger';
import * as v from 'class-validator';
import { RequirePermission, TenantScope } from '../security/decorators.generated.js';
import { BroadcastService, type BroadcastView, type DeliveryStatus, type DeliveryView } from './broadcast.service.generated.js';

const STATUSES: readonly string[] = [${DELIVERY_STATUSES.map(s => `'${s}'`).join(', ')}];

export class BroadcastDto {
  @api.ApiProperty({ description: 'The unique field that says which record is meant in each tenant' })
  @v.IsString()
  match!: string;

  @api.ApiProperty({ type: Object, description: 'The whole record, as for a create. A tenant that has it gets it replaced.' })
  @v.IsObject()
  record!: object;

  @api.ApiPropertyOptional({ type: [String], format: 'uuid', minItems: 1, maxItems: 1000, uniqueItems: true, description: 'Default: every active tenant' })
  @v.IsOptional()
  @v.IsArray()
  @v.ArrayMinSize(1)
  @v.ArrayMaxSize(1000)
  @v.ArrayUnique()
  @v.IsUUID('all', { each: true })
  tenants?: string[];
}

/** One text value of each allowed parameter. */
function only(query: Record<string, unknown>, ...names: string[]): Record<string, string | undefined> {
  for (const [name, value] of Object.entries(query)) {
    if (!names.includes(name)) throw new BadRequestException(\`Unknown parameter '\${name}'.\`);
    if (typeof value !== 'string') throw new BadRequestException(\`Parameter '\${name}' must be given once.\`);
  }
  return query as Record<string, string | undefined>;
}

function limitOf(raw: string, max: number): number {
  if (!/^\\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new BadRequestException(\`Parameter 'limit' must be 1 to \${max}.\`);
  return Number(raw);
}

@api.ApiTags('Platform')
@api.ApiBearerAuth()
@TenantScope('none')
@Controller('platform/broadcasts')
export class BroadcastsController {
  constructor(private readonly broadcasts: BroadcastService) {}

  @Get()
  @RequirePermission('${BROADCAST_PERMISSION}')
  @api.ApiOkResponse({ description: 'Broadcasts, newest first, with the number of tenants at each point' })
  list(@Query() query: Record<string, unknown>): Promise<BroadcastView[]> {
    return this.broadcasts.list(limitOf(only(query, 'limit').limit ?? '20', 100));
  }

  @Get(':id')
  @RequirePermission('${BROADCAST_PERMISSION}')
  @api.ApiOkResponse({ description: 'One broadcast' })
  find(@Param('id', ParseUUIDPipe) id: string): Promise<BroadcastView> {
    return this.broadcasts.find(id);
  }

  @Get(':id/deliveries')
  @RequirePermission('${BROADCAST_PERMISSION}')
  @api.ApiOkResponse({ description: 'The result for each tenant. For the next page, send the last tenantId as after.' })
  deliveries(@Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, unknown>): Promise<DeliveryView[]> {
    const { limit = '100', after, status } = only(query, 'limit', 'after', 'status');
    if (status !== undefined && !STATUSES.includes(status)) throw new BadRequestException(\`Parameter 'status' must be one of \${STATUSES.join(', ')}.\`);
    if (after !== undefined && !v.isUUID(after)) throw new BadRequestException("Parameter 'after' must be the id of a tenant.");
    return this.broadcasts.deliveries(id, limitOf(limit, 1000), after, status as DeliveryStatus | undefined);
  }

  @Post(':id/retry')
  @HttpCode(202)
  @RequirePermission('${BROADCAST_PERMISSION}')
  @api.ApiAcceptedResponse({ description: 'The tenants that failed or were skipped wait again' })
  retry(@Param('id', ParseUUIDPipe) id: string): Promise<BroadcastView> {
    return this.broadcasts.retry(id);
  }
}

@api.ApiBearerAuth()
@TenantScope('none')
@Controller()
export class BroadcastRequestController {
  constructor(private readonly broadcasts: BroadcastService) {}
${broadcastTargets(m).map(({ entity: e }) => `
  @Post('${e.resource}/broadcast')
  @HttpCode(202)
  @api.ApiTags('${e.name}')
  @RequirePermission('${BROADCAST_PERMISSION}')
  @api.ApiAcceptedResponse({ description: 'Stored; each tenant gets the record within seconds' })
  @api.ApiBadRequestResponse({ description: 'Invalid input' })
  ${e.camel}(@Body() body: BroadcastDto): Promise<BroadcastView> {
    return this.broadcasts.request('${e.resource}', body.match, body.record, body.tenants);
  }
`).join('')}}
`);
}

/** apps/api/src/broadcast/broadcast.module.generated.ts */
export function broadcastModule(): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { UnitOfWork } from '../database/unit-of-work.generated.js';
import { BroadcastRequestController, BroadcastsController } from './broadcast.controller.generated.js';
import { BroadcastService } from './broadcast.service.generated.js';

@Module({ controllers: [BroadcastsController, BroadcastRequestController], providers: [BroadcastService, UnitOfWork] })
export class BroadcastModule {}
`);
}
