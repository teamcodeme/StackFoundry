/**
 * The record tool endpoints of an entity (ADR 0069), with its reports and bulk changes (ADR 0070), described once. The controller, the OpenAPI contract, the SDK and
 * the access-control tests are all rendered from this description.
 */
import type { CrudAction, EntityModel, ProjectModel } from '../model.js';
import { recordToolsOf } from './model.js';
import { TREND_INTERVALS } from './reports.js';

type Schema = Readonly<Record<string, unknown>>;

export interface ToolParameter { readonly name: string; readonly required: boolean; readonly schema: Schema; readonly description: string }

export type ToolMethod = 'export' | 'autocomplete' | 'checkUnique' | 'clone' | 'impact' | 'timeline' | 'anonymize' | 'trends' | 'pivot' | 'updateMany' | 'replaceMany' | 'transition';

export interface ToolOperation {
  /** Method of the tools service, and the start of the operation id. */
  readonly name: ToolMethod;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** After the resource. */
  readonly path: string;
  /** The tool needs the permission of the plain request it amounts to. */
  readonly action: CrudAction;
  /** Path has `:id`; a record the caller may not see is a 404. */
  readonly record: boolean;
  readonly summary: string;
  readonly query: readonly ToolParameter[];
  /** Takes the list filters as well (and the order, for the export). */
  readonly filters: 'none' | 'filters' | 'filters-and-sort';
  /** A change of many records: the class of its body, and the body's schema in the contract. */
  readonly bulk?: { readonly body: string; readonly schema: Schema } | undefined;
  /** What a success returns: a schema of RECORD_TOOL_SCHEMAS, the record itself, several records, or a file. */
  readonly result: keyof typeof RECORD_TOOL_SCHEMAS | 'record' | 'records' | 'file';
  readonly resultText: string;
}

const text = { type: 'string' };
const nullable = (schema: Schema) => ({ ...schema, nullable: true });
const object = (properties: Schema) => ({ type: 'object', required: Object.keys(properties), properties });
const list = (items: Schema) => ({ type: 'array', items });
/** Numbers; NUMERIC sums and averages are text, so that no precision is lost. */
const measured = { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] };
const uuid = { type: 'string', format: 'uuid' };

export const RECORD_TOOL_SCHEMAS = {
  FieldSuggestions: object({ field: text, values: { type: 'array', items: text } }),
  FieldAvailability: object({ field: text, available: { type: 'boolean' } }),
  RecordImpact: object({
    deletable: nullable({ type: 'boolean' }),
    dependents: { type: 'array', items: object({ resource: text, relation: text, effect: { type: 'string', enum: ['blocks', 'clears', 'unlinks', 'deletes', 'keeps'] }, count: nullable({ type: 'integer' }) }) },
  }),
  RecordTimeline: object({
    items: { type: 'array', items: object({ at: { type: 'string', format: 'date-time' }, type: { type: 'string', enum: ['change', 'seen'] }, action: text, actor: nullable(text), text }) },
    next: nullable(text),
  }),
  Trend: object({
    date: text, interval: { type: 'string', enum: TREND_INTERVALS }, timeZone: nullable(text), fn: text, field: nullable(text),
    points: list(object({ start: { type: 'string', format: 'date' }, value: measured })),
  }),
  Pivot: object({
    row: text, column: text, fn: text, field: nullable(text),
    columns: list(object({ key: {}, total: measured })),
    rows: list(object({ key: {}, values: list(measured), total: measured })),
    total: measured,
  }),
  AnonymizeResult: object({ id: { type: 'string', format: 'uuid' }, fields: { type: 'array', items: text }, records: { type: 'integer' } }),
} as const;

export const EXPORT_MEDIA_TYPES = ['text/csv', 'application/x-ndjson', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];

