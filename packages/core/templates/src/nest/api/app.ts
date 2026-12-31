import { hasBroadcast } from '../broadcast/model.js';
import { entityClasses, type EnumModel, type ProjectModel } from '../model.js';
import { GENERATED_TS, SCAFFOLD_TS, file, jsdoc, lines, q } from '../shared/code.js';
import { hasSystemStatus } from '../observability/status.js';
import { repeatableRoutes } from '../offline/model.js';
import { fileRoutePattern } from '../storage/storage.js';

const entityImport = (m: ProjectModel, name: string, kebab: string, what: string, from = './') =>
  `import { ${what} } from '${from}modules/${m.domain}/entities/${kebab}/${name === what ? `models/${kebab}.entity.generated.js` : `${kebab}.module.js`}';`;

/** modules/<domain>/enums/<enum>.enum.generated.ts */
export function enumFile(en: EnumModel): string {
  return file(lines(
    GENERATED_TS,
    jsdoc(en.doc),
    `export enum ${en.name} {`,
    ...en.values.map(v => lines(jsdoc([v.doc, v.value !== v.name ? `Display value: ${v.value}` : undefined].filter(Boolean).join('\n') || undefined, '  '), `  ${v.name} = ${q(v.name)},`)),
    '}',
  ));
}

/** app.module.generated.ts — wires config, database, security, audit, health and every entity module. */
export function appModuleGenerated(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { TypeOrmModule } from '@nestjs/typeorm';",
    "import { loadConfig } from './config/configuration.generated.js';",
    "import { dataSourceOptions } from './database/data-source.generated.js';",
    "import { SecurityModule } from './security/security.module.generated.js';",
    "import { AuditModule } from './audit/audit.module.generated.js';",
    m.cache ? "import { CacheModule } from './cache/cache.module.generated.js';" : undefined,
    m.messaging ? "import { MessagingModule } from './messaging/messaging.module.generated.js';" : undefined,
    m.search ? "import { SearchModule } from './search/search.module.generated.js';" : undefined,
    m.storage ? "import { StorageModule } from './storage/storage.module.generated.js';" : undefined,
    m.observability.metering ? "import { UsageModule } from './observability/usage.module.generated.js';" : undefined,
    hasBroadcast(m) ? "import { BroadcastModule } from './broadcast/broadcast.module.generated.js';" : undefined,
    m.jobs ? "import { JobsModule } from './jobs/jobs.module.generated.js';" : undefined,
    hasSystemStatus(m) && "import { SystemStatusModule } from './observability/system-status.module.generated.js';",
    m.documents ? "import { DocumentsModule } from './documents/documents.module.generated.js';" : undefined,
    m.graphql ? "import { GraphqlModule } from './graphql/graphql.module.generated.js';" : undefined,
    m.offline ? "import { SyncModule } from './sync/sync.module.generated.js';" : undefined,
    m.ask ? "import { AskModule } from './ask/ask.module.generated.js';" : undefined,
    m.grpc ? "import { GrpcModule } from './grpc/grpc.module.generated.js';" : undefined,
    m.topology?.references?.length ? "import { FederationModule } from './federation/federation.module.generated.js';" : undefined,
    "import { HealthModule } from './health/health.module.generated.js';",
    m.tenancy.mode !== 'single' ? "import { TenancyModule } from './tenancy/tenancy.module.generated.js';" : undefined,
    m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? "import { TenantDatabasesModule } from './database/tenant-databases.generated.js';" : undefined,
    m.frontend ? "import { AccountModule } from './account/account.module.generated.js';" : undefined,
    m.identity ? "import { IdentityModule } from './identity/identity.module.generated.js';" : undefined,
    ...m.entities.map(e => entityImport(m, e.name, e.kebab, `${e.name}Module`)),
    '',
    '@Module({',
    '  imports: [',
    '    TypeOrmModule.forRootAsync({ useFactory: () => dataSourceOptions(loadConfig().database) }),',
    '    AuditModule,',
    m.cache ? '    CacheModule,' : undefined,
    m.messaging ? '    MessagingModule,' : undefined,
    m.search ? '    SearchModule,' : undefined,
    m.storage ? '    StorageModule,' : undefined,
    m.observability.metering ? '    UsageModule,' : undefined,
    hasBroadcast(m) ? '    BroadcastModule,' : undefined,
    m.jobs ? '    JobsModule,' : undefined,
    hasSystemStatus(m) && '    SystemStatusModule,',
    m.documents ? '    DocumentsModule,' : undefined,
    m.topology?.references?.length ? '    FederationModule,' : undefined,
    m.graphql ? '    GraphqlModule,' : undefined,
    m.ask ? '    AskModule,' : undefined,
    m.offline ? '    SyncModule,' : undefined,
    m.grpc ? '    GrpcModule,' : undefined,
    '    SecurityModule,',
    '    HealthModule,',
    m.tenancy.mode !== 'single' ? '    TenancyModule,' : undefined,
    m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? '    TenantDatabasesModule,' : undefined,
    m.frontend ? '    AccountModule,' : undefined,
    m.identity ? '    IdentityModule,' : undefined,
    ...m.entities.map(e => `    ${e.name}Module,`),
    '  ],',
    '})',
    'export class GeneratedAppModule {}',
  ));
}

