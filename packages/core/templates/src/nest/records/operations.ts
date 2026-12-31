/**
 * The record tool endpoints of an entity (ADR 0069), described once. The controller, the OpenAPI contract, the SDK and
 * the access-control tests are all rendered from this description.
 */
import type { CrudAction, EntityModel, ProjectModel } from '../model.js';
import { recordToolsOf } from './model.js';

type Schema = Readonly<Record<string, unknown>>;

export interface ToolParameter { readonly name: string; readonly required: boolean; readonly schema: Schema; readonly description: string }

export type ToolMethod = 'export' | 'autocomplete' | 'checkUnique' | 'clone' | 'impact' | 'timeline' | 'anonymize';

export interface ToolOperation {
  /** Method of the tools service, and the start of the operation id. */
  readonly name: ToolMethod;
  readonly method: 'GET' | 'POST';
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
  /** What a success returns: a schema of RECORD_TOOL_SCHEMAS, the record itself, or a file. */
  readonly result: keyof typeof RECORD_TOOL_SCHEMAS | 'record' | 'file';
  readonly resultText: string;
}

const text = { type: 'string' };
const nullable = (schema: Schema) => ({ ...schema, nullable: true });
const object = (properties: Schema) => ({ type: 'object', required: Object.keys(properties), properties });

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
  return out;
}

/** Status of a success. */
export const toolStatus = (op: ToolOperation): 200 | 201 => (op.name === 'clone' ? 201 : 200);
