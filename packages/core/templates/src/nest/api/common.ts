import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/common/request-context/request-context.generated.ts */
/** `credentials`: keep the caller's bearer token for calls to other services (cross-service references, ADR 0035). */
export function requestContext(credentials = false): string {
  return file(`${GENERATED_TS}
// Per-request context (request id, authenticated principal) carried through async calls without globals.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export interface Principal {
  readonly subject: string;
  readonly roles: readonly string[];
  readonly claims: Readonly<Record<string, unknown>>;
}

/** The tenant selected for this request (shared tenancy) and the caller's roles in it (from tenant_member). */
export interface TenantSelection {
  readonly id: string;
  readonly roles: readonly string[];
  /** Most records per tenant-owned resource (platform API quotas); missing = no limit. */
  readonly quotas?: Readonly<Record<string, number>> | undefined;
}

export interface RequestContext {
  readonly requestId: string;
  principal?: Principal | undefined;${credentials ? `
  /** The caller's bearer token, only to forward it to other services of the topology (never logged or stored). */
  credentials?: string | undefined;` : ''}
  tenant?: TenantSelection | undefined;
  readonly ip: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Accept a caller-supplied request id only if it is short and plain; otherwise mint one. */
export function requestIdFrom(header: unknown): string {
  return typeof header === 'string' && /^[A-Za-z0-9._-]{8,128}$/.test(header) ? header : randomUUID();
}

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function enterContext(context: RequestContext): void {
  storage.enterWith(context);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}
`);
}

/** apps/api/src/common/errors/problem.filter.generated.ts — RFC 9457 problem details, no internals leaked. */
export function problemFilter(): string {
  return file(`${GENERATED_TS}
// Every error leaves the API as application/problem+json without stack traces, SQL or internal messages.
import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';
import { QueryFailedError, EntityNotFoundError } from 'typeorm';
import { currentContext } from '../request-context/request-context.generated.js';

interface ReplyLike {
  status(code: number): ReplyLike;
  header(name: string, value: string): ReplyLike;
  send(body: unknown): void;
}

const TITLES: Readonly<Record<number, string>> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
  413: 'Payload Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Content', 429: 'Too Many Requests',
  500: 'Internal Server Error', 503: 'Service Unavailable',
};

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<ReplyLike>();
    let status = HttpStatus.INTERNAL_SERVER_ERROR as number;
    let detail: string | undefined;
    let errors: unknown;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'message' in body) {
        const message = (body as { message: unknown }).message;
        if (Array.isArray(message)) errors = message.filter(m => typeof m === 'string');
        else if (typeof message === 'string' && status < 500) detail = message;
      }
    } else if (exception instanceof EntityNotFoundError) {
      status = HttpStatus.NOT_FOUND;
    } else if (exception instanceof QueryFailedError) {
      const code = (exception as QueryFailedError & { driverError?: { code?: string } }).driverError?.code;
      if (code === '23505') { status = HttpStatus.CONFLICT; detail = 'A record with the same unique value already exists.'; }
      else if (code === '23503') { status = HttpStatus.CONFLICT; detail = 'The record is referenced by, or references, another record.'; }
      else if (code === '22P02' || code === '22003' || code === '23502' || code === '23514') { status = HttpStatus.BAD_REQUEST; detail = 'The request contains an invalid value.'; }
    } else if (typeof exception === 'object' && exception !== null && 'statusCode' in exception && typeof (exception as { statusCode: unknown }).statusCode === 'number') {
      // Fastify errors (body too large, unsupported media type, malformed JSON).
      const code = (exception as { statusCode: number }).statusCode;
      if (code >= 400 && code < 500) status = code;
    }
    const requestId = currentContext()?.requestId;
    if (status >= 500) this.logger.error({ requestId, error: exception instanceof Error ? exception.name : typeof exception });
    const problem: Record<string, unknown> = {
      type: 'about:blank',
      title: TITLES[status] ?? 'Error',
      status,
      ...(detail ? { detail } : {}),
      ...(errors ? { errors } : {}),
      ...(requestId ? { requestId } : {}),
    };
    reply.status(status).header('content-type', 'application/problem+json').header('cache-control', 'no-store').send(problem);
  }
}
`);
}