export function toolOperations(e: EntityModel, m: ProjectModel): readonly ToolOperation[] {
  const t = recordToolsOf(e, m);
  const out: ToolOperation[] = [{
    name: 'export', method: 'GET', path: 'export', action: 'read', record: false, filters: 'filters-and-sort', result: 'file', resultText: 'The file, as a download',
    summary: 'Everything a list with the same filters and order returns, as a file (at most 100,000 records)',
    query: [
      { name: 'format', required: false, schema: { type: 'string', enum: ['csv', 'ndjson', 'xlsx'], default: 'csv' }, description: 'File format' },
      { name: 'fields', required: false, schema: text, description: 'Comma-separated columns, in this order (default: all the caller may see)' },
    ],
  }];
  if (t.suggest.length) out.push({
    name: 'autocomplete', method: 'GET', path: 'autocomplete', action: 'read', record: false, filters: 'filters', result: 'FieldSuggestions', resultText: 'Distinct values, those that start with q first',
    summary: 'Values of a text field that contain q; list filters narrow them',
    query: [
      { name: 'field', required: true, schema: { type: 'string', enum: t.suggest }, description: 'Field to suggest values of' },
      { name: 'q', required: false, schema: text, description: 'Text the values contain' },
      { name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 }, description: 'Most values to return' },
    ],
  });
  if (t.unique.length) out.push({
    name: 'checkUnique', method: 'GET', path: 'check-unique', action: 'create', record: false, filters: 'none', result: 'FieldAvailability', resultText: 'Whether the value is free',
    summary: 'Whether a value of a unique field is still free',
    query: [
      { name: 'field', required: true, schema: { type: 'string', enum: t.unique }, description: 'Unique field' },
      { name: 'value', required: true, schema: text, description: 'Value to check' },
      { name: 'except', required: false, schema: { type: 'string', format: 'uuid' }, description: 'Record that is being edited' },
    ],
  });
  if (t.clone) out.push({
    name: 'clone', method: 'POST', path: ':id/clone', action: 'create', record: true, filters: 'none', result: 'record', resultText: 'The new record', query: [],
    summary: `A new record with the values of this one, except those in the body${t.mustChange.length ? `. Must be new: ${t.mustChange.join(', ')}` : ''}`,
  });
  if (t.impact) out.push({
    name: 'impact', method: 'GET', path: ':id/impact', action: 'delete', record: true, filters: 'none', result: 'RecordImpact', resultText: 'The records that point at it', query: [],
    summary: 'What deleting the record would do to the records that point at it',
  });
  if (t.timeline) out.push({
    name: 'timeline', method: 'GET', path: ':id/timeline', action: 'read', record: true, filters: 'none', result: 'RecordTimeline', resultText: 'Changes and views',
    summary: 'What happened to the record, newest first',
    query: [
      { name: 'before', required: false, schema: text, description: "The 'next' value of the page before" },
      { name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, description: 'Most changes to return' },
    ],
  });
  if (t.personal.length) out.push({
    name: 'anonymize', method: 'POST', path: ':id/anonymize', action: 'delete', record: true, filters: 'none', result: 'AnonymizeResult', resultText: 'What was removed', query: [],
    summary: `Removes the personal data of the record for good: ${t.personal.map(p => p.property).join(', ')}`,
  });
  const measure = [
    { name: 'fn', required: false, schema: { type: 'string', enum: t.measures.length ? ['count', 'sum', 'avg', 'min', 'max'] : ['count'], default: 'count' }, description: 'What to compute' },
    ...(t.measures.length ? [{ name: 'field', required: false, schema: { type: 'string', enum: t.measures }, description: 'Field to measure (not for count)' }] : []),
  ];
  if (t.dates.length) out.push({
    name: 'trends', method: 'GET', path: 'trends', action: 'read', record: false, filters: 'filters', result: 'Trend', resultText: 'One point per period, without gaps',
    summary: 'A value per day, week, month, quarter or year, over the records a list with the same filters returns (at most 1,000 periods)',
    query: [
      { name: 'date', required: true, schema: { type: 'string', enum: t.dates }, description: 'Date field the trend runs along' },
      { name: 'interval', required: false, schema: { type: 'string', enum: TREND_INTERVALS, default: 'day' }, description: 'Length of a period (weeks begin on Monday)' },
      { name: 'timeZone', required: false, schema: { type: 'string', default: 'UTC' }, description: 'Time zone name in which days begin, such as Asia/Colombo (not for plain dates)' },
      ...measure,
    ],
  });
  if (t.groups.length > 1) out.push({
    name: 'pivot', method: 'GET', path: 'pivot', action: 'read', record: false, filters: 'filters', result: 'Pivot', resultText: 'The table, with totals',
    summary: 'A table of two fields with a value in each cell, over the records a list with the same filters returns (at most 5,000 cells)',
    query: [
      { name: 'row', required: true, schema: { type: 'string', enum: t.groups }, description: 'Field whose values are the rows' },
      { name: 'column', required: true, schema: { type: 'string', enum: t.groups }, description: 'Field whose values are the columns' },
      ...measure,
    ],
  });
  const bulk = (name: ToolMethod, method: 'POST' | 'PUT' | 'PATCH', path: string, summary: string, body: string, schema: Schema): ToolOperation =>
    ({ name, method, path, action: 'update', record: false, filters: 'none', query: [], result: 'records', resultText: 'The records, in the order of the request', summary, bulk: { body, schema } });
  const items = (kind: string) => ({ type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: `#/components/schemas/${bulkItemSchema(kind, e)}` } } } });
  if (t.changeMany) out.push(bulk('updateMany', 'PATCH', 'bulk', 'Change up to 100 records in one transaction, each in its own way: all of them, or none', `Bulk${e.name}UpdateDto`, items('Update')));
  if (t.replaceMany) out.push(bulk('replaceMany', 'PUT', 'bulk', 'Replace up to 100 records in one transaction: all of them, or none', `Bulk${e.name}ReplaceDto`, items('Replace')));
  if (t.transitions.length) {
    const state = { oneOf: t.transitions.map(x => (x.enumName === undefined ? { type: 'boolean' } : { type: 'string', enum: x.values })) };
    out.push(bulk('transition', 'POST', 'bulk-transition', `Move up to 100 records to another state in one transaction: all of them, or none. States: ${t.transitions.map(x => x.field).join(', ')}`, `${e.name}TransitionDto`, {
      type: 'object', additionalProperties: false, required: ['ids', 'field', 'to'], properties: {
        ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: uuid },
        field: { type: 'string', enum: t.transitions.map(x => x.field) },
        to: state,
        from: { type: 'array', minItems: 1, items: state, description: 'Values the field may have now; a record in another state fails the request (409)' },
        remarks: { type: 'string', maxLength: 500, description: 'Kept in the audit log, so no personal data' },
      },
    }));
  }
  return out;
}

/** Name of the contract schema of one item of a bulk change: the plain body, and the record's id. */
export const bulkItemSchema = (kind: string, e: EntityModel): string => `Bulk${kind}${e.name}`;

/** Status of a success. */
export const toolStatus = (op: ToolOperation): 200 | 201 => (op.name === 'clone' ? 201 : 200);
