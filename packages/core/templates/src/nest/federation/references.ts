/**
 * Cross-service references (P5, ADR 0035). In a gateway topology, an entity may hold a one-way ManyToOne/OneToOne
 * reference to an entity of another service. The owning service stores the id (a uuid column, no foreign key: the
 * record lives in another database) and checks it on every write by reading the record from the other service's API
 * with the caller's own token, so a caller can only point at records they may read. Nothing is cached and nothing is
 * copied: the other service stays the system of record.
 */
import type { EntityModel, ProjectModel, RemoteReferenceModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

export const remoteReferences = (m: ProjectModel): readonly RemoteReferenceModel[] => m.topology?.references ?? [];
export const referencesOf = (m: ProjectModel, e: EntityModel): RemoteReferenceModel[] => remoteReferences(m).filter(r => r.entity === e.name);
/** Services this one references, sorted. */
export const referencedServices = (m: ProjectModel): string[] => [...new Set(remoteReferences(m).map(r => r.service))].sort();
/** REFERENCE_<SERVICE>_URL: the base URL of a referenced service's API. */
export const referenceUrlVariable = (service: string): string => `REFERENCE_${service.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_URL`;

/** True when the reference checks go over gRPC (api.grpc in a topology, ADR 0046). */
export const grpcReferences = (m: ProjectModel): boolean => remoteReferences(m).some(r => r.rpc);
/** Where the owner is asked for a record: a resource of its REST API, or a method of its gRPC API. */
export const remotePath = (r: RemoteReferenceModel): string => (r.rpc ? `/${r.rpc.package}.${r.rpc.service}/${r.rpc.method}` : `/api/${r.resource}`);
/** REFERENCE_<SERVICE>_GRPC_ADDR: host:port of a referenced service's gRPC listener. */
export const referenceGrpcVariable = (service: string): string => `REFERENCE_${service.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_GRPC_ADDR`;

/**
 * Minimal protobufjs descriptor for the checks: per target service, its Get<Target> methods with an `id` request and
 * an `id` reply. Field 1 is the id in every StackFoundry read message, and protobuf skips the reply fields this
 * descriptor does not name, so the other service's fields are never decoded.
 */
function rpcDescriptor(m: ProjectModel): unknown {
  const root: Record<string, { nested: Record<string, unknown> }> = {};
  for (const r of remoteReferences(m)) {
    if (!r.rpc) continue;
    let node: Record<string, unknown> = root;
    for (const part of r.rpc.package.split('.')) {
      node[part] ??= { nested: {} };
      node = (node[part] as { nested: Record<string, unknown> }).nested;
    }
    node['ReferenceCheckRequest'] = { fields: { id: { type: 'string', id: 1 } } };
    node['ReferenceCheckReply'] = { fields: { id: { type: 'string', id: 1 } } };
    const svc = (node[r.rpc.service] ??= { methods: {} }) as { methods: Record<string, unknown> };
    svc.methods[r.rpc.method] = { requestType: 'ReferenceCheckRequest', responseType: 'ReferenceCheckReply' };
  }
  return { nested: root };
}

/** apps/api/src/federation/remote-references.generated.ts */
export function referencesClient(m: ProjectModel): string {
  const tracing = m.observability.tracing;
  const grpc = grpcReferences(m);
  const refEntry = (r: RemoteReferenceModel) => `  ${q(`${r.entity}.${r.property}`)}: { service: ${q(r.service)}, resource: ${q(r.resource)}, target: ${q(r.target)}${r.rpc ? `, rpc: ${q(`${r.rpc.package}.${r.rpc.service}`)}, method: ${q(r.rpc.method)}` : ''} },`;
  return file(lines(
    GENERATED_TS,
    '// References to records of other services (ADR 0035). A write that sets one is checked before its transaction',
    grpc
      ? "// starts: Get<Target> on the other service's gRPC API (ADR 0046) with the caller's own token, so the other service"
      : "// starts: GET <service>/api/<resource>/<id> with the caller's own token, so the other service applies its own",
    grpc
      ? '// applies its own permissions, row owners and soft deletes. Every call has a deadline; UNAVAILABLE is retried twice'
      : '// permissions, row owners and soft deletes. No redirects are followed and every call has a timeout.',
    grpc ? '// with backoff, and a circuit breaker per service fails fast while that service keeps failing.' : undefined,
    "import { BadRequestException, Injectable, ServiceUnavailableException" + (grpc ? ", type OnApplicationShutdown" : '') + " } from '@nestjs/common';",
    grpc ? "import { Metadata, credentials, loadPackageDefinition, status, type Client, type ServiceClientConstructor, type ServiceError } from '@grpc/grpc-js';" : undefined,
    grpc ? "import { fromJSON } from '@grpc/proto-loader';" : undefined,
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { randomUUID } from 'node:crypto';",
    "import { currentContext } from '../common/request-context/request-context.generated.js';",
    "import { ServiceAccount, actingAsService } from './service-account.generated.js';",
    tracing ? "import { currentTraceparent } from '../observability/tracing.generated.js';" : undefined,
    '',
    '/** Every reference this service holds: `<Entity>.<property>` to the service and resource that own the record. */',
    'export const REMOTE_REFERENCES = {',
    ...remoteReferences(m).map(refEntry),
    '} as const;',
    '',
    'export type RemoteReference = keyof typeof REMOTE_REFERENCES;',
    grpc ? lines(
      '',
      `const RPC_DESCRIPTOR = ${JSON.stringify(rpcDescriptor(m))};`,
      '/** The check methods of every referenced service (also served by the test stub). */',
      "export const referenceDefinition = fromJSON(RPC_DESCRIPTOR as Parameters<typeof fromJSON>[0], { keepCase: true, longs: Number, enums: String, defaults: false, oneofs: false });",
      '',
      'export function referenceClient(name: string): ServiceClientConstructor {',
      '  let node: unknown = loadPackageDefinition(referenceDefinition);',
      "  for (const part of name.split('.')) node = (node as Record<string, unknown>)[part];",
      '  return node as ServiceClientConstructor;',
      '}',
      '',
      '/** Circuit breaker per service: opens after 5 failures within 30 s, then lets one call through every 10 s. */',
      'class Breaker {',
      '  private failures: number[] = [];',
      '  private openedAt = 0;',
      '  allow(now = Date.now()): boolean {',
      '    if (this.openedAt === 0) return true;',
      '    if (now - this.openedAt < 10_000) return false;',
      '    this.openedAt = now; // half-open: this call decides',
      '    return true;',
      '  }',
      '  success(): void { this.failures = []; this.openedAt = 0; }',
      '  failure(now = Date.now()): void {',
      '    this.failures = [...this.failures.filter(t => now - t < 30_000), now];',
      '    if (this.failures.length >= 5 || this.openedAt !== 0) this.openedAt = now;',
      '  }',
      '}',
      '',
      'const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));',
    ) : undefined,
    '',
    '@Injectable()',
    `export class RemoteReferences${grpc ? ' implements OnApplicationShutdown' : ''} {`,
    '  private readonly config = loadConfig().references;',
    '',
    '  constructor(private readonly account: ServiceAccount) {}',
    grpc ? lines(
      '  private readonly clients = new Map<string, Client>();',
      '  private readonly breakers = new Map<string, Breaker>();',
      '',
      '  onApplicationShutdown(): void {',
      '    for (const client of this.clients.values()) client.close();',
      '    this.clients.clear();',
      '  }',
    ) : undefined,
    '',
    '  /** Throws 400 when the record does not exist or the caller may not read it, 503 when the service cannot answer. */',
    '  async require(reference: RemoteReference, id: string): Promise<void> {',
    grpc ? "    const { service, rpc, method } = REMOTE_REFERENCES[reference] as { service: string; rpc: string; method: string };" : '    const { service, resource } = REMOTE_REFERENCES[reference];',
    "    const property = reference.slice(reference.indexOf('.') + 1);",
    `    const base = this.config.${grpc ? 'grpc' : 'services'}[service];`,
    '    const ctx = currentContext();',
    "    if (!base) throw new ServiceUnavailableException(`The ${service} service is not configured: ${property} could not be checked.`);",
    '    // The caller\'s own token; the service\'s account only inside runAsService (no user is waiting on that work).',
    '    const service$ = actingAsService();',
    '    const token = service$ ? await this.account.token() : ctx?.credentials;',
    "    if (!token) throw new BadRequestException(`${property} can only be set by an authenticated caller.`);",
    '    const requestId = ctx?.requestId ?? randomUUID();',
    grpc ? lines(
      '    const md = new Metadata();',
      '    md.set(\'authorization\', `Bearer ${token}`);',
      "    md.set('x-request-id', requestId);",
      tracing ? "    const traceparent = currentTraceparent();\n    if (traceparent) md.set('traceparent', traceparent);" : undefined,
      '    const breaker = this.breakers.get(service) ?? new Breaker();',
      '    this.breakers.set(service, breaker);',
      "    if (!breaker.allow()) throw new ServiceUnavailableException(`The ${service} service is unavailable: ${property} could not be checked.`);",
      '    const code = await this.call(service, base, rpc, method, id, md);',
      '    // Answers about the record (found, unknown, refused) mean the service works; the rest count against it.',
      '    if ([status.OK, status.NOT_FOUND, status.INVALID_ARGUMENT, status.UNAUTHENTICATED, status.PERMISSION_DENIED].includes(code)) breaker.success();',
      '    else breaker.failure();',
      '    if (code === status.UNAUTHENTICATED && service$) this.account.invalidate();',
      '    if (code === status.OK) return;',
      '    if (code === status.NOT_FOUND || code === status.INVALID_ARGUMENT) throw new BadRequestException(`${property} references an unknown record.`);',
      "    if (code === status.UNAUTHENTICATED) throw new BadRequestException(`${property} cannot be checked: the ${service} service does not accept the caller's token (it needs the ${service}-api audience).`);",
      '    if (code === status.PERMISSION_DENIED) throw new BadRequestException(`${property} references a record you may not read.`);',
      '    throw new ServiceUnavailableException(`The ${service} service is unavailable: ${property} could not be checked.`);',
      '  }',
      '',
      '  /** One check within the deadline: UNAVAILABLE is retried twice (100 ms, 200 ms, plus jitter) while time is left. */',
      '  private async call(service: string, address: string, rpc: string, method: string, id: string, md: Metadata): Promise<status> {',
      '    let client = this.clients.get(service);',
      '    if (!client) {',
      '      const Ctor = referenceClient(rpc);',
      "      client = new Ctor(address, this.config.grpcTls ? credentials.createSsl() : credentials.createInsecure(), { 'grpc.keepalive_time_ms': 30_000, 'grpc.keepalive_timeout_ms': 5_000 });",
      '      this.clients.set(service, client);',
      '    }',
      '    const deadline = Date.now() + this.config.timeoutMs;',
      '    for (let attempt = 0; ; attempt++) {',
      '      const code = await new Promise<status>(resolve => {',
      '        (client as unknown as Record<string, (r: unknown, m: Metadata, o: { deadline: number }, cb: (e: ServiceError | null) => void) => void>)[method]!(',
      '          { id }, md, { deadline }, err => resolve(err ? err.code : status.OK));',
      '      });',
      '      const wait = 100 * 2 ** attempt + Math.floor(Math.random() * 50);',
      '      if (code !== status.UNAVAILABLE || attempt >= 2 || Date.now() + wait >= deadline) return code;',
      '      await sleep(wait);',
      '    }',
      '  }',
      '}',
    ) : lines(
      '    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: \'application/json\', \'x-request-id\': requestId };',
      tracing ? lines(
        '    const traceparent = currentTraceparent();',
        '    if (traceparent) headers[\'traceparent\'] = traceparent;',
      ) : undefined,
      '    let status: number;',
      '    try {',
      "      const res = await fetch(`${base}/api/${resource}/${encodeURIComponent(id)}`, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(this.config.timeoutMs) });",
      '      status = res.status;',
      '      await res.body?.cancel(); // only the status matters: the record itself is never read',
      '    } catch {',
      '      throw new ServiceUnavailableException(`The ${service} service is unavailable: ${property} could not be checked.`);',
      '    }',
      '    if (status === 401 && service$) this.account.invalidate();',
      '    if (status >= 200 && status < 300) return;',
      '    if (status === 404 || status === 400) throw new BadRequestException(`${property} references an unknown record.`);',
      '    if (status === 401) throw new BadRequestException(`${property} cannot be checked: the ${service} service does not accept the caller\'s token (it needs the ${service}-api audience).`);',
      '    if (status === 403) throw new BadRequestException(`${property} references a record you may not read.`);',
      '    throw new ServiceUnavailableException(`The ${service} service is unavailable: ${property} could not be checked.`);',
      '  }',
      '}',
    ),
  ));
}

/** apps/api/src/federation/service-account.generated.ts (ADR 0046 build 2) */
export function serviceAccountFile(m: ProjectModel): string {
  const svc = m.topology?.service ?? m.name;
  return file(lines(
    GENERATED_TS,
    `// The ${svc} service's own account (ADR 0046): the client-credentials grant for the ${svc}-service client, used`,
    '// only inside runAsService(...) for work no user is waiting on (event handlers, sagas, jobs). The token is cached',
    '// until 30 s before it expires and one request at a time fetches a new one. The secret never leaves this process.',
    "import { AsyncLocalStorage } from 'node:async_hooks';",
    "import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    '',
    'const asService = new AsyncLocalStorage<true>();',
    '',
    '/**',
    ' * Runs fn as this service: calls to other services inside fn use the service\'s own account instead of a caller\'s',
    ' * token. Never wrap a user\'s request in it: the user would get the service\'s access to other services.',
    ' */',
    'export function runAsService<T>(fn: () => Promise<T>): Promise<T> {',
    '  return asService.run(true, fn);',
    '}',
    '',
    'export const actingAsService = (): boolean => asService.getStore() === true;',
    '',
    '@Injectable()',
    'export class ServiceAccount {',
    '  private readonly config = loadConfig().references.account;',
    '  private readonly log = new Logger(ServiceAccount.name);',
    '  private cached: { token: string; expiresAt: number } | undefined;',
    '  private pending: Promise<string> | undefined;',
    '',
    '  /** A valid access token for this service\'s own account. 503 when the identity provider cannot issue one. */',
    '  async token(): Promise<string> {',
    '    if (this.cached && Date.now() < this.cached.expiresAt - 30_000) return this.cached.token;',
    '    this.pending ??= this.fetch().finally(() => { this.pending = undefined; });',
    '    return this.pending;',
    '  }',
    '',
    '  /** Forget the cached token (another service refused it, for example after the secret was rotated). */',
    '  invalidate(): void {',
    '    this.cached = undefined;',
    '  }',
    '',
    '  private async fetch(): Promise<string> {',
    '    const { clientId, clientSecret, tokenUrl, timeoutMs } = this.config;',
    "    if (!clientSecret || !tokenUrl) throw new ServiceUnavailableException('This service has no account of its own: set SERVICE_CLIENT_SECRET' + (tokenUrl ? '' : ' and SERVICE_TOKEN_URL') + '.');",
    "    const basic = Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64');",
    '    let res: Response;',
    '    try {',
    '      res = await fetch(tokenUrl, {',
    "        method: 'POST',",
    "        headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },",
    "        body: new URLSearchParams({ grant_type: 'client_credentials' }),",
    "        redirect: 'error',",
    '        signal: AbortSignal.timeout(timeoutMs),',
    '      });',
    '    } catch {',
    "      throw new ServiceUnavailableException('The identity provider is unavailable: this service cannot get its own token.');",
    '    }',
    '    const body = await res.json().catch(() => undefined) as { access_token?: unknown; expires_in?: unknown } | undefined;',
    "    if (!res.ok || typeof body?.access_token !== 'string' || typeof body.expires_in !== 'number') {",
    '      // The answer may name the client, never the secret; it is logged without the body.',
    '      this.log.warn(`token request for ${clientId} answered ${res.status}`);',
    "      throw new ServiceUnavailableException('The identity provider refused the token request of this service.');",
    '    }',
    '    this.cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };',
    '    return body.access_token;',
    '  }',
    '}',
  ));
}

/** apps/api/src/federation/federation.module.generated.ts */
export function referencesModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Global, Module } from '@nestjs/common';",
    "import { RemoteReferences } from './remote-references.generated.js';",
    "import { ServiceAccount } from './service-account.generated.js';",
    '',
    '@Global()',
    '@Module({ providers: [ServiceAccount, RemoteReferences], exports: [ServiceAccount, RemoteReferences] })',
    'export class FederationModule {}',
  ));
}

