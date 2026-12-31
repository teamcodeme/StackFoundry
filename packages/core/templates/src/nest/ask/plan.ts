import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/ask/ask.plan.generated.ts — what the model is told, and the strict reading of what it answers. */
export function askPlan(): string {
  return file(`${GENERATED_TS}
// Questions in plain language (ADR 0076). The model chooses one read request of this API and fills in its parameters. It
// writes no SQL and sees no records. Its answer is input like any other: it is read strictly here, and the request it
// describes goes through the checks that a request over HTTP goes through.
import { BadRequestException } from '@nestjs/common';
import type { FilterSpec } from '../common/query/list-query.generated.js';
import type { AskResource } from './ask.resources.generated.js';

export const ASK_ACTIONS = ['list', 'aggregate', 'trends', 'pivot'] as const;
export type AskAction = (typeof ASK_ACTIONS)[number];
type Raw = Record<string, string | string[]>;

export interface RelatedPlan { readonly parameter: string; readonly parameters: Readonly<Raw> }
export interface AskPlan {
  readonly answerable: boolean;
  readonly note: string;
  readonly resource: string;
  readonly action: AskAction;
  readonly parameters: Readonly<Raw>;
  readonly related: readonly RelatedPlan[];
}

/** A resource as one caller sees it. */
export interface VisibleResource { readonly of: AskResource; readonly hidden: readonly string[] }

const MAX_PARAMETERS = 40;
const MAX_RELATED = 3;
const MAX_NOTE = 500;

const PARAMETERS = {
  type: 'array',
  items: {
    type: 'object', additionalProperties: false, required: ['name', 'value'],
    properties: { name: { type: 'string' }, value: { type: 'string' } },
  },
} as const;

/** The form of the model's answer, as a JSON schema. */
export function planSchema(resources: readonly VisibleResource[]): Record<string, unknown> {
  return {
    type: 'object', additionalProperties: false,
    required: ['answerable', 'note', 'resource', 'action', 'parameters', 'related'],
    properties: {
      answerable: { type: 'boolean' },
      note: { type: 'string' },
      resource: { type: 'string', enum: resources.map(r => r.of.resource) },
      action: { type: 'string', enum: [...ASK_ACTIONS] },
      parameters: PARAMETERS,
      related: {
        type: 'array',
        items: { type: 'object', additionalProperties: false, required: ['parameter', 'parameters'], properties: { parameter: { type: 'string' }, parameters: PARAMETERS } },
      },
    },
  };
}

export const INSTRUCTIONS = \`You turn a question about business data into one read request of a REST API. You choose the request; the API runs it
and shows the result to the person who asked. You never see the data, so do not guess what the result will be.

Answer with one JSON object:
- answerable: false when no single request below can answer the question, when the question asks to change something, or
  when it is not about this data. Then say why in note, choose any resource and action, and leave the lists empty.
- note: one short sentence, in the language of the question, that says how you understood it. For example: "Orders placed
  in March 2026, counted per status." Name every assumption that changes the result.
- resource: the resource to read.
- action and its parameters. Every value is text.
  - list: the records. Optional: page (from 0), size, sort ("field,asc" or "field,desc"; repeat it to sort by more).
  - aggregate: one number, or one number per group. fn (count, sum, avg, min, max), field (a number field; not with count),
    groupBy (a string, enum, boolean, date, integer or uuid field). At most 100 groups, the largest first.
  - trends: a number per period. date (a date or instant field; required), interval (day, week, month, quarter, year), fn and field
    as above, timeZone (only for an instant field: the time zone of the person).
  - pivot: a table of two fields. row and column (as groupBy), fn and field as above.
  - filters, for every action: "field.operator" with the operators listed for the field. contains ignores case. in takes values
    separated by commas. specified takes true (has a value) or false (is empty). Filters are combined with AND.
- related: conditions on a record that the resource refers to, by something else than its id. Each entry has parameter (a field shown
  with an arrow) and parameters (filters on the resource behind the arrow). Example: orders of the customer Silva:
  {"parameter":"customerId","parameters":[{"name":"lastName.contains","value":"Silva"}]}. Leave it empty otherwise.

Use only the resources, fields, operators and enum values below. Formats: date 2026-03-31; instant 2026-03-31T18:30:00+05:30;
numbers with a point and without separators. For "how many", use aggregate with count. For "the latest" or "the top", use list with
sort and size. For a period, use gte its first moment and lt the first moment after it. When a part of the question has no field, do not
leave that part out silently: say so in note, or set answerable to false when the result would mislead.\`;

const field = (name: string, f: FilterSpec, r: VisibleResource): string => {
  const kind = f.kind === 'enum' ? \`enum(\${(f.enumValues ?? []).join('|')})\` : f.kind;
  const target = r.of.references[name];
  const note = r.of.notes[name];
  return \`  \${name}\${target === undefined ? '' : \` -> \${target}\`} \${kind}: \${f.ops.join(' ')}\${name in r.of.spec.sortable ? '; sort' : ''}\${note === undefined ? '' : \` # \${note.replace(/\\s+/g, ' ').slice(0, 200)}\`}\`;
};

/** The part of the API that the caller may read, as text for the model. */
export function describeResources(resources: readonly VisibleResource[]): string {
  const visible = new Set(resources.map(r => r.of.resource));
  const one = (r: VisibleResource): string => {
    const seen = { ...r, of: { ...r.of, references: Object.fromEntries(Object.entries(r.of.references).filter(([, target]) => visible.has(target))) } };
    const about = r.of.about === null ? '' : \`: \${r.of.about.replace(/\\s+/g, ' ').slice(0, 400)}\`;
    return [\`\${r.of.resource} (\${r.of.name}\${about}), page size at most \${r.of.spec.maxPageSize}\`,
      ...Object.entries(r.of.spec.filters).filter(([name]) => !r.hidden.includes(name)).map(([name, f]) => field(name, f, seen))].join('\\n');
  };
  return \`Resources:\\n\\n\${resources.map(one).join('\\n\\n')}\`;
}

/** The question with the caller's date and time, so that "yesterday" means their yesterday. */
export function askMessage(question: string, timeZone: string, now = new Date()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long', timeZoneName: 'longOffset',
  }).formatToParts(now).map(p => [p.type, p.value]));
  const offset = parts['timeZoneName']!.replace('GMT', '') || '+00:00';
  return \`Time zone of the person: \${timeZone}\\nTime there: \${parts['weekday']}, \${parts['year']}-\${parts['month']}-\${parts['day']}T\${parts['hour']}:\${parts['minute']}:00\${offset}\\n\\nQuestion: \${question}\`;
}

const bad = (message: string): never => { throw new BadRequestException(message); };
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, name: string): string => (typeof value === 'string' ? value : bad(\`\${name} must be text.\`));

function parametersOf(value: unknown): Raw {
  if (!Array.isArray(value) || value.length > MAX_PARAMETERS) return bad(\`parameters must be a list of at most \${MAX_PARAMETERS} entries.\`);
  const out = new Map<string, string | string[]>();
  for (const entry of value) {
    if (!isObject(entry)) return bad('Every parameter must have a name and a value.');
    const [name, content] = [text(entry['name'], 'name'), text(entry['value'], 'value')];
    const before = out.get(name);
    if (before !== undefined && name !== 'sort') return bad(\`Parameter '\${name.slice(0, 64)}' may be given only once.\`);
    out.set(name, before === undefined ? content : [before, content].flat());
  }
  return Object.fromEntries(out);
}

/** Reads the model's answer. Whatever is not a plan is a 400, and never reaches a service. */
export function parsePlan(answer: string): AskPlan {
  let value: unknown;
  try { value = JSON.parse(answer); } catch { return bad('The answer must be one JSON object.'); }
  if (!isObject(value)) return bad('The answer must be one JSON object.');
  if (typeof value['answerable'] !== 'boolean') return bad('answerable must be true or false.');
  const note = text(value['note'], 'note').trim().slice(0, MAX_NOTE);
  if (!value['answerable']) return { answerable: false, note, resource: '', action: 'list', parameters: {}, related: [] };
  const action = ASK_ACTIONS.find(a => a === value['action']) ?? bad(\`action must be one of \${ASK_ACTIONS.join(', ')}.\`);
  const related = value['related'];
  if (!Array.isArray(related) || related.length > MAX_RELATED) return bad(\`related must be a list of at most \${MAX_RELATED} entries.\`);
  return {
    answerable: true, note, action, resource: text(value['resource'], 'resource'), parameters: parametersOf(value['parameters']),
    related: related.map((entry): RelatedPlan => (isObject(entry) ? { parameter: text(entry['parameter'], 'parameter'), parameters: parametersOf(entry['parameters']) } : bad('Every entry of related must be an object.'))),
  };
}

/** The request over HTTP that gives the same result. */
export function requestUrl(resource: string, action: AskAction, parameters: Readonly<Raw>): string {
  const query = new URLSearchParams(Object.entries(parameters).flatMap(([name, value]) => [value].flat().map((v): [string, string] => [name, v]))).toString();
  return \`/api/\${resource}\${action === 'list' ? '' : \`/\${action}\`}\${query === '' ? '' : \`?\${query}\`}\`;
}

`);
}
