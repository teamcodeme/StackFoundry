/**
 * packages/contracts/src/sdk/: a typed, framework-free API client generated from the same model as the API (P4).
 * React and Next.js use it directly; any other TypeScript client (scripts, other apps) can too.
 *
 * Security rules it enforces: requests only go to paths under /api on the configured origin (same origin by default),
 * ids are URL-encoded, list parameters are validated and clamped like the API does, and errors carry the parsed
 * problem+json body but never the raw response text.
 */
import { ASK_ACTIONS } from '../ask/model.js';
import type { EntityModel, ProjectModel } from '../model.js';
import { recordToolsOf } from '../records/model.js';
import { TREND_INTERVALS } from '../records/reports.js';
import { includableRelations } from '../entity/includes.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { featureFilters, sortableOf } from '../entity/model-files.js';

const camel = (kebab: string) => kebab.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const canCreate = (e: EntityModel) => e.actions.includes('create');
const canUpdate = (e: EntityModel) => e.actions.includes('update');
const ownerSingle = (e: EntityModel) => e.relations.filter(r => r.side === 'many-to-one' || r.side === 'one-to-one-owner');

/** The property an entity's client has on the SDK object: its resource name in camelCase (`orderItems`). */
export const sdkProperty = (e: EntityModel) => camel(e.resource);
export const sdkClientName = (e: EntityModel) => `${e.name}Client`;