/** apps/api/src/common/query/list-query.generated.ts — safe list query parsing (pagination, sort, filters). */
export function listQuery(): string {
  return file(`${GENERATED_TS}
// Parses list query strings against a per-entity whitelist. Unknown parameters, fields or operators are rejected
// with 400, values are type-checked, and only bound parameters ever reach SQL.
import { BadRequestException } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

export type FilterOp = 'equals' | 'notEquals' | 'in' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'specified';
export type ValueKind = 'string' | 'integer' | 'number' | 'decimal' | 'boolean' | 'date' | 'time' | 'instant' | 'uuid' | 'enum' | 'duration';

export interface FilterSpec {
  readonly column: string;
  readonly kind: ValueKind;
  readonly ops: readonly FilterOp[];
  readonly enumValues?: readonly string[];
}

export interface ListSpec {
  readonly alias: string;
  readonly filters: Readonly<Record<string, FilterSpec>>;
  readonly sortable: Readonly<Record<string, string>>;
  readonly defaultSort: string;
  readonly maxPageSize: number;
}

export interface ListQuery {
  readonly page: number;
  readonly size: number;
  readonly sort: readonly { readonly column: string; readonly direction: 'ASC' | 'DESC' }[];
  readonly where: readonly { readonly column: string; readonly op: FilterOp; readonly value: unknown }[];
}

const MAX_IN_VALUES = 100;
const MAX_VALUE_LENGTH = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(message: string): never {
  throw new BadRequestException(message);
}

function single(raw: unknown, name: string): string {
  if (Array.isArray(raw)) bad(\`Parameter '\${name}' may be given only once.\`);
  if (typeof raw !== 'string') bad(\`Parameter '\${name}' must be a string.\`);
  if (raw.length > MAX_VALUE_LENGTH) bad(\`Parameter '\${name}' is too long.\`);
  return raw;
}

function convert(value: string, spec: FilterSpec, name: string): unknown {
  switch (spec.kind) {
    case 'string': return value;
    case 'integer': if (/^-?\\d{1,15}$/.test(value)) return Number(value); break;
    case 'number': if (value.trim() !== '' && Number.isFinite(Number(value))) return Number(value); break;
    case 'decimal': if (/^-?\\d{1,30}(\\.\\d{1,30})?$/.test(value)) return value; break;
    case 'boolean': if (value === 'true' || value === 'false') return value === 'true'; break;
    case 'date': if (/^\\d{4}-\\d{2}-\\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value; break;
    case 'time': if (/^\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,6})?)?$/.test(value)) return value; break;
    case 'instant': if (!Number.isNaN(Date.parse(value)) && /^\\d{4}-\\d{2}-\\d{2}T/.test(value)) return new Date(value); break;
    case 'uuid': if (UUID.test(value)) return value.toLowerCase(); break;
    case 'enum': if (spec.enumValues?.includes(value)) return value; break;
    case 'duration': if (/^P(?!$)(\\d+Y)?(\\d+M)?(\\d+W)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+(\\.\\d+)?S)?)?$/.test(value)) return value; break;
  }
  return bad(\`Invalid value for '\${name}'.\`);
}

/**
 * \`hidden\`: fields the caller may not see (field policies, ADR 0021). Filtering or sorting on them is refused exactly
 * like an unknown field, so the answer reveals nothing about their values.
 */
export function parseListQuery(raw: Readonly<Record<string, unknown>>, spec: ListSpec, hidden: readonly string[] = []): ListQuery {
  let page = 0;
  let size = Math.min(20, spec.maxPageSize);
  const sort: { column: string; direction: 'ASC' | 'DESC' }[] = [];
  const where: { column: string; op: FilterOp; value: unknown }[] = [];
  for (const [name, rawValue] of Object.entries(raw ?? {})) {
    if (name === 'page') {
      const v = single(rawValue, name);
      if (!/^\\d{1,9}$/.test(v)) bad("Parameter 'page' must be a non-negative integer.");
      page = Number(v);
      continue;
    }
    if (name === 'size') {
      const v = single(rawValue, name);
      if (!/^\\d{1,4}$/.test(v) || Number(v) < 1 || Number(v) > spec.maxPageSize) bad(\`Parameter 'size' must be between 1 and \${spec.maxPageSize}.\`);
      size = Number(v);
      continue;
    }
    if (name === 'sort') {
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      if (values.length > 5) bad('At most 5 sort parameters are allowed.');
      for (const item of values) {
        const v = single(item, name);
        const [field, dir = 'asc', ...rest] = v.split(',');
        // Own keys only: 'constructor' or '__proto__' must not reach the prototype.
        const column = field !== undefined && Object.prototype.hasOwnProperty.call(spec.sortable, field) ? spec.sortable[field] : undefined;
        if (!column || hidden.includes(field!) || rest.length || (dir !== 'asc' && dir !== 'desc')) bad(\`Cannot sort by '\${v}'.\`);
        sort.push({ column, direction: dir === 'asc' ? 'ASC' : 'DESC' });
      }
      continue;
    }
    const dot = name.lastIndexOf('.');
    const field = dot > 0 ? name.slice(0, dot) : '';
    const op = (dot > 0 ? name.slice(dot + 1) : '') as FilterOp;
    const filter = Object.prototype.hasOwnProperty.call(spec.filters, field) ? spec.filters[field] : undefined;
    if (!filter || hidden.includes(field) || !filter.ops.includes(op)) bad(\`Unknown query parameter '\${name}'.\`);
    const v = single(rawValue, name);
    if (op === 'specified') {
      if (v !== 'true' && v !== 'false') bad(\`Parameter '\${name}' must be true or false.\`);
      where.push({ column: filter.column, op, value: v === 'true' });
    } else if (op === 'in') {
      const items = v.split(',');
      if (items.length > MAX_IN_VALUES) bad(\`Parameter '\${name}' has too many values.\`);
      where.push({ column: filter.column, op, value: items.map(i => convert(i, filter, name)) });
    } else {
      where.push({ column: filter.column, op, value: convert(v, filter, name) });
    }
  }
  if (sort.length === 0) sort.push({ column: spec.defaultSort, direction: 'ASC' });
  if ((page + 1) * size > 10_000_000) bad('Page is out of range.');
  return { page, size, sort, where };
}

/** Apply a parsed query. Column names come only from the whitelist; values are always bound parameters. */
export function applyListQuery<T extends ObjectLiteral>(qb: SelectQueryBuilder<T>, alias: string, query: ListQuery): SelectQueryBuilder<T> {
  query.where.forEach((w, i) => {
    const col = \`\${alias}.\${w.column}\`;
    const p = \`p\${i}\`;
    switch (w.op) {
      case 'equals': qb.andWhere(\`\${col} = :\${p}\`, { [p]: w.value }); break;
      case 'notEquals': qb.andWhere(\`\${col} <> :\${p}\`, { [p]: w.value }); break;
      case 'in': qb.andWhere(\`\${col} IN (:...\${p})\`, { [p]: w.value }); break;
      case 'contains': qb.andWhere(\`\${col} ILIKE :\${p} ESCAPE '\\\\'\`, { [p]: '%' + String(w.value).replace(/[\\\\%_]/g, m => '\\\\' + m) + '%' }); break;
      case 'gt': qb.andWhere(\`\${col} > :\${p}\`, { [p]: w.value }); break;
      case 'gte': qb.andWhere(\`\${col} >= :\${p}\`, { [p]: w.value }); break;
      case 'lt': qb.andWhere(\`\${col} < :\${p}\`, { [p]: w.value }); break;
      case 'lte': qb.andWhere(\`\${col} <= :\${p}\`, { [p]: w.value }); break;
      case 'specified': qb.andWhere(w.value ? \`\${col} IS NOT NULL\` : \`\${col} IS NULL\`); break;
    }
  });
  query.sort.forEach((s, i) => (i === 0 ? qb.orderBy(\`\${alias}.\${s.column}\`, s.direction) : qb.addOrderBy(\`\${alias}.\${s.column}\`, s.direction)));
  // A stable tiebreaker keeps pages deterministic.
  if (!query.sort.some(s => s.column === 'id')) qb.addOrderBy(\`\${alias}.id\`, 'ASC');
  return qb.skip(query.page * query.size).take(query.size);
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly size: number;
  readonly total: number;
}
`);
}