export function appModuleCustom(): string {
  return file(`${SCAFFOLD_TS}
// Your root module. Add your own modules next to the generated ones.
import { Module } from '@nestjs/common';
import { GeneratedAppModule } from './app.module.generated.js';

@Module({ imports: [GeneratedAppModule] })
export class AppModule {}
`);
}

export function mainFile(): string {
  return file(`${SCAFFOLD_TS}
import 'reflect-metadata';
import { AppModule } from './app.module.js';
import { bootstrap } from './bootstrap/bootstrap.generated.js';

await bootstrap(AppModule);
`);
}

/** common/validation/validation-options.generated.ts: one strictness for every body, also those checked outside a route. */
export function validationOptions(): string {
  return file(`${GENERATED_TS}
import type { ValidationPipeOptions } from '@nestjs/common';

/** Strict input: unknown properties are refused, nothing is converted silently, and errors never repeat the input. */
export const VALIDATION: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
  validationError: { target: false, value: false },
};
`);
}

/** bootstrap/bootstrap.generated.ts — HTTP hardening lives here so it is upgraded by regeneration. */
export function bootstrapFile(m: ProjectModel): string {
  const write = m.offline ? ', write: writeHeaders(request)' : '';
  return file(`${GENERATED_TS}
// Fastify + NestJS with the security baseline (ADR 0013): security headers, strict CORS, body limits, strict input
// validation, problem+json errors, request ids, no-store caching and API docs only outside production.
import { Logger, ValidationPipe, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { loadConfig } from '../config/configuration.generated.js';
import { ProblemFilter } from '../common/errors/problem.filter.generated.js';
import { VALIDATION } from '../common/validation/validation-options.generated.js';
import { appLogger, logRequests } from '../observability/logging.generated.js';${m.messagePack ? "\nimport { useMessagePack } from '../common/messagepack/negotiation.generated.js';" : ''}${hasSystemStatus(m) ? "\nimport { SystemStatusService } from '../observability/system-status.generated.js';" : ''}
import { requestIdFrom, runWithContext${m.observability.metering || m.offline ? ', type RequestContext' : ''} } from '../common/request-context/request-context.generated.js';${m.observability.metering ? "\nimport { UsageMeter } from '../observability/usage-meter.generated.js';" : ''}${m.observability.metrics ? "\nimport { labelEnvironment, observeRequest, startMetricsServer, startStatsdExporter } from '../observability/metrics.generated.js';" : ''}${m.observability.tracing ? "\nimport { startTracing, traceRequests } from '../observability/tracing.generated.js';" : ''}

export async function createApp(module: Type<unknown>): Promise<NestFastifyApplication> {
  const config = loadConfig();
  const adapter = new FastifyAdapter({
    bodyLimit: config.bodyLimitBytes,
    // Trust exactly TRUST_PROXY hops, never all: the client address is the entry the outermost trusted proxy wrote.
    trustProxy: config.trustProxy > 0 ? (_address: string, hop: number) => hop < config.trustProxy : false,
    maxParamLength: 200,
    logger: false,
    return503OnClosing: true,
  });
  const fastify = adapter.getInstance();${m.storage ? `
  // Object storage (ADR 0050): file uploads are raw bodies, accepted only on PUT /api/<resource>/<id>/<field>.
  // Every other route keeps JSON only, so an unexpected media type is still 415 there.
  const FILE_ROUTE = /${fileRoutePattern(m)}/;
  const isFile = (request: { method: string; url: string }): boolean => request.method === 'PUT' && FILE_ROUTE.test(request.url.split('?')[0]!);
  fastify.addContentTypeParser('*', { parseAs: 'buffer' }, (request, body, done) => {
    if (isFile(request)) { done(null, body); return; }
    done(Object.assign(new Error('Unsupported Media Type'), { statusCode: 415 }), undefined);
  });` : ''}${m.messagePack ? `
  // MessagePack next to JSON (ADR 0075).
  useMessagePack(fastify${m.storage ? ', isFile' : ''});` : ''}
${m.offline ? `  // Writes of one record that offline clients may send again (ADR 0077). Elsewhere the headers mean nothing: one request
  // there can write many records.
  const REPEATABLE = ${repeatableRoutes(m)};
  const writeHeaders = (request: { method: string; url: string; headers: Readonly<Record<string, unknown>> }): RequestContext['write'] => {
    if (request.method === 'GET' || !REPEATABLE.test(request.url.split('?')[0]!)) return undefined;
    const header = (name: string): string | undefined => { const value = request.headers[name]; return typeof value === 'string' ? value : undefined; };
    return { key: header('idempotency-key'), ifMatch: header('if-match') };
  };
` : ''}  fastify.addHook('onRequest', (request, reply, done) => {
    const requestId = requestIdFrom(request.headers['x-request-id']);
    void reply.header('x-request-id', requestId);
    void reply.header('cache-control', 'no-store');
${m.observability.metering ? `    const context: RequestContext = { requestId, ip: request.ip${write} };
    // Usage metering (ADR 0055) reads what the guards verified from the same context once the response is sent.
    (request as unknown as { usageContext?: RequestContext }).usageContext = context;
    runWithContext(context, done);` : '    runWithContext({ requestId, ip: request.ip' + write + ' }, done);'}
  });${m.observability.tracing ? `
  // A server span per request (ADR 0033), active for the handler and the transactions it opens.
  traceRequests(fastify, config.tracing);` : ''}${m.observability.metrics ? `
  // Request metrics by route template (never the raw URL, so ids cannot explode the label set).
  fastify.addHook('onResponse', (request, reply, done) => {
    observeRequest(request.method, request.routeOptions.url ?? 'unmatched', reply.statusCode, reply.elapsedTime / 1000);
    done();
  });` : ''}
  const logger = appLogger(config.log);${m.observability.metrics ? `
  labelEnvironment(config.log.environment);` : ''}
  logRequests(fastify, config.log, logger);
  const app = await NestFactory.create<NestFastifyApplication>(module, adapter, { logger });
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: config.apiDocs
        ? { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] }
        : { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
    },
    hsts: { maxAge: 31_536_000, includeSubDomains: true },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
  });
  app.enableCors(config.corsOrigins.length
    ? { origin: [...config.corsOrigins], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ${JSON.stringify(['authorization', 'content-type', 'x-request-id', ...(m.tenancy.mode !== 'single' ? [m.tenancy.header.toLowerCase()] : []), ...(m.grpc ? ['x-grpc-web', 'x-user-agent'] : []), ...(m.offline ? ['idempotency-key', 'if-match'] : [])]).replace(/"/g, "'").replace(/,/g, ', ')}, exposedHeaders: ['x-request-id'], credentials: false, maxAge: 600 }
    : { origin: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe(VALIDATION));
  app.useGlobalFilters(new ProblemFilter());${hasSystemStatus(m) ? `
  const system = app.get(SystemStatusService, { strict: false });
  fastify.addHook('onResponse', (_request, reply, done) => {
    // A stream lasts minutes and is not a slow answer.
    if (!String(reply.getHeader('content-type') ?? '').startsWith('text/event-stream')) system.record(reply.statusCode, reply.elapsedTime);
    done();
  });` : ''}${m.observability.metering ? `
  const meter = app.get(UsageMeter);
  fastify.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions.url;
    // Health probes are not usage; unmatched paths share one counter, so random URLs cannot grow the table.
    if (!route?.startsWith('/api/health/')) meter.record(\`\${request.method} \${route ?? 'unmatched'}\`, reply.statusCode, reply.elapsedTime, (request as unknown as { usageContext?: RequestContext }).usageContext);
    done();
  });` : ''}
  app.enableShutdownHooks();
  if (config.apiDocs) {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder()
      .setTitle(${q(m.title + ' API')})
      .setVersion('1.0.0')
      .addBearerAuth()
      .build());
    SwaggerModule.setup('api/docs', app, document);
  }
  return app;
}