/** packages/contracts/src/sdk/client.generated.ts */
export function sdkClient(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import type { Page, Problem } from '../index.generated.js';${m.messagePack ? "\nimport { decodeMessagePack, encodeMessagePack } from './messagepack.generated.js';" : ''}

export type { Page, Problem };

/** Largest page the API serves (security.maxPageSize). */
export const MAX_PAGE_SIZE = ${m.security.maxPageSize};

export type QueryValue = string | number | boolean | readonly (string | number)[] | null | undefined;
export type SortDirection = 'asc' | 'desc';

/** List parameters: paging, sort ("field,asc") and filters ("field.operator" -> value). */
export interface ListQuery<F extends string = string, S extends string = string> {
  readonly page?: number | undefined;
  readonly size?: number | undefined;
  readonly sort?: \`\${S},\${SortDirection}\` | readonly \`\${S},\${SortDirection}\`[] | undefined;
  readonly filters?: Partial<Record<F, QueryValue>> | undefined;
}

export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
}

/** Reads that can expand relations (\`?include=\`, ADR 0049): each named reference comes back as the full record. */
export interface ReadOptions<I extends string = string> extends RequestOptions {
  readonly include?: readonly I[] | undefined;
}

export type AggregateFn = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** GET /api/<resource>/aggregate (ADR 0047): fn over \`field\` (not for count), optionally grouped, with list filters. */
export interface AggregateQuery<F extends string = string, N extends string = string> {
  readonly fn?: AggregateFn | undefined;
  readonly field?: N | undefined;
  readonly groupBy?: N | undefined;
  readonly filters?: Partial<Record<F, QueryValue>> | undefined;
}

/** NUMERIC sums and averages stay strings, so no precision is lost. */
export interface AggregateResult {
  readonly fn: AggregateFn;
  readonly field: string | null;
  readonly groupBy: string | null;
  readonly value?: number | string | null;
  readonly groups?: readonly { readonly key: unknown; readonly value: number | string | null }[];
  readonly truncated?: boolean;
}

/** GET /api/<resource>/export (ADR 0069): everything a list with these filters and this order returns. */
export interface ExportQuery<F extends string = string, S extends string = string, C extends string = string> extends Pick<ListQuery<F, S>, 'filters' | 'sort'> {
  readonly format?: 'csv' | 'ndjson' | 'xlsx' | undefined;
  /** Columns, in this order. Default: all the caller may see. */
  readonly fields?: readonly C[] | undefined;
}

/** GET /api/<resource>/trends (ADR 0070): fn over \`field\` per period of \`date\`, with list filters. */
export interface TrendQuery<F extends string = string, D extends string = string, N extends string = string> extends Omit<AggregateQuery<F, N>, 'groupBy'> {
  readonly date: D;
  readonly interval?: ${TREND_INTERVALS.map(i => `'${i}'`).join(' | ')} | undefined;
  /** Name of the time zone in which days begin (default UTC); not for plain dates. */
  readonly timeZone?: string | undefined;
}

export interface Trend {
  readonly date: string;
  readonly interval: string;
  readonly timeZone: string | null;
  readonly fn: AggregateFn;
  readonly field: string | null;
  /** \`start\`: first day of the period. */
  readonly points: readonly { readonly start: string; readonly value: number | string | null }[];
}

/** GET /api/<resource>/pivot (ADR 0070): fn over \`field\` for each pair of values of two fields, with list filters. */
export interface PivotQuery<F extends string = string, G extends string = string, N extends string = string> extends Omit<AggregateQuery<F, N>, 'groupBy'> {
  readonly row: G;
  readonly column: G;
}

export interface Pivot {
  readonly row: string;
  readonly column: string;
  readonly fn: AggregateFn;
  readonly field: string | null;
  readonly columns: readonly { readonly key: unknown; readonly total: number | string | null }[];
  /** \`values\`: one per column, in the order of \`columns\`. */
  readonly rows: readonly { readonly key: unknown; readonly values: readonly (number | string | null)[]; readonly total: number | string | null }[];
  readonly total: number | string | null;
}

/** What deleting a record would do to the records that point at it. */
export interface RecordImpact {
  /** null: tenants may hold references that cannot be counted from here. */
  readonly deletable: boolean | null;
  readonly dependents: readonly {
    readonly resource: string;
    readonly relation: string;
    readonly effect: 'blocks' | 'clears' | 'unlinks' | 'deletes' | 'keeps';
    /** null: the caller may not read these records, or tenants hold them. */
    readonly count: number | null;
  }[];
}

export interface RecordTimeline {
  readonly items: readonly { readonly at: string; readonly type: 'change' | 'seen'; readonly action: string; readonly actor: string | null; readonly text: string }[];
  /** Pass as \`before\` for the next page; null: that was all. */
  readonly next: string | null;
}

export interface ApiClientOptions {
  /** Origin of the API, e.g. https://app.example.com. Default '': the page's own origin (browsers). */
  readonly baseUrl?: string;
  /** Current access token, or null when signed out. Only ever sent to this client's /api. */
  readonly accessToken?: () => string | null;
  /** Called once when a request gets 401; resolve true after a new token was obtained to retry the request. */
  readonly refresh?: () => Promise<boolean>;
  /** Called when a request is still 401 after refreshing (the user has to sign in again). */
  readonly onUnauthorized?: () => void;
  /** Extra headers for every API request (for example the selected tenant). */
  readonly headers?: () => Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;${m.messagePack ? `
  /** Talk MessagePack instead of JSON (ADR 0075): smaller messages, not readable in the network panel. Default false. */
  readonly messagePack?: boolean;` : ''}
}

/** An API error: HTTP status plus the problem+json body when the API sent one. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly problem: Problem | null) {
    super(problem?.title ?? \`HTTP \${status}\`);
    this.name = 'ApiError';
  }
}

const PATH = /^\\/api(\\/[A-Za-z0-9._~%!$&'()*+,;=:@-]*)*$/;
const FIELD_KEY = /^[A-Za-z][A-Za-z0-9]*\\.(equals|notEquals|contains|in|gt|gte|lt|lte|specified)$/;
const SORT = /^[A-Za-z][A-Za-z0-9]*,(asc|desc)$/;

/** Path of one record: the id is URL-encoded, so it can never change the path. */
export const itemPath = (base: string, id: string) => \`\${base}/\${encodeURIComponent(id)}\`;

/** Only well-formed, non-empty values become query parameters; paging is clamped to what the API accepts. */
export function toSearchParams(query: ListQuery = {}): URLSearchParams {
  const params = new URLSearchParams();
  const page = Number.isFinite(query.page) ? Math.max(0, Math.trunc(query.page as number)) : 0;
  const size = Number.isFinite(query.size) ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(query.size as number))) : Math.min(20, MAX_PAGE_SIZE);
  params.set('page', String(page));
  params.set('size', String(size));
  const sorts = query.sort === undefined ? [] : typeof query.sort === 'string' ? [query.sort] : query.sort;
  for (const s of sorts) if (SORT.test(s)) params.append('sort', s);
  for (const [key, raw] of Object.entries(query.filters ?? {}) as [string, QueryValue][]) {
    if (!FIELD_KEY.test(key) || raw === null || raw === undefined) continue;
    const value = Array.isArray(raw) ? raw.map(String).map(v => v.trim()).filter(v => v !== '').join(',') : String(raw).trim();
    if (value !== '') params.set(key, value);
  }
  return params;
}

const NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/** Adds \`include\` (unique, well-formed names only) to read parameters. */
export function withInclude(params: URLSearchParams, include: readonly string[] | undefined): URLSearchParams {
  const names = [...new Set(include ?? [])].filter(name => NAME.test(name));
  if (names.length) params.set('include', names.join(','));
  return params;
}

/** Aggregate parameters: fn, field and groupBy, plus the same filters a list takes (no paging or sort). */
export function toAggregateParams(query: AggregateQuery = {}): URLSearchParams {
  const params = toSearchParams({ filters: query.filters });
  params.delete('page');
  params.delete('size');
  if (query.fn) params.set('fn', query.fn);
  if (query.field && NAME.test(query.field)) params.set('field', query.field);
  if (query.groupBy && NAME.test(query.groupBy)) params.set('groupBy', query.groupBy);
  return params;
}

/** Parameters of the record tools: the given ones, plus the filters (and the order) a list takes. */
export function toToolParams(own: Readonly<Record<string, string | number | undefined>>, query: Pick<ListQuery, 'filters' | 'sort'> = {}): URLSearchParams {
  const params = toSearchParams(query);
  params.delete('page');
  params.delete('size');
  for (const [name, value] of Object.entries(own)) if (value !== undefined && value !== '') params.set(name, String(value));
  return params;
}

function isProblem(body: unknown): body is Problem {
  return typeof body === 'object' && body !== null && typeof (body as Problem).status === 'number' && typeof (body as Problem).title === 'string';
}

export interface Call {
  readonly query?: URLSearchParams | undefined;
  readonly body?: unknown;
  /** A file sent as the raw request body with its own media type (object storage uploads, ADR 0050). */
  readonly file?: { readonly data: Blob | ArrayBuffer; readonly contentType: string } | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Send the access token (default true). Sign-in calls set false. */
  readonly auth?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
${m.ask ? `
/** The answer to a question (ADR 0076). */
export interface AskAnswer {
  readonly answerable: boolean;
  /** How the question was understood, or why it cannot be answered. Written by a model: show it as text. */
  readonly note: string;
  readonly action: ${ASK_ACTIONS.map(a => `'${a}'`).join(' | ')} | null;
  /** The request that gives the same result without a model. */
  readonly request: { readonly method: 'GET'; readonly url: string } | null;
  /** What that request answers. */
  readonly result: unknown;
}
` : ''}
export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: ApiClientOptions = {}) {
    const base = (options.baseUrl ?? '').replace(/\\/+$/, '');
    if (base !== '' && !/^https?:\\/\\/[^/?#\\s]+$/.test(base)) throw new Error('baseUrl must be an origin such as https://app.example.com');
    this.baseUrl = base;
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async request<T>(method: Method, path: string, call: Call = {}): Promise<T> {
    const response = await this.send(method, path, call, ${m.messagePack ? "this.options.messagePack ? 'application/msgpack, application/problem+json' : " : ''}'application/json, application/problem+json');
    if (response.status === 204 || method === 'DELETE') return undefined as T;
${m.messagePack ? `    if (response.headers.get('content-type')?.startsWith('application/msgpack')) return decodeMessagePack(new Uint8Array(await response.arrayBuffer())) as T;
` : ''}    return (await response.json()) as T;
  }

${m.ask ? `  /** A question in plain language (ADR 0076), answered with a list or a report the caller may read. */
  ask(question: string, options: { readonly timeZone?: string | undefined; readonly signal?: AbortSignal | undefined } = {}): Promise<AskAnswer> {
    return this.request('POST', '/api/ask', { body: { question, timeZone: options.timeZone }, signal: options.signal });
  }

` : ''}  /** A file the API makes, such as an export. */
  async download(path: string, call: Call = {}): Promise<Blob> {
    return (await this.send('GET', path, call, '*/*')).blob();
  }

  private async send(method: Method, path: string, call: Call, accept: string): Promise<Response> {
    if (!PATH.test(path) || path.includes('..')) throw new Error('API paths must stay under /api');
    const url = this.baseUrl + path + (call.query && [...call.query.keys()].length ? \`?\${call.query.toString()}\` : '');
    const send = () => {
      const headers: Record<string, string> = { accept, ...(this.options.headers?.() ?? {}), ...(call.headers ?? {}) };
      const token = call.auth === false ? null : this.options.accessToken?.() ?? null;
      if (token) headers['authorization'] = \`Bearer \${token}\`;
      if (call.body !== undefined) headers['content-type'] = ${m.messagePack ? "this.options.messagePack ? 'application/msgpack' : " : ''}'application/json';
      if (call.file) headers['content-type'] = call.file.contentType;
      return this.fetcher(url, {
        method,
        headers,
        body: call.file ? call.file.data : call.body === undefined ? null : ${m.messagePack ? 'this.options.messagePack ? encodeMessagePack(call.body) : ' : ''}JSON.stringify(call.body),
        // Same origin only: cookies (the HttpOnly refresh token) never go to another site.
        credentials: 'same-origin',
        redirect: 'error',
        ...(call.signal ? { signal: call.signal } : {}),
      });
    };
    let response = await send();
    if (response.status === 401 && call.auth !== false && this.options.refresh) {
      if (await this.options.refresh()) response = await send();
      if (response.status === 401) this.options.onUnauthorized?.();
    }
    if (!response.ok) {
      let problem: Problem | null = null;
      try { const body: unknown = await response.json(); if (isProblem(body)) problem = body; } catch { /* not JSON */ }
      throw new ApiError(response.status, problem);
    }
    return response;
  }
}

/** One readable message for an error, from problem+json when there is one. Never a stack trace or raw response. */
export function problemMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const p = error.problem;
    if (p) {
      const details = Array.isArray(p.errors) ? p.errors.filter((e): e is string => typeof e === 'string').slice(0, 5) : [];
      const main = typeof p.detail === 'string' ? p.detail : p.title;
      if (main || details.length) return [main, ...details].filter(Boolean).join(' ');
    }
    if (error.status === 401) return 'Please sign in again.';
    if (error.status === 403) return 'You are not allowed to do this.';
    if (error.status === 404) return 'Not found.';
    if (error.status === 409) return 'Someone else changed this in the meantime. Reload and try again.';
    if (error.status === 429) return 'Too many requests. Wait a moment and try again.';
  }
  if (error instanceof TypeError) return 'The server cannot be reached. Check your connection and try again.';
  return 'Something went wrong. Try again.';
}
`);
}

