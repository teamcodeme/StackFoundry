import { auxiliaryTables, type EntityModel, type ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { grpcReferences, referenceGrpcVariable, referenceUrlVariable, referencedServices } from '../federation/references.js';

const API = '../../../apps/api/src/';
const entityPath = (m: ProjectModel, e: EntityModel, sub: string) => `${API}modules/${m.domain}/entities/${e.kebab}/${sub}`;

/** Every role the entity policies name, without the platform role: a token with all of them can do everything. */
export function adminRoles(m: ProjectModel): string[] {
  const roles = new Set<string>(['ROLE_ADMIN']);
  for (const e of m.entities) {
    for (const r of Object.values(e.policy.roles)) for (const role of r ?? []) roles.add(role);
    if (e.policy.rows === 'owner') e.policy.rowsBypass.forEach(role => roles.add(role));
    for (const f of e.fields) [...(f.access?.read ?? []), ...(f.access?.write ?? [])].forEach(role => roles.add(role));
  }
  roles.delete(m.tenancy.platformRole);
  return [...roles].sort();
}

/** Entity and join tables of the entities that match, sorted. */
const tablesOf = (m: ProjectModel, pick: (e: EntityModel) => boolean): string[] =>
  [...m.entities.filter(pick).map(e => e.table), ...m.entities.filter(pick).flatMap(auxiliaryTables)].sort();

/** tests/generated/support/test-app.ts — boots the real app against PostgreSQL with a test token issuer. */
export function testApp(m: ProjectModel): string {
  const mode = m.auth.mode;
  const shared = m.tenancy.mode !== 'single';
  const perSchema = m.tenancy.mode === 'schema';
  const perDatabase = m.tenancy.mode === 'database';
  const hybrid = m.tenancy.mode === 'hybrid';
  // Cross-service references (ADR 0035): a local stub stands in for the other services.
  const remoteServices = referencedServices(m);
  const grpcRefs = grpcReferences(m);
  const testRole = m.name.replace(/-/g, '_') + '_rls_test';
  const rolesClaim = mode === 'keycloak' ? '{ realm_access: { roles } }' : '{ roles }';
  return file(`${GENERATED_TS}
// Boots the generated API in-process (Fastify inject, no network port) against the PostgreSQL in DATABASE_URL,
// with a throwaway token issuer for the ${mode} auth profile. Each test file runs in its own process.${shared ? `
// ${perSchema ? 'Schema' : perDatabase ? 'Database' : 'Shared'} tenancy: migrations run as the DATABASE_URL owner, then the API connects as a separate login role without
// BYPASSRLS (${testRole}, created here; DATABASE_URL needs CREATEROLE${perDatabase ? ' and CREATEDB' : ''}), so ${perSchema ? 'it owns no schema and creates tenant schemas only through\n// provision_tenant_schema()' : perDatabase ? 'it owns no database: tenant databases are created by the tenant\n// migrator (as the owner), which grants this role CONNECT and data rights only' : 'row-level security is really enforced'}.
// Every token is made a member of a fresh test tenant unless told otherwise, and requests carry its ${m.tenancy.header}.` : ''}
import 'reflect-metadata';
import { ${shared ? 'createHash, ' : ''}randomBytes, randomUUID } from 'node:crypto';
${mode === 'jwt' ? '' : "import { createServer, type Server } from 'node:http';\nimport type { AddressInfo } from 'node:net';"}
${mode === 'jwt' ? "import { SignJWT, type JWTPayload } from 'jose';" : "import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from 'jose';"}
import type { NestFastifyApplication } from '@nestjs/platform-fastify';${grpcRefs ? `
import { Server as GrpcServer, ServerCredentials, status as grpcStatus, type ServerUnaryCall, type UntypedServiceImplementation, type sendUnaryData } from '@grpc/grpc-js';` : ''}
import type { DataSource } from 'typeorm';${m.documents ? `
import { MongoStore } from '../../../apps/api/src/documents/mongo-store.generated.js';
import { DOCUMENT_COLLECTIONS } from '../../../apps/api/src/documents/collections.generated.js';` : ''}

export interface Response {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface TokenOptions extends JWTPayload {
  expiresIn?: string;${shared ? `
  /** Tenant to make the subject a member of (default: the test tenant); false = no membership. */
  member?: string | false;
  /** Roles in that tenant (default: the token roles). */
  tenantRoles?: readonly string[];` : ''}
}

export interface TestApp {
  readonly app: NestFastifyApplication;
  /** Owner connection for fixtures and assertions${shared ? ' (bypasses row-level security)' : ''}. */
  readonly dataSource: DataSource;${shared ? `
  /** The API's own connection (the RLS-bound login role). */
  readonly appDataSource: DataSource;
  /** The default test tenant: every token is a member, every request sends it. */
  readonly tenantId: string;
  createTenant(status?: 'active' | 'suspended'): Promise<string>;
  /** A token with the platform role and no tenant membership. */
  platformAdmin(): Promise<string>;` : ''}${perDatabase ? `
  /** Owner connection to a tenant's database (default: the test tenant), for fixtures and assertions. */
  tenantDataSource(tenant?: string, options?: { fresh?: boolean }): Promise<DataSource>;
  /** Runs the tenant migrator as the owner: provisions waiting tenants, migrates the others. */
  provisionTenants(): Promise<void>;` : ''}${hybrid ? `
  /** Owner connection to a dedicated tenant's database, for fixtures and assertions. */
  tenantDataSource(tenant: string): Promise<DataSource>;
  /** Hybrid tenancy: gives a tenant its own database at this build's version and marks it dedicated. */
  dedicateTenant(tenant: string): Promise<void>;
  /** Hybrid tenancy: the tenant move tool (tenants:move), as the owner. */
  moveTenant(tenant: string, to: 'shared' | 'dedicated'): Promise<{ rows: Record<string, number> }>;` : ''}
  token(roles?: readonly string[], claims?: TokenOptions): Promise<string>;
  /** A token with a valid shape signed by an untrusted key. */
  foreignToken(): Promise<string>;
  request(method: string, url: string, options?: { token?: string | undefined; body?: unknown; headers?: Record<string, string>; raw?: string${shared ? '; tenant?: string | null' : ''} }): Promise<Response>;
  /** Every role the policies name (ROLE_ADMIN, configured roles, row bypass and field roles): full access to the data. */
  admin(claims?: TokenOptions): Promise<string>;
  readonly adminRoles: readonly string[];
  user(): Promise<string>;${remoteServices.length ? `
  /** Stand-in for ${remoteServices.join(', ')} (cross-service references): knows every id except those in missing. */
  readonly remote: RemoteStub;` : ''}
  reset(): Promise<void>;
  close(): Promise<void>;
}

${remoteServices.length ? `export interface RemoteStub {
  /** Ids the stub answers 404 for. */
  readonly missing: Set<string>;
  /** Answer every request with this status instead (403, 502, ...). */
  status: number | undefined;
  /** Requests seen, oldest first. */
  readonly requests: { path: string; authorization: string | undefined }[];
  /** Service-account tokens the stub issued (client credentials at /token, ADR 0046). */
  tokens: number;
}

` : ''}/** Roles that together reach everything the entity policies grant (the platform role excluded). */
const ADMIN_ROLES: readonly string[] = ${JSON.stringify(adminRoles(m)).replace(/"/g, "'").replace(/,/g, ', ')};

const ENTITY_TABLES = ${JSON.stringify(tablesOf(m, () => true))};${perSchema ? `
/** Schema tenancy: tables that live in every tenant schema (the others are in public). */
const TENANT_TABLES: ReadonlySet<string> = new Set(${JSON.stringify(tablesOf(m, e => e.scope === 'tenant'))});` : ''}${perDatabase ? `
/** Database tenancy: tables that live in every tenant database (the others are in the control database). */
const TENANT_TABLES: ReadonlySet<string> = new Set(${JSON.stringify(tablesOf(m, e => e.scope === 'tenant'))});` : ''}

export async function startTestApp(env: Record<string, string> = {}): Promise<TestApp> {
  if (!process.env['DATABASE_URL']) throw new Error('DATABASE_URL must point at a disposable test database');
  process.env['NODE_ENV'] = 'test';
  process.env['DATABASE_SSL'] ??= 'false';
  process.env['DATABASE_MIGRATIONS_RUN'] = 'true';
  process.env['RATE_LIMIT_PER_MINUTE'] ??= '100000';${m.identity ? "\n  process.env['RATE_LIMIT_LOGIN_PER_MINUTE'] ??= '10000';" : ''}
  process.env['API_DOCS_ENABLED'] = 'false';${m.cache ? `
  // The response cache is on only for the suites that ask for it (cache.test.ts): fixtures write to the database directly.
  delete process.env['CACHE_URL'];` : ''}${m.messaging ? `
  // The broker is on only for the suites that ask for it (messaging/outbox.test.ts); the outbox records events anyway.
  delete process.env['MESSAGING_URL'];` : ''}${m.search ? `
  // The search engine is on only for the suites that ask for it (search/search.test.ts); the queue records changes anyway.
  delete process.env['SEARCH_URL'];` : ''}${m.storage ? `
  // Object storage (ADR 0050) is reached only by the suite that asks for it (storage/object-storage.test.ts); the others
  // never upload, so they get a bucket name and an endpoint nothing listens on.
  process.env['STORAGE_BUCKET'] = 'sftest-unused';
  process.env['STORAGE_ENDPOINT'] = 'http://127.0.0.1:9';
  process.env['STORAGE_ACCESS_KEY_ID'] = 'unused';
  process.env['STORAGE_SECRET_ACCESS_KEY'] = 'unused';` : ''}${m.documents ? `
  // Document entities (ADR 0044) live in MongoDB: every test app gets its own database, dropped on close.
  process.env['MONGO_URL'] = process.env['TEST_MONGO_URL'] ?? process.env['MONGO_URL'] ?? '';
  if (!process.env['MONGO_URL']) throw new Error('TEST_MONGO_URL must point at a disposable MongoDB');
  process.env['MONGO_DATABASE'] = 'sftest_' + randomUUID().replace(/-/g, '').slice(0, 16);` : ''}
  Object.assign(process.env, env);
${mode === 'jwt' ? `  const secret = randomBytes(48).toString('base64');
  process.env['JWT_SECRET'] = secret;
  delete process.env['JWT_JWKS_URL'];
  const issuer = process.env['JWT_ISSUER'] ?? ${q(m.name)};
  const audience = process.env['JWT_AUDIENCE'] ?? ${q(m.name + '-api')};
  const key = new TextEncoder().encode(secret);
  const alg = 'HS256';
` : `  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'ES256', use: 'sig' };
  const server: Server = createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const issuer = \`http://127.0.0.1:\${port}${mode === 'keycloak' ? '/realms/test' : ''}\`;
  const audience = ${q(m.name + '-api')};
  process.env['OIDC_ISSUER_URL'] = issuer;
  process.env['OIDC_JWKS_URL'] = \`http://127.0.0.1:\${port}/jwks\`;
  process.env['OIDC_AUDIENCE'] = audience;
${mode === 'keycloak' ? `  process.env['KEYCLOAK_CLIENT_ID'] = audience;\n` : ''}  Object.assign(process.env, env); // explicit settings win, e.g. a real identity provider in integration tests
  const key = privateKey;
  const alg = 'ES256';`}
${shared ? `  // Owner connection: run migrations, create the RLS-bound login role, then point the API at that role.
  const adminUrl = process.env['DATABASE_URL'];
  const { default: dataSource } = await import('${API}database/data-source.generated.js');
  await dataSource.initialize();
  await dataSource.runMigrations();
  const password = createHash('sha256').update('rls-test:' + adminUrl).digest('hex');
  await dataSource.query(\`DO $do$ BEGIN CREATE ROLE "${testRole}" LOGIN NOSUPERUSER NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $do$\`);
  await dataSource.query(\`ALTER ROLE "${testRole}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '\${password}'\`);
  await dataSource.query('GRANT USAGE ON SCHEMA public TO "${testRole}"');
  await dataSource.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${testRole}"');
  await dataSource.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${testRole}"');${perSchema ? `
  // Tenant schemas are created by the owner (provision_tenant_schema is SECURITY DEFINER): the API role gets data
  // rights on them through default privileges, as infrastructure/docker/postgres-init does for "app".
  await dataSource.query('ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO "${testRole}"');
  await dataSource.query('ALTER DEFAULT PRIVILEGES GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${testRole}"');` : ''}${perDatabase ? `
  // Tenant databases: the migrator (owner) creates them and grants this role CONNECT and data rights. Tenants left
  // by an earlier run on this database are brought to the current version first (as after a deployment).
  process.env['TENANT_APP_ROLE'] = '${testRole}';
  const { TenantMigrator } = await import('${API}database/tenant-migrator.generated.js');
  const { TENANT_ENTITIES, tenantDataSourceOptions } = await import('${API}database/tenant-databases.generated.js');
  const { loadDatabaseConfig } = await import('${API}config/configuration.generated.js');
  const migrator = await TenantMigrator.open();
  const provisionTenants = async (): Promise<void> => {
    const result = await migrator.migrate();
    if (result.failed.length) throw new Error('tenant migrator: ' + JSON.stringify(result.failed));
  };
  await provisionTenants();
  const ownerDatabase = loadDatabaseConfig();
  const tenantSources = new Map<string, Promise<DataSource>>();` : ''}${hybrid ? `
  // Hybrid tenancy: dedicated tenant databases are created by the migrator (owner) with CONNECT and data rights for
  // this role; dedicated tenants left by an earlier run on this database are brought to the current version first.
  process.env['TENANT_APP_ROLE'] = '${testRole}';
  process.env['TENANT_MOVE_GRACE_MS'] ??= '50';
  const { TenantMigrator } = await import('${API}database/tenant-migrator.generated.js');
  const { TENANT_ENTITIES, tenantDataSourceOptions } = await import('${API}database/tenant-databases.generated.js');
  const { loadDatabaseConfig } = await import('${API}config/configuration.generated.js');
  const migrator = await TenantMigrator.open();
  const migrated = await migrator.migrate();
  if (migrated.failed.length) throw new Error('tenant migrator: ' + JSON.stringify(migrated.failed));
  const ownerDatabase = loadDatabaseConfig();
  const tenantSources = new Map<string, Promise<DataSource>>();` : ''}
  const appUrl = new URL(adminUrl);
  appUrl.username = '${testRole}';
  appUrl.password = password;
  process.env['DATABASE_URL'] = appUrl.toString();
  process.env['DATABASE_MIGRATIONS_RUN'] = 'false';
` : ''}${remoteServices.length ? `  const remote: RemoteStub = { missing: new Set(), status: undefined, requests: [], tokens: 0 };
  const serviceSecret = randomBytes(24).toString('base64url');
  const remoteServer: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!;
    if (path === '/token') {
      // The identity provider's token endpoint: client credentials with HTTP Basic, like Keycloak.
      const expected = 'Basic ' + Buffer.from(\`\${process.env['SERVICE_CLIENT_ID']}:\${serviceSecret}\`).toString('base64');
      const ok = req.method === 'POST' && req.headers['authorization'] === expected;
      if (ok) remote.tokens++;
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
        .end(JSON.stringify(ok ? { access_token: \`service-token-\${remote.tokens}\`, token_type: 'Bearer', expires_in: 300 } : { error: 'invalid_client' }));
      return;
    }
    remote.requests.push({ path, authorization: req.headers['authorization'] });
    const id = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    const status = remote.status ?? (req.method !== 'GET' ? 405 : !req.headers['authorization'] ? 401 : remote.missing.has(id) ? 404 : 200);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? { id } : { statusCode: status }));
  });
  await new Promise<void>(resolve => remoteServer.listen(0, '127.0.0.1', () => resolve()));
  const remoteUrl = \`http://127.0.0.1:\${(remoteServer.address() as AddressInfo).port}\`;
${remoteServices.map(s => `  process.env[${q(referenceUrlVariable(s))}] = env[${q(referenceUrlVariable(s))}] ?? remoteUrl;`).join('\n')}
  process.env['SERVICE_CLIENT_ID'] = ${q(`${m.topology?.service ?? m.name}-service`)};
  process.env['SERVICE_TOKEN_URL'] = \`\${remoteUrl}/token\`;
  process.env['SERVICE_CLIENT_SECRET'] = serviceSecret;
${grpcRefs ? `  // The same stand-in over gRPC (ADR 0046): the checks call Get<Target>; HTTP-like statuses map to gRPC codes.
  const { REMOTE_REFERENCES, referenceDefinition } = await import('${API}federation/remote-references.generated.js');
  const CODES: Record<number, grpcStatus> = { 401: grpcStatus.UNAUTHENTICATED, 403: grpcStatus.PERMISSION_DENIED, 404: grpcStatus.NOT_FOUND };
  const grpcStub = new GrpcServer();
  const handlers = new Map<string, UntypedServiceImplementation>();
  for (const ref of Object.values(REMOTE_REFERENCES) as { resource: string; rpc: string; method: string }[]) {
    const service = handlers.get(ref.rpc) ?? {};
    service[ref.method] = (call: ServerUnaryCall<{ id?: string }, unknown>, callback: sendUnaryData<unknown>) => {
      const id = String(call.request?.id ?? '');
      const authorization = call.metadata.get('authorization')[0];
      remote.requests.push({ path: \`/api/\${ref.resource}/\${id}\`, authorization: typeof authorization === 'string' ? authorization : undefined });
      const answer = remote.status ?? (!authorization ? 401 : remote.missing.has(id) ? 404 : 200);
      if (answer === 200) callback(null, { id });
      else callback({ code: CODES[answer] ?? grpcStatus.UNAVAILABLE, details: 'test stub' });
    };
    handlers.set(ref.rpc, service);
  }
  for (const [name, service] of handlers) grpcStub.addService(referenceDefinition[name] as Parameters<GrpcServer['addService']>[0], service);
  const grpcPort = await new Promise<number>((resolve, reject) => grpcStub.bindAsync('127.0.0.1:0', ServerCredentials.createInsecure(), (e, port) => (e ? reject(e) : resolve(port))));
${remoteServices.map(s => `  process.env[${q(referenceGrpcVariable(s))}] = env[${q(referenceGrpcVariable(s))}] ?? \`127.0.0.1:\${grpcPort}\`;`).join('\n')}
` : ''}` : ''}  const { AppModule } = await import('${API}app.module.js');
  const { createApp } = await import('${API}bootstrap/bootstrap.generated.js');
  const { DataSource: DataSourceClass } = await import('typeorm');
  const app = await createApp(AppModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  ${shared ? 'const appDataSource' : 'const dataSource'} = app.get(DataSourceClass);
${shared ? `  const { setFixtureTenant } = await import('./fixtures.generated.js');
  const createTenant = async (status: 'active' | 'suspended' = 'active'): Promise<string> => {
    const rows: { id: string }[] = await dataSource.query('INSERT INTO tenant (slug, name, status) VALUES ($1, $2, $3) RETURNING id', ['t-' + randomUUID().slice(0, 18), 'Test tenant', ${perDatabase ? "'provisioning'" : 'status'}]);${perSchema ? `
    await dataSource.query('SELECT provision_tenant_schema($1)', [rows[0]!.id]);` : ''}${perDatabase ? `
    await migrator.provision(rows[0]!.id);
    if (status !== 'active') await dataSource.query('UPDATE tenant SET status = $2 WHERE id = $1', [rows[0]!.id, status]);` : ''}
    return rows[0]!.id;
  };${perDatabase ? `
  const tenantDataSource = async (tenant: string = tenantId, options: { fresh?: boolean } = {}): Promise<DataSource> => {
    let source = tenantSources.get(tenant);
    if (source && options.fresh) {
      // After a tenant restore swapped the database: drop the old pool (its connections were closed).
      tenantSources.delete(tenant);
      await source.then(ds => ds.destroy()).catch(() => undefined);
      source = undefined;
    }
    if (!source) {
      source = new DataSourceClass({ ...tenantDataSourceOptions(ownerDatabase, adminUrl, tenant, 2), entities: TENANT_ENTITIES }).initialize();
      tenantSources.set(tenant, source);
    }
    return source;
  };
  const { setTenantDataSources } = await import('./fixtures.generated.js');
  setTenantDataSources(tenantDataSource);` : ''}${hybrid ? `
  const tenantDataSource = async (tenant: string): Promise<DataSource> => {
    let source = tenantSources.get(tenant);
    if (!source) {
      source = new DataSourceClass({ ...tenantDataSourceOptions(ownerDatabase, adminUrl, tenant, 2), entities: TENANT_ENTITIES }).initialize();
      tenantSources.set(tenant, source);
    }
    return source;
  };
  const moveTenant = (tenant: string, to: 'shared' | 'dedicated') => migrator.move(tenant, to);
  const dedicateTenant = async (tenant: string): Promise<void> => { await moveTenant(tenant, 'dedicated'); };` : ''}
  const tenantId = await createTenant();
  setFixtureTenant(tenantId);
` : ''}
  const sign = async (payload: JWTPayload, opts: { issuer?: string; audience?: string; expiresIn?: string; signer?: typeof key }) => {
    const jwt = new SignJWT(payload).setProtectedHeader({ alg${mode === 'jwt' ? '' : ", kid: 'test'"} }).setSubject(String(payload.sub ?? 'user-' + randomUUID()))
      .setIssuer(opts.issuer ?? issuer).setAudience(opts.audience ?? audience).setIssuedAt().setJti(randomUUID());
    jwt.setExpirationTime(opts.expiresIn ?? '5m');
    return jwt.sign(opts.signer ?? key);
  };
  const ctx: TestApp = {
    app,
    dataSource,${shared ? `
    appDataSource,
    tenantId,
    createTenant,
    platformAdmin: () => ctx.token([${q(m.tenancy.platformRole)}], { member: false }),` : ''}${perDatabase ? `
    tenantDataSource,
    provisionTenants,` : ''}${hybrid ? `
    tenantDataSource,
    dedicateTenant,
    moveTenant,` : ''}
    token: async (roles = [], claims = {}) => {
      const { expiresIn, iss, aud, ${shared ? 'member, tenantRoles, ' : ''}...rest } = claims;
      ${shared ? `const sub = typeof rest.sub === 'string' ? rest.sub : 'user-' + randomUUID();
      const tenant = member === undefined ? tenantId : member;
      if (tenant !== false) {
        await dataSource.query('INSERT INTO tenant_member (tenant_id, subject, roles) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, subject) DO UPDATE SET roles = EXCLUDED.roles', [tenant, sub, [...(tenantRoles ?? roles)]]);
      }
      return sign({ ...${rolesClaim}, ...rest, sub }, ` : 'return sign({ ...' + rolesClaim + ', ...rest }, '}{ ...(typeof iss === 'string' ? { issuer: iss } : {}), ...(typeof aud === 'string' ? { audience: aud } : {}), ...(expiresIn ? { expiresIn } : {}) });
    },
    foreignToken: async () => {
      ${mode === 'jwt' ? "const other = new TextEncoder().encode(randomBytes(48).toString('base64'));" : "const other = (await generateKeyPair('ES256')).privateKey;"}
      return sign({ ...${rolesClaim.replace('roles', "roles: ['ROLE_ADMIN']")} }, { signer: other });
    },
    request: async (method, url, options = {}) => {
      const headers: Record<string, string> = { ${shared ? `...(options.tenant === null ? {} : { ${q(m.tenancy.header.toLowerCase())}: options.tenant ?? tenantId }), ` : ''}...(options.headers ?? {}) };
      if (options.token) headers['authorization'] = \`Bearer \${options.token}\`;
      let payload: string | undefined = options.raw;
      if (options.body !== undefined) { headers['content-type'] ??= 'application/json'; payload = JSON.stringify(options.body); }
      const res = await app.inject({ method: method as 'GET', url, headers, ...(payload !== undefined ? { payload } : {}) });
      let body: unknown = res.body;
      try { body = res.body ? JSON.parse(res.body) : undefined; } catch { /* not JSON */ }
      return { status: res.statusCode, headers: res.headers as Response['headers'], body };
    },
    admin: (claims = {}) => ctx.token(ADMIN_ROLES, claims),
    adminRoles: ADMIN_ROLES,
    user: () => ctx.token(['ROLE_USER']),${remoteServices.length ? `
    remote,` : ''}
    reset: async () => {
${perSchema ? `      // Global tables in public and the default tenant's tables (other test tenants are created fresh).
      const schema = 't_' + tenantId.replace(/-/g, '');
      const tables = ENTITY_TABLES.map(t => (TENANT_TABLES.has(t) ? '"' + schema + '".' : 'public.') + '"' + t + '"');
      if (tables.length) await dataSource.query(\`TRUNCATE \${tables.join(', ')} CASCADE\`);` : perDatabase ? `      // Global tables in the control database and the default tenant's tables (other test tenants are created fresh).
      const control = ENTITY_TABLES.filter(t => !TENANT_TABLES.has(t)).map(t => '"' + t + '"');
      const tenant = ENTITY_TABLES.filter(t => TENANT_TABLES.has(t)).map(t => '"' + t + '"');
      if (control.length) await dataSource.query(\`TRUNCATE \${control.join(', ')} CASCADE\`);
      if (tenant.length) await (await tenantDataSource()).query(\`TRUNCATE \${tenant.join(', ')} CASCADE\`);` : `      if (ENTITY_TABLES.length) await dataSource.query(\`TRUNCATE \${ENTITY_TABLES.map(t => '"' + t + '"').join(', ')} CASCADE\`);`}${m.documents ? `
      for (const c of DOCUMENT_COLLECTIONS) await app.get(MongoStore).collection(c.name).deleteMany({});` : ''}
    },
    close: async () => {${m.documents ? `
      await app.get(MongoStore).db.dropDatabase().catch(() => undefined);` : ''}
      await app.close();${perDatabase || hybrid ? `
      await Promise.allSettled([...tenantSources.values()].map(source => source.then(ds => ds.destroy())));
      await migrator.close();` : ''}${shared ? `
      await dataSource.destroy();` : ''}
${mode === 'jwt' ? '' : '      await new Promise<void>(resolve => server.close(() => resolve()));'}${remoteServices.length ? `
      await new Promise<void>(resolve => remoteServer.close(() => resolve()));` : ''}${grpcRefs ? `
      grpcStub.forceShutdown();` : ''}
    },
  };
  return ctx;
}
`);
}

/** tests/generated/support/fixtures.generated.ts — valid request bodies and database inserts per entity. */
export function fixtures(m: ProjectModel): string {
  const blocks: string[] = [];
  const imports: string[] = [];
  for (const e of m.entities) {
    if (e.exampleBlocker) { blocks.push(`// ${e.name}: no fixture (${e.exampleBlocker}).`); continue; }
    imports.push(`import { ${e.name} } from '${entityPath(m, e, `models/${e.kebab}.entity.generated.js`)}';`);
    imports.push(`import { apply${e.name}Dto } from '${entityPath(m, e, `mappers/${e.kebab}.mapper.generated.js`)}';`);
    const props: string[] = [];
    for (const f of e.fields) {
      if (f.version || f.example === undefined) continue;
      if (f.kind === 'imageBlob') props.push(`    ${f.name}ContentType: 'image/png',`);
      if (!f.required && !f.unique) { props.push(`    ${f.name}: ${f.example},`); continue; }
      if (f.unique) {
        if (f.kind === 'string' && f.pattern === undefined) props.push(`    ${f.name}: uniq(${f.example}, n, ${f.maxLength ?? 255}),`);
        else if (['integer', 'long'].includes(f.kind)) props.push(`    ${f.name}: ${f.example} + n,`);
        else if (f.kind === 'uuid') props.push(`    ${f.name}: randomUUID(),`);
        else props.push(`    ${f.name}: pick([${f.examples.join(', ')}], n),`);
      } else props.push(`    ${f.name}: ${f.example},`);
    }
    const refs = e.relations.filter(r => (r.side === 'many-to-one' || r.side === 'one-to-one-owner') && r.required);
    blocks.push(lines(
      `/** A valid create body for ${e.name}. Required references are inserted first. */`,
      `export async function ${e.camel}Body(ds: DataSource, n = next()): Promise<Record<string, unknown>> {`,
      ...refs.map(r => `  const ${r.name} = await insert${r.target}(ds);`),
      '  return {',
      ...props,
      ...refs.map(r => `    ${r.dtoProperty}: ${r.name}.id,`),
      '  };',
      '}',
      '',
      `export async function insert${e.name}(ds: DataSource, n = next()): Promise<${e.name}> {`,
      `  const body = await ${e.camel}Body(ds, n);`,
      ...(m.tenancy.mode !== 'single' ? [
        `  return inTenant(ds, manager => manager.getRepository(${e.name}).save(apply${e.name}Dto(manager.getRepository(${e.name}).create(), body as never))${m.tenancy.mode === 'database' ? `, ${q(e.scope)}` : ''});`,
      ] : [
        `  const entity = apply${e.name}Dto(ds.getRepository(${e.name}).create(), body as never);`,
        `  return ds.getRepository(${e.name}).save(entity);`,
      ]),
      '}',
    ));
  }
  return file(lines(
    GENERATED_TS,
    "import { randomUUID } from 'node:crypto';",
    `import type { DataSource${m.tenancy.mode !== 'single' ? ', EntityManager' : ''} } from 'typeorm';`,
    ...imports,
    '',
    m.tenancy.mode !== 'single' ? lines(
      m.tenancy.mode === 'schema' ? '/** Tenant that fixtures insert into (its schema is the transaction search_path). */' : m.tenancy.mode === 'database' ? '/** Tenant that fixtures insert into (tenant-owned rows go to its database). */' : '/** Tenant that fixtures insert into (the tenant_id column defaults to the transaction tenant). */',
      'let fixtureTenant: string | undefined;',
      'export function setFixtureTenant(id: string | undefined): void {',
      '  fixtureTenant = id;',
      '}',
      '',
      m.tenancy.mode === 'database' ? lines(
        'let tenantDataSources: ((tenant: string) => Promise<DataSource>) | undefined;',
        '/** Set by the test app: owner connections to tenant databases. */',
        'export function setTenantDataSources(open: (tenant: string) => Promise<DataSource>): void {',
        '  tenantDataSources = open;',
        '}',
        '',
        "async function inTenant<T>(ds: DataSource, work: (manager: EntityManager) => Promise<T>, scope: 'tenant' | 'global'): Promise<T> {",
        "  if (scope === 'global' || !fixtureTenant) return ds.transaction(work);",
        "  if (!tenantDataSources) throw new Error('tenant databases are not set up (startTestApp)');",
        '  return (await tenantDataSources(fixtureTenant)).transaction(work);',
        '}',
      ) : lines(
      'async function inTenant<T>(ds: DataSource, work: (manager: EntityManager) => Promise<T>): Promise<T> {',
      '  return ds.transaction(async manager => {',
      m.tenancy.mode === 'schema'
        ? "    if (fixtureTenant) await manager.query(\"SELECT set_config('search_path', $1, true)\", ['\"t_' + fixtureTenant.replace(/-/g, '') + '\", public']);"
        : "    if (fixtureTenant) await manager.query(\"SELECT set_config('app.tenant_id', $1, true)\", [fixtureTenant]);",
      '    return work(manager);',
      '  });',
      '}',
      ),
      '',
    ) : undefined,
    'let counter = 0;',
    'export const next = (): number => ++counter;',
    '',
    '/** Unique variant of a string example within its maximum length. */',
    'export function uniq(base: string, n: number, max: number): string {',
    "  const suffix = '-' + n + '-' + randomUUID().slice(0, 8);",
    '  return (base.slice(0, Math.max(0, max - suffix.length)) + suffix).slice(0, max);',
    '}',
    '',
    '/** The n-th of a pool of distinct valid values (unique fields with a pattern or a closed set of values). */',
    'export function pick<T>(pool: readonly T[], n: number): T {',
    '  return pool[n % pool.length]!;',
    '}',
    '',
    blocks.join('\n\n'),
  ));
}