/** The loader in configuration.generated.ts. */
export function referencesConfigLoader(m: ProjectModel): string {
  return lines(
    "function loadReferencesConfig(env: NodeJS.ProcessEnv, production: boolean): AppConfig['references'] {",
    '  const services: Record<string, string> = {};',
    ...referencedServices(m).map(s => lines(
      `  {`,
      `    const raw = read(env, ${q(referenceUrlVariable(s))}, ${q(`http://${s}-api:3000`)});`,
      '    let url: URL;',
      `    try { url = new URL(raw); } catch { throw new ConfigError(${q(`${referenceUrlVariable(s)} must be an http(s) URL`)}); }`,
      `    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConfigError(${q(`${referenceUrlVariable(s)} must be an http(s) URL`)});`,
      `    if (url.username || url.password || url.search || url.hash) throw new ConfigError(${q(`${referenceUrlVariable(s)} must be a plain base URL (the caller's token is sent, never stored credentials)`)});`,
      `    if (production && url.protocol !== 'https:' && !bool(env, 'REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK', false)) throw new ConfigError(${q(`${referenceUrlVariable(s)} must use https:// in production (or set REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK=true when the services talk only on a private network)`)});`,
      `    services[${q(s)}] = \`\${url.protocol}//\${url.host}\${url.pathname.replace(/\\/$/, '')}\`;`,
      '  }',
    )),
    ...(grpcReferences(m) ? [
      '  // gRPC (ADR 0046): host:port per service; plaintext only on a private network (same exemption as the URLs).',
      "  const grpcTls = bool(env, 'REFERENCES_GRPC_TLS', false);",
      `  if (production && !grpcTls && !bool(env, 'REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK', false)) throw new ConfigError('Reference checks over gRPC need REFERENCES_GRPC_TLS=true in production (or REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK=true when the services talk only on a private network)');`,
      '  const grpc: Record<string, string> = {};',
      ...referencedServices(m).map(s => lines(
        `  {`,
        `    const addr = read(env, ${q(referenceGrpcVariable(s))}, ${q(`${s}-api:50051`)});`,
        `    if (!/^[A-Za-z0-9.-]+:\\d{1,5}$/.test(addr) && !/^\\[[0-9a-fA-F:]+\\]:\\d{1,5}$/.test(addr)) throw new ConfigError(${q(`${referenceGrpcVariable(s)} must be host:port`)});`,
        `    grpc[${q(s)}] = addr;`,
        '  }',
      )),
      "  return { services, timeoutMs: int(env, 'REFERENCES_TIMEOUT_MS', 3000, 100, 30000), grpc, grpcTls, account: loadServiceAccount(env, production) };",
    ] : ["  return { services, timeoutMs: int(env, 'REFERENCES_TIMEOUT_MS', 3000, 100, 30000), account: loadServiceAccount(env, production) };"]),
    '}',
    '',
    '// The service\'s own account (ADR 0046): optional until runAsService is used; the secret is never logged.',
    "function loadServiceAccount(env: NodeJS.ProcessEnv, production: boolean): AppConfig['references']['account'] {",
    `  const clientId = read(env, 'SERVICE_CLIENT_ID', ${q(`${m.topology?.service ?? m.name}-service`)});`,
    "  const clientSecret = env['SERVICE_CLIENT_SECRET'] || undefined;",
    "  if (clientSecret !== undefined && clientSecret.length < 32) throw new ConfigError('SERVICE_CLIENT_SECRET must be at least 32 characters');",
    m.auth.mode === 'keycloak'
      ? "  const raw = env['SERVICE_TOKEN_URL'] || (env['OIDC_ISSUER_URL'] ? `${env['OIDC_ISSUER_URL'].replace(/\\/+$/, '')}/protocol/openid-connect/token` : undefined);"
      : "  const raw = env['SERVICE_TOKEN_URL'] || undefined;",
    "  const tokenUrl = raw === undefined ? undefined : httpsUrl(raw, 'SERVICE_TOKEN_URL', !production);",
    "  return { clientId, clientSecret, tokenUrl, timeoutMs: int(env, 'SERVICE_TOKEN_TIMEOUT_MS', 5000, 100, 30000) };",
    '}',
    '',
  );
}

/** Service code: the method that checks a DTO's remote references, and the call sites. */
export function referenceChecks(m: ProjectModel, e: EntityModel): { method: string | undefined; call: string | undefined } {
  const refs = referencesOf(m, e);
  if (!refs.length || !(e.actions.includes('create') || e.actions.includes('update'))) return { method: undefined, call: undefined };
  return {
    call: '    await this.checkRemoteReferences(dto);',
    method: lines(
      '',
      '  /** References to other services (ADR 0035), checked through their APIs before the transaction starts. */',
      `  protected async checkRemoteReferences(dto: Create${e.name}Dto | Update${e.name}Dto): Promise<void> {`,
      ...refs.map(r => `    if (dto.${r.property}) await this.remote.require(${q(`${e.name}.${r.property}`)}, dto.${r.property});`),
      '  }',
    ),
  };
}

/** disaster-recovery/federation/check-references.generated.sh */
export function referencesCheckScript(m: ProjectModel): string {
  const refs = remoteReferences(m);
  const table = (entity: string) => m.entities.find(e => e.name === entity)!.table;
  const column = (entity: string, property: string) => m.entities.find(e => e.name === entity)!.fields.find(f => f.name === property)!.column;
  return file(`#!/usr/bin/env bash
# Generated by StackFoundry. Do not edit: this file is rewritten on every generation.
# Lists references from ${m.topology?.service ?? m.name} to records of other services (ADR 0035) that no longer resolve, e.g.
# after one of the services was restored from an older backup or a referenced record was deleted. Read-only: it
# reports, it never changes a record. Exit code 2 = dangling references were found.
# Usage: DATABASE_URL=<owner role> API_URL=<gateway URL> REFERENCE_CHECK_TOKEN=<token that may read the targets> \\
#        check-references.generated.sh
set -euo pipefail
umask 077
PSQL="\${PSQL:-psql}"
log() { printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
command -v "$PSQL" >/dev/null 2>&1 || die "psql is required"
command -v curl >/dev/null 2>&1 || die "curl is required"
[ -n "\${DATABASE_URL:-}" ] || die "DATABASE_URL is required"
[ -n "\${API_URL:-}" ] || die "API_URL (the gateway, e.g. https://api.example.com) is required"
[ -n "\${REFERENCE_CHECK_TOKEN:-}" ] || die "REFERENCE_CHECK_TOKEN is required (a token that may read every referenced resource)"
case "$API_URL" in https://*|http://localhost*|http://127.0.0.1*) ;; *) die "API_URL must use https:// (the token is sent to it)" ;; esac
base="\${API_URL%/}"
dangling=0
checked=0
# The token goes to curl on stdin, never on its command line.
status() { printf 'header = "Authorization: Bearer %s"\\n' "$REFERENCE_CHECK_TOKEN" | curl -sS -K - -o /dev/null -w '%{http_code}' --max-time 10 --proto '=https,http' "$base/api/$1/$2" || echo 000; }
check() { # entity property table column resource
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    checked=$((checked + 1))
    code="$(status "$5" "$id")"
    case "$code" in
      2??) ;;
      404) dangling=$((dangling + 1)); printf '%s.%s %s: no %s record\\n' "$1" "$2" "$id" "$5" ;;
      *) die "$5/$id answered $code: fix API_URL, the token or the service, then run again" ;;
    esac
  done < <("$PSQL" "$DATABASE_URL" -AtX -q -v ON_ERROR_STOP=1 -c "SELECT DISTINCT \\"$4\\" FROM \\"$3\\" WHERE \\"$4\\" IS NOT NULL ORDER BY 1")
}
${refs.map(r => `check ${r.entity} ${r.property} ${table(r.entity)} ${column(r.entity, r.property)} ${r.resource}`).join('\n')}
"$PSQL" "$DATABASE_URL" -AtX -q -v ON_ERROR_STOP=1 -v checked="$checked" -v dangling="$dangling" >/dev/null <<'SQL'
INSERT INTO audit_log (action, resource, outcome, details) VALUES ('dr.reference_check', 'federation', CASE WHEN :'dangling' = '0' THEN 'success' ELSE 'failure' END, json_build_object('checked', :'checked'::int, 'dangling', :'dangling'::int));
SQL
log "checked $checked referenced id(s): $dangling dangling"
[ "$dangling" -eq 0 ] || exit 2
`);
}

/** disaster-recovery/runbooks/cross-service-references.md */
export function referencesRunbook(m: ProjectModel): string {
  const refs = remoteReferences(m);
  return file(`# Cross-service references (${m.title})

This service stores references to records that other services own (ADR 0035):

| Property | Points at | Owned by |
| --- | --- | --- |
${refs.map(r => `| \`${r.entity}.${r.property}\` | ${r.target} (\`/api/${r.resource}\`) | ${r.service} |`).join('\n')}

Each one is a uuid column without a foreign key. Every write that sets one reads the record from the owning service
with the caller's token first: an unknown record, or one the caller may not read, is refused with 400. Nothing is
copied, so there is nothing to resynchronise.

## Signals

- Writes answer 503 "The <service> service is unavailable": the owning service is down, slow (REFERENCES_TIMEOUT_MS)
  or REFERENCE_<SERVICE>_URL is wrong. Reads and writes that do not set a reference keep working.
- \`check-references.generated.sh\` reports dangling references (exit code 2).

## A referenced record is deleted

The owning service does not know who points at its records, so references are not cleared or cascaded: the
referencing record keeps the id (an order line still says which product it was). Decide per case whether to keep,
clear or re-point it. Run the check to list them.

## One service restored from a backup

Restoring either side can leave references that point at records that are gone, because the two databases were not
backed up at the same instant.

1. Restore as usual (\`disaster-recovery/runbooks/\` of that service).
2. In every service that references the restored one, run
   \`DATABASE_URL=<owner role> API_URL=<gateway> REFERENCE_CHECK_TOKEN=<token> disaster-recovery/federation/check-references.generated.sh\`.
3. Fix or clear what it lists, then run it again until it reports 0 dangling references.

To keep the gap small, back up the services on the same schedule and restore them to the same point in time.

## Owning service down

Writes that set a reference wait for it (503); retry after it is back. There is no queue: a write that was refused
was not stored.
`);
}