const stateType = (values: readonly (string | boolean)[]) => (values.every(v => typeof v === 'boolean') ? 'boolean' : values.map(v => q(String(v))).join(' | '));

/** packages/contracts/src/sdk/<domain>/<entity>.client.generated.ts */
export function sdkEntityClient(e: EntityModel, m: ProjectModel): string {
  const P = `${e.name.toUpperCase()}_PATH`;
  const filters = [
    ...e.fields.flatMap(f => f.filters.map(op => `${f.name}.${op}`)),
    ...ownerSingle(e).flatMap(r => ['equals', 'in', 'specified'].map(op => `${r.dtoProperty}.${op}`)),
    ...featureFilters(e).flatMap(([name, ops]) => ops.map(op => `${name}.${op}`)),
  ];
  const sortable = sortableOf(e).filter(x => x !== 'id');
  const includes = includableRelations(e, m);
  const aggregatable = ['id', ...e.fields.filter(x => x.filters.length && !x.access).map(x => x.name)];
  const types = [e.name, ...(canCreate(e) ? [`Create${e.name}`] : []), ...(canUpdate(e) ? [`Update${e.name}`] : []), ...(e.features.audited ? [`${e.name}HistoryEntry`] : []), ...(e.features.trackViews ? [`${e.name}Receipt`] : [])];
  const f = e.features;
  const tools = recordToolsOf(e, m);
  const url = (path: string) => `\`\${${P}}/${path}\``;
  const itemUrl = (path: string) => `\`\${itemPath(${P}, id)}/${path}\``;
  const union = (names: readonly string[]) => names.map(q).join(' | ');
  return file(lines(
    GENERATED_TS,
    `import { ${P}, type ${types.join(', type ')} } from '../../${m.domain}/${e.kebab}.contract.generated.js';`,
    `import { type AggregateQuery, type AggregateResult, type ApiClient, type ExportQuery, type ListQuery, type Page, ${tools.groups.length > 1 ? 'type Pivot, type PivotQuery, ' : ''}${tools.impact ? 'type RecordImpact, ' : ''}${tools.timeline ? 'type RecordTimeline, ' : ''}${includes.length ? 'type ReadOptions, ' : ''}type RequestOptions, ${tools.dates.length ? 'type Trend, type TrendQuery, ' : ''}itemPath, toAggregateParams, toSearchParams, toToolParams${includes.length ? ', withInclude' : ''} } from '../client.generated.js';`,
    '',
    `/** Filters and sort fields the API accepts on GET /api/${e.resource}. */`,
    `export type ${e.name}Filter = ${filters.length ? filters.map(x => q(x)).join(' | ') : 'never'};`,
    `export type ${e.name}Sort = ${sortable.length ? sortable.map(x => q(x)).join(' | ') : 'never'};`,
    `export type ${e.name}ListQuery = ListQuery<${e.name}Filter, ${e.name}Sort>;`,
    `/** Fields that can be measured or grouped by in aggregate(). */`,
    `export type ${e.name}AggregateField = ${aggregatable.length ? aggregatable.map(x => q(x)).join(' | ') : 'never'};`,
    `/** Columns of export(). */`,
    `export type ${e.name}ExportField = ${union(tools.columns.map(c => c.name))};`,
    tools.dates.length ? `/** Date fields a trend runs along. */\nexport type ${e.name}DateField = ${union(tools.dates)};` : undefined,
    tools.groups.length > 1 ? `/** Fields whose values can be the rows or the columns of a pivot table. */\nexport type ${e.name}GroupField = ${union(tools.groups)};` : undefined,
    tools.dates.length || tools.groups.length > 1 ? `/** Fields a report can measure. */\nexport type ${e.name}MeasureField = ${tools.measures.length ? union(tools.measures) : 'never'};` : undefined,
    tools.transitions.length ? lines(
      '/** A move to another state: the field, its new value, the values it may have now, and why (kept in the audit log). */',
      `export type ${e.name}Transition = (${tools.transitions.map(x => `{ field: ${q(x.field)}; to: ${stateType(x.values)}; from?: readonly (${stateType(x.values)})[] }`).join(' | ')}) & { ids: readonly string[]; remarks?: string };`,
    ) : undefined,
    includes.length ? `/** Relations get() and list() can expand (ADR 0049). */\nexport type ${e.name}Include = ${includes.map(r => q(r.name)).join(' | ')};` : undefined,
    '',
    `export class ${sdkClientName(e)} {`,
    '  constructor(private readonly api: ApiClient) {}',
    '',
    ...(includes.length ? [
      `  list(query: ${e.name}ListQuery = {}, options: ReadOptions<${e.name}Include> = {}): Promise<Page<${e.name}>> {`,
      `    return this.api.request<Page<${e.name}>>('GET', ${P}, { query: withInclude(toSearchParams(query), options.include), signal: options.signal });`,
      '  }',
      '',
      `  get(id: string, options: ReadOptions<${e.name}Include> = {}): Promise<${e.name}> {`,
      `    return this.api.request<${e.name}>('GET', itemPath(${P}, id), { query: withInclude(new URLSearchParams(), options.include), signal: options.signal });`,
      '  }',
    ] : [
    `  list(query: ${e.name}ListQuery = {}, options: RequestOptions = {}): Promise<Page<${e.name}>> {`,
    `    return this.api.request<Page<${e.name}>>('GET', ${P}, { query: toSearchParams(query), signal: options.signal });`,
    '  }',
    '',
    `  get(id: string, options: RequestOptions = {}): Promise<${e.name}> {`,
    `    return this.api.request<${e.name}>('GET', itemPath(${P}, id), { signal: options.signal });`,
    '  }',
    ]),
    '',
    `  /** Count, sum, avg, min or max over the records a list with the same filters returns (ADR 0047). */`,
    `  aggregate(query: AggregateQuery<${e.name}Filter, ${e.name}AggregateField> = {}, options: RequestOptions = {}): Promise<AggregateResult> {`,
    `    return this.api.request<AggregateResult>('GET', \`\${${P}}/aggregate\`, { query: toAggregateParams(query), signal: options.signal });`,
    '  }',
    '',
    '  /** Everything a list with the same filters and order returns, as a file (ADR 0069). */',
    `  export(query: ExportQuery<${e.name}Filter, ${e.name}Sort, ${e.name}ExportField> = {}, options: RequestOptions = {}): Promise<Blob> {`,
    `    return this.api.download(${url('export')}, { query: toToolParams({ format: query.format, fields: query.fields?.join(',') }, query), signal: options.signal });`,
    '  }',
    tools.dates.length ? lines(
      '',
      '  /** A value per day, week, month, quarter or year, without gaps (ADR 0070). */',
      `  trends(query: TrendQuery<${e.name}Filter, ${e.name}DateField, ${e.name}MeasureField>, options: RequestOptions = {}): Promise<Trend> {`,
      `    return this.api.request<Trend>('GET', ${url('trends')}, { query: toToolParams({ date: query.date, interval: query.interval, timeZone: query.timeZone, fn: query.fn, field: query.field }, { filters: query.filters }), signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.groups.length > 1 ? lines(
      '',
      '  /** A table of two fields with a value in each cell, and totals (ADR 0070). */',
      `  pivot(query: PivotQuery<${e.name}Filter, ${e.name}GroupField, ${e.name}MeasureField>, options: RequestOptions = {}): Promise<Pivot> {`,
      `    return this.api.request<Pivot>('GET', ${url('pivot')}, { query: toToolParams({ row: query.row, column: query.column, fn: query.fn, field: query.field }, { filters: query.filters }), signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.suggest.length ? lines(
      '',
      '  /** Values of a text field that contain `text`, for a search box; filters narrow them (cascades). */',
      `  autocomplete(field: ${union(tools.suggest)}, text = '', query: { limit?: number; filters?: ${e.name}ListQuery['filters'] } = {}, options: RequestOptions = {}): Promise<{ field: string; values: string[] }> {`,
      `    return this.api.request<{ field: string; values: string[] }>('GET', ${url('autocomplete')}, { query: toToolParams({ field, q: text, limit: query.limit }, { filters: query.filters }), signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.unique.length ? lines(
      '',
      '  /** Whether a value of a unique field is free. `except`: the record that is being edited. */',
      `  checkUnique(field: ${union(tools.unique)}, value: string | number, except?: string, options: RequestOptions = {}): Promise<{ field: string; available: boolean }> {`,
      `    return this.api.request<{ field: string; available: boolean }>('GET', ${url('check-unique')}, { query: toToolParams({ field, value, except }), signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.clone ? lines(
      '',
      `  /** A new record with the values of this one, except those in \`changes\`${tools.mustChange.length ? ` (must be new: ${tools.mustChange.join(', ')})` : ''}. */`,
      `  clone(id: string, changes: Partial<Create${e.name}>${tools.mustChange.length ? ` & Pick<Create${e.name}, ${union(tools.mustChange)}>` : ' = {}'}): Promise<${e.name}> {`,
      `    return this.api.request<${e.name}>('POST', ${itemUrl('clone')}, { body: changes });`,
      '  }',
    ) : undefined,
    tools.impact ? lines(
      '',
      '  /** What deleting the record would do to the records that point at it. */',
      '  impact(id: string, options: RequestOptions = {}): Promise<RecordImpact> {',
      `    return this.api.request<RecordImpact>('GET', ${itemUrl('impact')}, { signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.timeline ? lines(
      '',
      '  /** What happened to the record, newest first. */',
      '  timeline(id: string, page: { before?: string | undefined; limit?: number | undefined } = {}, options: RequestOptions = {}): Promise<RecordTimeline> {',
      `    return this.api.request<RecordTimeline>('GET', ${itemUrl('timeline')}, { query: toToolParams({ before: page.before, limit: page.limit }), signal: options.signal });`,
      '  }',
    ) : undefined,
    tools.personal.length ? lines(
      '',
      '  /** Removes the personal data of the record for good. It cannot be undone. */',
      '  anonymize(id: string): Promise<{ id: string; fields: string[]; records: number }> {',
      `    return this.api.request<{ id: string; fields: string[]; records: number }>('POST', ${itemUrl('anonymize')});`,
      '  }',
    ) : undefined,
    canCreate(e) ? lines(
      '',
      `  create(body: Create${e.name}): Promise<${e.name}> {`,
      `    return this.api.request<${e.name}>('POST', ${P}, { body });`,
      '  }',
      '',
      `  /** Creates 1 to 100 records in one transaction: all of them, or none (ADR 0048). */`,
      `  createMany(items: readonly Create${e.name}[]): Promise<${e.name}[]> {`,
      `    return this.api.request<${e.name}[]>('POST', \`\${${P}}/bulk\`, { body: { items } });`,
      '  }',
      '',
      `  replace(id: string, body: Create${e.name}): Promise<${e.name}> {`,
      `    return this.api.request<${e.name}>('PUT', itemPath(${P}, id), { body });`,
      '  }',
    ) : undefined,
    tools.replaceMany ? lines(
      '',
      '  /** Replaces 1 to 100 records in one transaction: all of them, or none (ADR 0070). */',
      `  replaceMany(items: readonly (Create${e.name} & { id: string })[]): Promise<${e.name}[]> {`,
      `    return this.api.request<${e.name}[]>('PUT', ${url('bulk')}, { body: { items } });`,
      '  }',
    ) : undefined,
    tools.changeMany ? lines(
      '',
      '  /** Changes 1 to 100 records in one transaction, each in its own way: all of them, or none (ADR 0070). */',
      `  updateMany(items: readonly (Update${e.name} & { id: string })[]): Promise<${e.name}[]> {`,
      `    return this.api.request<${e.name}[]>('PATCH', ${url('bulk')}, { body: { items } });`,
      '  }',
    ) : undefined,
    tools.transitions.length ? lines(
      '',
      '  /** Moves 1 to 100 records to another state in one transaction: all of them, or none (ADR 0070). */',
      `  transition(change: ${e.name}Transition): Promise<${e.name}[]> {`,
      `    return this.api.request<${e.name}[]>('POST', ${url('bulk-transition')}, { body: change });`,
      '  }',
    ) : undefined,
    canUpdate(e) ? lines(
      '',
      `  update(id: string, body: Update${e.name}): Promise<${e.name}> {`,
      `    return this.api.request<${e.name}>('PATCH', itemPath(${P}, id), { body });`,
      '  }',
    ) : undefined,
    e.actions.includes('delete') ? lines(
      '',
      '  remove(id: string): Promise<void> {',
      `    return this.api.request<void>('DELETE', itemPath(${P}, id));`,
      '  }',
      '',
      '  /** Deletes 1 to 100 records in one transaction: all of them, or none (ADR 0048). */',
      '  removeMany(ids: readonly string[]): Promise<void> {',
      `    return this.api.request<void>('POST', \`\${${P}}/bulk-delete\`, { body: { ids } });`,
      '  }',
    ) : undefined,
    ...(canUpdate(e) ? e.files ?? [] : []).map(x => {
      const cap = x.name[0]!.toUpperCase() + x.name.slice(1);
      return lines(
        '',
        `  /** Uploads the ${x.name} file (at most ${x.maxBytes} bytes${x.image ? '; PNG, JPEG, GIF or WebP' : ''}). */`,
        `  put${cap}(id: string, data: Blob | ArrayBuffer, contentType: string): Promise<${e.name}> {`,
        `    return this.api.request<${e.name}>('PUT', \`\${itemPath(${P}, id)}/${x.kebab}\`, { file: { data, contentType } });`,
        '  }',
        '',
        `  /** A short-lived presigned URL of the ${x.name} file, for an <img> or a download link. */`,
        `  ${x.name}Url(id: string, options: RequestOptions = {}): Promise<{ url: string }> {`,
        `    return this.api.request<{ url: string }>('GET', \`\${itemPath(${P}, id)}/${x.kebab}/url\`, { signal: options.signal });`,
        '  }',
        '',
        `  remove${cap}(id: string): Promise<void> {`,
        `    return this.api.request<void>('DELETE', \`\${itemPath(${P}, id)}/${x.kebab}\`);`,
        '  }',
      );
    }),
    f.audited ? lines('', `  /** Changes from the audit log, newest first (@Audited). */`, `  history(id: string, options: RequestOptions = {}): Promise<${e.name}HistoryEntry[]> {`, `    return this.api.request<${e.name}HistoryEntry[]>('GET', \`\${itemPath(${P}, id)}/history\`, { signal: options.signal });`, '  }') : undefined,
    f.softDelete && e.actions.includes('delete') ? lines('', '  /** Brings back a deleted record (@SoftDelete). */', `  restore(id: string): Promise<${e.name}> {`, `    return this.api.request<${e.name}>('POST', \`\${itemPath(${P}, id)}/restore\`);`, '  }') : undefined,
    f.draftable && canUpdate(e) ? lines(
      '', '  /** Copies the record into a new draft (@Draftable). */', `  draft(id: string): Promise<${e.name}> {`, `    return this.api.request<${e.name}>('POST', \`\${itemPath(${P}, id)}/draft\`);`, '  }',
      '', '  /** Publishes a draft into its original and removes the draft. */', `  publish(draftId: string): Promise<${e.name}> {`, `    return this.api.request<${e.name}>('POST', \`\${itemPath(${P}, draftId)}/publish\`);`, '  }',
    ) : undefined,
    f.trackViews ? lines(
      '', '  /** Tracks who should read the record (@TrackViews). */', `  assignReceivers(id: string, receivers: string[]): Promise<${e.name}Receipt[]> {`, `    return this.api.request<${e.name}Receipt[]>('POST', \`\${itemPath(${P}, id)}/assign-receivers\`, { body: { receivers } });`, '  }',
      '', '  /** Reads the record and marks it seen for the caller. */', `  view(id: string, options: RequestOptions = {}): Promise<${e.name}> {`, `    return this.api.request<${e.name}>('GET', \`\${itemPath(${P}, id)}/view\`, { signal: options.signal });`, '  }',
      '', `  receipts(id: string, options: RequestOptions = {}): Promise<${e.name}Receipt[]> {`, `    return this.api.request<${e.name}Receipt[]>('GET', \`\${itemPath(${P}, id)}/receipts\`, { signal: options.signal });`, '  }',
    ) : undefined,
    '}',
  ));
}

/** packages/contracts/src/sdk/index.generated.ts — createSdk(api) gives one typed client per resource. */
export function sdkIndex(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const account = m.frontend !== undefined;
  const platform = [
    account ? 'ACCOUNT_PATH' : undefined, account && shared ? 'ACCOUNT_TENANTS_PATH' : undefined,
    m.identity ? 'AUTH_PATH' : undefined, m.identity ? 'CSRF_HEADER' : undefined,
    account ? 'type Account' : undefined, account && shared ? 'type TenantMembership' : undefined, m.identity ? 'type TokenResponse' : undefined,
  ].filter(Boolean);
  return file(lines(
    GENERATED_TS,
    "import type { ApiClient } from './client.generated.js';",
    platform.length ? `import { ${platform.join(', ')} } from '../platform/account.contract.generated.js';` : undefined,
    ...m.entities.map(e => `import { ${sdkClientName(e)} } from './${m.domain}/${e.kebab}.client.generated.js';`),
    '',
    "export * from './client.generated.js';",
    m.offline ? "export * from './offline.generated.js';" : undefined,
    ...m.entities.map(e => `export * from './${m.domain}/${e.kebab}.client.generated.js';`),
    account ? lines(
      '',
      '/** The signed-in caller. Permissions are display hints; the API authorises every request. */',
      'export class AccountClient {',
      '  constructor(private readonly api: ApiClient) {}',
      '',
      '  me(): Promise<Account> {',
      "    return this.api.request<Account>('GET', ACCOUNT_PATH);",
      '  }',
      shared ? lines(
        '',
        '  /** Active tenants the caller is a member of. */',
        '  tenants(): Promise<TenantMembership[]> {',
        "    return this.api.request<TenantMembership[]>('GET', ACCOUNT_TENANTS_PATH);",
        '  }',
      ) : undefined,
      '}',
    ) : undefined,
    m.identity ? lines(
      '',
      '/**',
      ' * Built-in sign-in. The refresh token is an HttpOnly cookie (Path=/api/auth) that scripts cannot read; refresh and',
      ' * logout need the CSRF header. Never send these requests to another origin.',
      ' */',
      'export class AuthClient {',
      '  constructor(private readonly api: ApiClient) {}',
      '',
      '  login(username: string, password: string): Promise<TokenResponse> {',
      "    return this.api.request<TokenResponse>('POST', `${AUTH_PATH}/login`, { body: { username, password }, auth: false });",
      '  }',
      '',
      '  refresh(): Promise<TokenResponse> {',
      "    return this.api.request<TokenResponse>('POST', `${AUTH_PATH}/refresh`, { headers: { [CSRF_HEADER]: '1' }, auth: false });",
      '  }',
      '',
      '  logout(): Promise<void> {',
      "    return this.api.request<void>('POST', `${AUTH_PATH}/logout`, { headers: { [CSRF_HEADER]: '1' }, auth: false });",
      '  }',
      '}',
    ) : undefined,
    '',
    'export interface Sdk {',
    ...m.entities.map(e => `  readonly ${sdkProperty(e)}: ${sdkClientName(e)};`),
    account ? '  readonly account: AccountClient;' : undefined,
    m.identity ? '  readonly auth: AuthClient;' : undefined,
    '}',
    '',
    'export function createSdk(api: ApiClient): Sdk {',
    '  return {',
    ...m.entities.map(e => `    ${sdkProperty(e)}: new ${sdkClientName(e)}(api),`),
    account ? '    account: new AccountClient(api),' : undefined,
    m.identity ? '    auth: new AuthClient(api),' : undefined,
    '  };',
    '}',
  ));
}