export async function bootstrap(module: Type<unknown>): Promise<NestFastifyApplication> {
  const config = loadConfig();${m.observability.tracing ? `
  // Before the app is created, so the first requests are traced. Queued spans are flushed when the server closes.
  const tracing = startTracing(config.tracing, undefined, config.log.environment);` : ''}
  const app = await createApp(module);${m.observability.tracing ? `
  if (tracing) {
    new Logger('Bootstrap').log(\`Tracing to \${new URL(config.tracing.endpoint!).origin} (sample ratio \${config.tracing.sampleRatio})\`);
  }` : ''}
  await app.listen({ port: config.port, host: config.host });
  new Logger('Bootstrap').log(\`Listening on \${config.host}:\${config.port} (\${config.env})\`);${m.observability.metrics ? `
  if (config.metrics.enabled) {
    await startMetricsServer(config.metrics);
    new Logger('Bootstrap').log(\`Metrics on \${config.metrics.host}:\${config.metrics.port}/metrics\`);
  }
  if (config.metrics.statsd) {
    startStatsdExporter(config.metrics.statsd);
    new Logger('Bootstrap').log(\`DogStatsD metrics to \${config.metrics.statsd.host}:\${config.metrics.statsd.port} every \${config.metrics.statsd.intervalMs} ms\`);
  }` : ''}
  return app;
}
`);
}

/** database/data-source.generated.ts — one place for TypeORM options (app and migration CLI). */
export function dataSource(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    '// schema synchronisation is always off: the schema changes only through reviewed migrations.',
    "import { DataSource, type DataSourceOptions } from 'typeorm';",
    "import { loadDatabaseConfig, type AppConfig } from '../config/configuration.generated.js';",
    "import { AuditLogEntry } from '../audit/audit-log.entity.generated.js';",
    "import { MIGRATIONS } from './migrations/index.generated.js';",
    m.tenancy.mode !== 'single' ? "import { Tenant, TenantMember } from '../tenancy/tenant.entity.generated.js';" : undefined,
    ...m.entities.map(e => `import { ${entityClasses(e).join(', ')} } from '../modules/${m.domain}/entities/${e.kebab}/models/${e.kebab}.entity.generated.js';`),
    '',
    `export const ENTITIES = [AuditLogEntry, ${[...(m.tenancy.mode !== 'single' ? ['Tenant', 'TenantMember'] : []), ...m.entities.flatMap(entityClasses)].join(', ')}];`,
    '',
    "export function dataSourceOptions(database: AppConfig['database']): DataSourceOptions {",
    '  return {',
    "    type: 'postgres',",
    '    url: database.url,',
    '    ssl: database.ssl ? { rejectUnauthorized: database.sslRejectUnauthorized } : false,',
    '    entities: ENTITIES,',
    '    migrations: MIGRATIONS,',
    '    migrationsRun: database.migrationsRun,',
    "    migrationsTransactionMode: 'each',",
    '    synchronize: false,',
    '    logging: false,',
    "    extra: { max: database.poolSize, statement_timeout: database.statementTimeoutMs, application_name: " + q(m.name + '-api') + ' },',
    '  };',
    '}',
    '',
    '/** Used by `npm run migration:run`: needs only the database settings. */',
    'export default new DataSource(dataSourceOptions(loadDatabaseConfig()));',
  ));
}

/** health/health.controller.generated.ts + health.module.generated.ts */
export function healthController(documents = false): string {
  return file(`${GENERATED_TS}
// Liveness and readiness probes. Public, and they reveal nothing beyond up/down.
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiTags } from '@nestjs/swagger';
import type { DataSource } from 'typeorm';
import { Public, TenantScope } from '../security/decorators.generated.js';${documents ? "\nimport { MongoStore } from '../documents/mongo-store.generated.js';" : ''}

@ApiTags('Health')
@TenantScope('none')
@Controller('health')
export class HealthController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource${documents ? ', private readonly documents: MongoStore' : ''}) {}

  @Get('live')
  @Public()
  live(): { status: 'up' } {
    return { status: 'up' };
  }

  @Get('ready')
  @Public()
  async ready(): Promise<{ status: 'up' }> {
    try {
      await this.dataSource.query('SELECT 1');${documents ? "\n      if (!(await this.documents.ping())) throw new Error('document store down');" : ''}
      return { status: 'up' };
    } catch {
      throw new ServiceUnavailableException('Not ready.');
    }
  }
}
`);
}

export function healthModule(): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.generated.js';

@Module({ controllers: [HealthController] })
export class HealthModule {}
`);
}