/** tests/generated/federation/references.test.ts */
export function referencesTest(m: ProjectModel): string {
  const e = m.entities.find(x => referencesOf(m, x).length && x.actions.includes('create'));
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('cross-service references', () => {", "  it.skip('needs an entity that can be created with a reference', () => {});", '});'));
  const r = referencesOf(m, e)[0]!;
  const patch = e.actions.includes('update');
  return file(lines(
    GENERATED_TS,
    `// Cross-service references (ADR 0035) of ${e.name}.${r.property}: the ${r.service} service is stood in for by the test`,
    '// stub (t.remote), which knows every id except those in t.remote.missing.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, beforeEach, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${e.camel}Body } from '../support/fixtures.generated.js';`,
    '',
    `const BASE = '/api/${e.resource}';`,
    `const COUNT = 'SELECT count(*)::int AS n FROM "${e.table}"';`,
    '',
    "describe('cross-service references', () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    '  const count = async () => ((await t.dataSource.query(COUNT)) as { n: number }[])[0]!.n;',
    `  const body = async (id: string) => ({ ...(await ${e.camel}Body(t.dataSource)), ${r.property}: id });`,
    '',
    '  before(async () => {',
    '    t = await startTestApp();',
    '    await t.reset();',
    '    admin = await t.admin();',
    '  });',
    '  after(async () => t?.close());',
    '  beforeEach(() => { t.remote.missing.clear(); t.remote.status = undefined; t.remote.requests.length = 0; });',
    '',
    `  it('checks the ${r.target} in ${r.service} with the caller\\'s token', async () => {`,
    '    const id = randomUUID();',
    "    const res = await t.request('POST', BASE, { token: admin, body: await body(id) });",
    '    assert.equal(res.status, 201, JSON.stringify(res.body));',
    `    assert.equal(res.body.${r.property}, id);`,
    `    assert.deepEqual(t.remote.requests.map(x => [x.path, x.authorization]), [[\`/api/${r.resource}/\${id}\`, \`Bearer \${admin}\`]]);`,
    '  });',
    '',
    `  it('refuses an unknown ${r.target} and stores nothing', async () => {`,
    '    const id = randomUUID();',
    '    t.remote.missing.add(id);',
    '    const before = await count();',
    "    const res = await t.request('POST', BASE, { token: admin, body: await body(id) });",
    '    assert.equal(res.status, 400);',
    '    assert.match(res.body.detail, /unknown record/);',
    '    assert.equal(await count(), before);',
    '  });',
    '',
    `  it('refuses a ${r.target} the caller may not read', async () => {`,
    '    t.remote.status = 403;',
    "    const res = await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) });",
    '    assert.equal(res.status, 400);',
    '    assert.match(res.body.detail, /may not read/);',
    '  });',
    '',
    `  it('answers 503 and stores nothing while ${r.service} is down', async () => {`,
    '    t.remote.status = 502;',
    '    const before = await count();',
    "    const res = await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) });",
    '    assert.equal(res.status, 503);',
    '    assert.equal(await count(), before);',
    '  });',
    patch ? lines(
      '',
      `  it('checks a changed reference on PATCH', async () => {`,
      "    const created = await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) });",
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const other = randomUUID();',
      '    t.remote.missing.add(other);',
      `    const patch = { ${r.property}: other${e.versionField ? `, ${e.versionField}: created.body.${e.versionField}` : ''} };`,
      "    const res = await t.request('PATCH', `${BASE}/${created.body.id}`, { token: admin, body: patch });",
      '    assert.equal(res.status, 400);',
      `    const stored = await t.request('GET', \`\${BASE}/\${created.body.id}\`, { token: admin });`,
      `    assert.equal(stored.body.${r.property}, created.body.${r.property});`,
      '  });',
    ) : undefined,
    '',
    "  it('does not call the other service for an anonymous request', async () => {",
    "    const res = await t.request('POST', BASE, { body: await body(randomUUID()) });",
    '    assert.equal(res.status, 401);',
    '    assert.equal(t.remote.requests.length, 0);',
    '  });',
    '',
    "  it('uses the service\\'s own account only inside runAsService, with one token for many checks (ADR 0046)', async () => {",
    "    const { RemoteReferences } = await import('../../../apps/api/src/federation/remote-references.generated.js');",
    "    const { runAsService } = await import('../../../apps/api/src/federation/service-account.generated.js');",
    '    const refs = t.app.get(RemoteReferences);',
    `    const ref = ${q(`${e.name}.${r.property}`)};`,
    '    // No caller and not acting as the service: refused, nothing is sent.',
    '    await assert.rejects(refs.require(ref, randomUUID()), (err: { status?: number }) => err.status === 400);',
    '    assert.equal(t.remote.requests.length, 0);',
    '    const issued = t.remote.tokens;',
    '    await runAsService(() => refs.require(ref, randomUUID()));',
    '    await runAsService(() => refs.require(ref, randomUUID()));',
    "    assert.equal(t.remote.tokens, issued + 1, 'one token, cached for both checks');",
    '    const auth = t.remote.requests.map(x => x.authorization);',
    '    assert.equal(auth.length, 2);',
    '    assert.match(auth[0] ?? \'\', /^Bearer service-token-\\d+$/);',
    '    assert.equal(auth[1], auth[0]);',
    '    // A caller\'s request never uses the service\'s account.',
    '    t.remote.requests.length = 0;',
    "    assert.equal((await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) })).status, 201);",
    '    assert.equal(t.remote.requests[0]?.authorization, `Bearer ${admin}`);',
    '  });',
    r.rpc ? lines(
      '',
      `  it('retries an unavailable ${r.service}, then stops calling it while it keeps failing (circuit breaker)', async () => {`,
      '    t.remote.status = 502; // the stub answers UNAVAILABLE',
      "    assert.equal((await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) })).status, 503);",
      "    assert.equal(t.remote.requests.length, 3, 'one call and two retries');",
      "    for (let i = 0; i < 4; i++) assert.equal((await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) })).status, 503);",
      '    t.remote.status = undefined;',
      '    const calls = t.remote.requests.length;',
      "    assert.equal((await t.request('POST', BASE, { token: admin, body: await body(randomUUID()) })).status, 503, 'the breaker is open');",
      "    assert.equal(t.remote.requests.length, calls, 'no call while it is open');",
      '  });',
    ) : undefined,
    '});',
  ));
}