/**
 * apps/api/src/database/unit-of-work.generated.ts — every data access runs in one transaction from here. In shared
 * tenancy it sets the transaction-local `app.tenant_id` that the row-level security policies read, in schema tenancy
 * the transaction-local search_path to the tenant's schema, on the same connection as the queries; in database tenancy
 * it opens the transaction in the tenant's own database; tenant-owned work
 * without a selected tenant is refused (fail closed).
 */
export function unitOfWork(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  // Tracing with messaging (ADR 0033): the request's traceparent goes into the transaction for the outbox trigger.
  const traced = m.observability.tracing && m.messaging !== undefined;
  return file(lines(
    GENERATED_TS,
    m.tenancy.mode === 'shared' && m.entities.some(e => e.features.federated)
      ? "import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';"
      : shared
        ? "import { Injectable, InternalServerErrorException } from '@nestjs/common';"
        : "import { Injectable } from '@nestjs/common';",
    "import { InjectDataSource } from '@nestjs/typeorm';",
    "import type { DataSource, EntityManager } from 'typeorm';",
    shared ? "import { currentContext } from '../common/request-context/request-context.generated.js';" : undefined,
    m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? "import { TenantDataSources } from './tenant-databases.generated.js';" : undefined,
    traced ? "import { recordTraceparent } from '../observability/tracing.generated.js';" : undefined,
    '',
    m.tenancy.mode === 'shared' && m.entities.some(e => e.features.federated) ? lines(
      'const MAX_FEDERATED_TENANTS = 1000;',
      'const TENANT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
      '',
    ) : undefined,
    '/** `tenant`: tenant-owned data (needs a tenant in shared tenancy). `global`: shared reference data. */',
    "export type DataScope = 'tenant' | 'global';",
    '',
    '@Injectable()',
    'export class UnitOfWork {',
    m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid'
      ? '  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly tenants: TenantDataSources) {}'
      : '  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}',
    '',
    m.tenancy.mode === 'database' ? lines(
      "  async run<T>(work: (manager: EntityManager) => Promise<T>, scope: DataScope = 'tenant'): Promise<T> {",
      "    if (scope === 'global') return this.dataSource.transaction(work);",
      '    const tenantId = currentContext()?.tenant?.id;',
      "    // The tenant guard selects a tenant for every tenant route; reaching here without one is a wiring bug.",
      "    if (!tenantId) throw new InternalServerErrorException('No tenant context.');",
      "    // Database per tenant (ADR 0023): the tenant's own database; no other tenant's tables are reachable from it.",
      '    return (await this.tenants.get(tenantId)).transaction(work);',
      '  }',
    ) : m.tenancy.mode === 'hybrid' ? lines(
      "  async run<T>(work: (manager: EntityManager) => Promise<T>, scope: DataScope = 'tenant'): Promise<T> {",
      '    const tenant = currentContext()?.tenant;',
      "    // The tenant guard selects a tenant for every tenant route; reaching here without one is a wiring bug.",
      "    if (scope === 'tenant' && !tenant) throw new InternalServerErrorException('No tenant context.');",
      "    // Hybrid tenancy (ADR 0058): the pool for shared tenants and global data, the tenant's own database when",
      "    // dedicated. RLS applies in both, so app.tenant_id is set either way.",
      "    const source = scope === 'tenant' && tenant?.placement === 'dedicated' ? await this.tenants.get(tenant.id) : this.dataSource;",
      "    if (scope === 'tenant' && tenant?.placement !== 'dedicated' && tenant?.placement !== 'shared') throw new InternalServerErrorException('No tenant placement.');",
      '    return source.transaction(async manager => {',
      "      if (tenant) await manager.query(\"SELECT set_config('app.tenant_id', $1, true)\", [tenant.id]);",
      traced ? '      await recordTraceparent(manager);' : undefined,
      '      return work(manager);',
      '    });',
      '  }',
    ) : shared ? lines(
      "  async run<T>(work: (manager: EntityManager) => Promise<T>, scope: DataScope = 'tenant'): Promise<T> {",
      '    const tenantId = currentContext()?.tenant?.id;',
      "    // The tenant guard selects a tenant for every tenant route; reaching here without one is a wiring bug.",
      "    if (scope === 'tenant' && !tenantId) throw new InternalServerErrorException('No tenant context.');",
      '    return this.dataSource.transaction(async manager => {',
      m.tenancy.mode === 'schema'
        // Schema per tenant (ADR 0022): the tenant's tables are found through the transaction-local search_path.
        // Without a tenant the path is the default one, where no tenant-owned table exists: queries fail closed.
        ? `      if (tenantId) await manager.query("SELECT set_config('search_path', $1, true)", [\`"\${tenantSchema(tenantId)}", public\`]);`
        : `      if (tenantId) await manager.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);`,
      traced ? '      await recordTraceparent(manager);' : undefined,
      '      return work(manager);',
      '    });',
      '  }',
      m.tenancy.mode === 'shared' && m.entities.some(e => e.features.federated) ? lines(
        '',
        '  /**',
        '   * @Federated reads (ADR 0053): a read-only transaction without a selected tenant, in which row-level security',
        "   * opens only the tables' federated policies, and only for `tenantIds`. Writes are impossible in it.",
        '   */',
        '  runFederated<T>(tenantIds: readonly string[], work: (manager: EntityManager) => Promise<T>): Promise<T> {',
        '    return this.dataSource.transaction(async manager => {',
        "      await manager.query('SET TRANSACTION READ ONLY');",
        "      await manager.query(\"SELECT set_config('app.federated', 'on', true), set_config('app.federated_tenants', $1, true)\", [tenantIds.join(',')]);",
        '      return work(manager);',
        '    });',
        '  }',
        '',
        '  /** The tenants of a federated read: the ids asked for (all active), or every active tenant; at most 1000. */',
        '  async federatedTenants(raw: unknown): Promise<string[]> {',
        "    if (raw !== undefined && typeof raw !== 'string') throw new BadRequestException('tenants must be one comma-separated list of tenant ids.');",
        "    const asked = raw === undefined || raw === '' ? undefined : raw.split(',');",
        "    if (asked && (asked.length > MAX_FEDERATED_TENANTS || new Set(asked).size !== asked.length || asked.some(id => !TENANT_UUID.test(id)))) throw new BadRequestException(`tenants must be at most ${MAX_FEDERATED_TENANTS} different tenant ids.`);",
        '    const rows: { id: string }[] = await this.dataSource.query(',
        "      \"SELECT id FROM tenant WHERE status = 'active' AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) ORDER BY id LIMIT $2\",",
        '      [asked ? asked.map(id => id.toLowerCase()) : null, MAX_FEDERATED_TENANTS + 1],',
        '    );',
        "    if (asked && rows.length !== asked.length) throw new BadRequestException('Every tenant must exist and be active.');",
        "    if (rows.length > MAX_FEDERATED_TENANTS) throw new BadRequestException(`There are more than ${MAX_FEDERATED_TENANTS} active tenants: choose some with ?tenants=.`);",
        '    return rows.map(r => r.id);',
        '  }',
      ) : undefined,
      m.tenancy.mode === 'schema' ? lines(
        '}',
        '',
        'const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;',
        '',
        '/**',
        ' * The PostgreSQL schema of a tenant: `t_` + the 32 hex digits of its id (the registry stores the same name as a',
        ' * generated column). Only ids the tenant guard resolved reach here; anything else is refused, never quoted.',
        ' */',
        'export function tenantSchema(tenantId: string): string {',
        "  if (!TENANT_ID.test(tenantId)) throw new InternalServerErrorException('Invalid tenant context.');",
        "  return 't_' + tenantId.replace(/-/g, '');",
      ) : undefined,
    ) : lines(
      "  run<T>(work: (manager: EntityManager) => Promise<T>, _scope: DataScope = 'tenant'): Promise<T> {",
      traced
        ? '    return this.dataSource.transaction(async manager => { await recordTraceparent(manager); return work(manager); });'
        : '    return this.dataSource.transaction(work);',
      '  }',
    ),
    '}',
  ));
}
