import { AUDIT_COLUMNS, DRAFT_COLUMNS, OWNER_PROPERTY, type EntityModel, type FieldModel, type ProjectModel, type RelationModel } from '../nest/model.js';
import { pgName } from '../nest/database/schema.js';
import { includableRelations } from '../nest/entity/includes.js';
import { searchFields } from '../nest/search/search.js';
import { featureFilters, filterKind, sortableOf } from '../nest/entity/model-files.js';
import { isBinary, ownerMany, ownerSingle } from '../nest/entity/types.js';
import { isSynced, recordShape } from '../nest/offline/model.js';
import { recordToolsOf, type DependentModel, type RecordToolsModel } from '../nest/records/model.js';
import { referencesOf, remotePath } from '../nest/federation/references.js';
import { exampleValue } from '../nest/shared/code.js';
import { goPackage } from '../nest/shared/stack.js';
import { GENERATED_GO, SCAFFOLD_GO, block, doc, imports, pairs, prose, rows, str, strings, when, whenAny, type Pair, type Row } from './code.js';
import { enumNames } from './enums.js';
import { Names, exported } from './names.js';
import { goPattern } from './pattern.js';
import { modulePath } from './project.js';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const DEFAULT_BLOB_BYTES = 1_048_576;
const DEFAULT_JSON_BYTES = 65_536;
export const INTEGERS = { integer: ['-2147483648', '2147483647'], long: ['-9007199254740991', '9007199254740991'] } as const;

/** Names of the package besides the type of the entity. */
export const ENTITY_PACKAGE_NAMES = ['Descriptor'] as const;

export const KINDS: Readonly<Record<FieldModel['kind'], string>> = {
  string: 'Text', text: 'Text', enum: 'Enum', uuid: 'UUID', integer: 'Integer', long: 'Integer', float: 'Real', double: 'Double', decimal: 'Decimal', boolean: 'Boolean',
  date: 'Date', time: 'Time', instant: 'Instant', zonedDateTime: 'Instant', duration: 'Duration', blob: 'Binary', imageBlob: 'Binary', json: 'JSON', list: 'List',
};
export const FILTER_KINDS: Readonly<Record<string, string>> = {
  string: 'String', integer: 'Integer', number: 'Number', decimal: 'Decimal', boolean: 'Boolean', date: 'Date', time: 'Time', instant: 'Instant', uuid: 'UUID', enum: 'Enum', duration: 'Duration',
};
export const OPERATORS: Readonly<Record<string, string>> = {
  equals: 'Equals', notEquals: 'NotEquals', in: 'In', contains: 'Contains', gt: 'Greater', gte: 'AtLeast', lt: 'Less', lte: 'AtMost', specified: 'Specified',
};

/** A literal on one line, without what is undefined. */
export const inline = (entries: readonly Pair[]): string => `{${entries.filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value!}`).join(', ')}}`;
export const text = (value: string | undefined): string | undefined => (value ? str(value) : undefined);
export const number = (value: number | undefined): string | undefined => (value ? String(value) : undefined);

/** internal/modules/<domain>/<entity>/<entity>.generated.go: the type, its description, and how one becomes the other. */
export function entityFile(e: EntityModel, m: ProjectModel): string {
  const properties = propertiesOf(e, m);
  const body = [
    typeDeclaration(e, properties),
    `// Descriptor tells the service how ${e.name} is stored, checked, listed and protected.\nfunc Descriptor() *record.Entity {\n\treturn ${descriptor(e, m).split('\n').map((line, i) => (i && line ? `\t${line}` : line)).join('\n')}\n}`,
    readFunction(e, properties),
    writeFunction(e, properties),
  ].join('\n\n');
  const own = modulePath(m);
  const uses = (prefix: string) => body.includes(prefix);
  const used = [
    ...(uses('time.') ? ['time'] : []), ...(uses('json.') ? ['encoding/json'] : []), ...(uses('errors.Join') ? ['errors'] : []),
    ...(uses('enums.') ? [`${own}/internal/enums`] : []), `${own}/internal/platform/query`, `${own}/internal/platform/record`,
    ...(uses('reference.Remote') ? [`${own}/internal/platform/reference`] : []),
  ];
  return `${GENERATED_GO}

// Package ${goPackage(e.kebab)} describes ${e.name}.
package ${goPackage(e.kebab)}

${imports(own, used)}

${body}
`;
}

/** internal/modules/<domain>/<entity>/<entity>.go, yours. */
export function entityRules(e: EntityModel, m: ProjectModel): string {
  return `${SCAFFOLD_GO}

package ${goPackage(e.kebab)}

import "${modulePath(m)}/internal/platform/record"

// rules are your own rules about ${e.name}. record.Rules says what each of them may do, for example:
//
//	BeforeSave: func(ctx context.Context, tx pgx.Tx, before, after *${e.name}) error {
//		return problem.Conflict("Not on a Sunday.")
//	},
func rules() record.Rules[${e.name}] {
	return record.Rules[${e.name}]{}
}
`;
}

/** What a Go pattern cannot say, for the check before anything is generated. */
export const patternProblems = (m: ProjectModel): string[] =>
  m.entities.flatMap(e => e.fields.flatMap(f => {
    const converted = f.pattern === undefined ? undefined : goPattern(f.pattern);
    return converted?.error ? [`${e.name}.${f.name}: the pattern ${f.pattern!} does not work in Go: ${converted.error}`] : [];
  }));

// The type --------------------------------------------------------------------------------------------------------------

interface Property {
  readonly name: string;
  readonly go: string;
  readonly type: string;
  readonly comment?: string | undefined;
  /** The expression that reads it from `values`. */
  readonly read: string;
  /** The value that goes back into `values`, or a call that puts it there and may fail. */
  readonly write?: { readonly value: string } | { readonly call: string } | undefined;
}

function propertiesOf(e: EntityModel, m: ProjectModel): Property[] {
  const names = new Names(['ID']);
  const receiver = 'r';
  const simple = (name: string, type: string, optional: boolean, write: boolean, comment?: string): Property => {
    const go = names.take(exported(name));
    return {
      name, go, type: optional ? `*${type}` : type, comment,
      read: `record.${optional ? 'Optional' : 'Value'}[${type}](values, ${str(name)})`,
      write: write ? { value: optional ? `record.Null(${receiver}.${go})` : `${receiver}.${go}` } : undefined,
    };
  };
  const enumerated = (name: string, type: string, optional: boolean, comment?: string): Property => {
    const go = names.take(exported(name));
    return {
      name, go, type: optional ? `*${type}` : type, comment,
      read: `record.${optional ? 'OptionalString' : 'String'}[${type}](values, ${str(name)})`,
      write: { value: optional ? `record.NullString(${receiver}.${go})` : `string(${receiver}.${go})` },
    };
  };
  const bytes = (name: string, type: string, comment?: string): Property => {
    const go = names.take(exported(name));
    return { name, go, type, comment, read: `record.Value[${type}](values, ${str(name)})`, write: { value: `record.NullBytes(${receiver}.${go})` } };
  };
  const list = (f: FieldModel, comment?: string): Property => {
    const go = names.take(exported(f.name));
    const item = f.enumName ? `enums.${enumNames(m.enums).type(f.enumName)}` : { string: 'string', boolean: 'bool' }[f.tsType.replace(/\[\]$/, '')] ?? 'float64';
    return { name: f.name, go, type: `[]${item}`, comment, read: `record.Items[${item}](values, ${str(f.name)})`, write: { call: `record.SetItems(values, ${str(f.name)}, ${receiver}.${go})` } };
  };
  const field = (f: FieldModel): Property => {
    const comment = f.doc ? `// ${prose(f.doc)}` : undefined;
    switch (f.kind) {
      case 'list': return list(f, comment);
      case 'json': return bytes(f.name, 'json.RawMessage', comment);
      case 'blob': case 'imageBlob': return bytes(f.name, '[]byte', comment);
      case 'enum': return enumerated(f.name, `enums.${enumNames(m.enums).type(f.enumName!)}`, !f.required, comment);
      case 'integer': case 'long': return simple(f.name, 'int64', !f.required && !f.version, !f.version, f.version ? '// The number of the version. Every change adds one.' : comment);
      case 'float': case 'double': return simple(f.name, 'float64', !f.required, true, comment);
      case 'boolean': return simple(f.name, 'bool', !f.required, true, comment);
      case 'instant': case 'zonedDateTime': return simple(f.name, 'time.Time', !f.required, true, comment);
      default: return simple(f.name, 'string', !f.required, true, comment);
    }
  };
  return [
    { name: 'id', go: 'ID', type: 'string', comment: '// Empty for a new record.', read: 'record.Value[string](values, "id")' },
    ...e.fields.flatMap(f => [field(f), ...(f.kind === 'imageBlob' ? [simple(`${f.name}ContentType`, 'string', true, true)] : [])]),
    ...e.relations.filter(ownerSingle).map(r => simple(r.dtoProperty!, 'string', !r.required, true, `// The id of the ${r.target}.`)),
    ...(e.features.audited ? [simple('createdBy', 'string', true, false, '// Set by the service (@Audited).'), simple('createdDate', 'time.Time', false, false), simple('lastModifiedBy', 'string', true, false), simple('lastModifiedDate', 'time.Time', false, false)] : []),
    ...(e.features.draftable ? [simple(DRAFT_PROPERTIES[0], 'bool', false, false, '// Set by the service (@Draftable).'), simple(DRAFT_PROPERTIES[1], 'string', true, false)] : []),
    ...(e.policy.rows === 'owner' ? [simple(OWNER_PROPERTY, 'string', true, false, '// The subject of the caller who created the record.')] : []),
  ];
}

const DRAFT_PROPERTIES = ['isDraft', 'draftOfId'] as const;

function typeDeclaration(e: EntityModel, properties: readonly Property[]): string {
  const fields: Row[] = properties.map(p => ({ comment: p.comment, cells: [p.go, p.type] }));
  return [
    doc(e.name, e.doc, 'is a record as your own rules see it.'),
    `type ${e.name} ${block('struct {', rows(fields))}`,
  ].join('\n');
}

function readFunction(e: EntityModel, properties: readonly Property[]): string {
  return `func read(values record.Values) *${e.name} {\n\treturn &${block(`${e.name}{`, pairs(properties.map(p => [p.go, p.read]))).split('\n').join('\n\t')}\n}`;
}

function writeFunction(e: EntityModel, properties: readonly Property[]): string {
  const values = properties.filter(p => p.write && 'value' in p.write).map(p => `\tvalues[${str(p.name)}] = ${(p.write as { value: string }).value}`);
  const calls = properties.flatMap(p => (p.write && 'call' in p.write ? [p.write.call] : []));
  const result = calls.length === 0 ? 'nil' : calls.length === 1 ? calls[0]! : ['errors.Join(', ...calls.map(c => `\t\t${c},`), '\t)'].join('\n');
  const uses = values.length + calls.length > 0;
  return [`func write(${uses ? 'r' : '_'} *${e.name}, ${uses ? 'values' : '_'} record.Values) error {`, ...values, `\treturn ${result}`, '}'].join('\n');
}

// The description -------------------------------------------------------------------------------------------------------

function descriptor(e: EntityModel, m: ProjectModel): string {
  const tools = recordToolsOf(e, m);
  const singles = e.relations.filter(ownerSingle);
  const manys = e.relations.filter(ownerMany);
  const each = <T>(type: string, items: readonly T[], line: (item: T) => string): string | undefined => whenAny(items, all => block(`[]${type}{`, all.map(item => `${line(item)},`)));
  const f = e.features;
  return block('&record.Entity{', pairs([
    ['Name', str(e.name)],
    ['Key', str(e.kebab)],
    ['Resource', str(e.resource)],
    ['Table', str(pgName(e.table))],
    ['ReadOnly', when(e.readOnly)],
    ['Global', when(m.tenancy.mode !== 'single' && e.scope === 'global')],
    ['Fields', each('record.Field', e.fields.flatMap(x => fieldLiterals(x, m)), x => x)],
    ['Files', each('record.File', e.files ?? [], f => inline([['Name', str(f.name)], ['Path', str(f.kebab)], ['Column', str(f.column)], ['Image', when(f.image)], ['MaxBytes', String(f.maxBytes)]]))],
    ['References', each('record.Reference', singles, r => reference(r))],
    ['Remotes', each('reference.Remote', referencesOf(m, e), r => inline([['Property', str(r.property)], ['Service', str(r.service)], ['Resource', str(r.resource)], ['Method', r.rpc && str(remotePath(r))]]))],
    ['Links', each('record.Links', manys, r => links(r))],
    ['Version', text(e.versionField)],
    ['Audited', when(f.audited)],
    ['SoftDelete', when(f.softDelete)],
    ['Draftable', when(f.draftable)],
    ['Owned', when(e.policy.rows === 'owner')],
    ['ActiveStatus', when(f.activeStatus)],
    ['Receipts', e.receiptTable ? str(pgName(e.receiptTable)) : undefined],
    ['List', listSpec(e, m)],
    ['Includes', whenAny(includableRelations(e, m).map(r => r.name), strings)],
    ['Search', m.search && f.searchable ? whenAny(searchFields(e).map(x => x.name), strings) : undefined],
    ['Federated', when(m.tenancy.mode === 'shared' && f.federated)],
    ['Offline', isSynced(m, e) ? str(recordShape(e)) : undefined],
    ['Suggest', whenAny(tools.suggest, strings)],
    ['Unique', whenAny(tools.unique, strings)],
    ['MustChange', whenAny(tools.mustChange, strings)],
    ['Copied', tools.clone ? whenAny(tools.copied.map(([property]) => property), strings) : undefined],
    ['Dependents', each('record.Dependent', dependents(e, m, tools), x => x)],
    ['Personal', each('record.Personal', tools.personal, p => inline([['Property', str(p.property)], ['Text', when(p.rule === 'text')], ['Suffix', text(p.suffix)], ['MaxLength', number(p.maxLength)]]))],
    ['Timeline', when(tools.timeline)],
    ['Trends', when(tools.dates.length > 0)],
    ['Pivot', when(tools.groups.length > 0)],
    ['States', each('record.State', tools.transitions, t => inline([['Field', str(t.field)], ['Values', `[]any{${t.values.map(v => (typeof v === 'string' ? str(v) : String(v))).join(', ')}}`]]))],
    ['Hooks', 'rules().Hooks(read, write)'],
  ]));
}

function fieldLiterals(f: FieldModel, m: ProjectModel): string[] {
  const element = f.kind === 'list' ? (f.enumName ? 'Enum' : { string: 'Text', boolean: 'Boolean' }[f.tsType.replace(/\[\]$/, '')] ?? 'Double') : undefined;
  const limits = f.kind === 'integer' || f.kind === 'long' ? INTEGERS[f.kind] : undefined;
  const values = f.enumName ? m.enums.find(x => x.name === f.enumName)!.values.map(v => v.name) : undefined;
  const texts = f.kind === 'string' || f.kind === 'text';
  const main = inline([
    ['Name', str(f.name)],
    ['Column', str(f.column)],
    ['Kind', `record.${KINDS[f.kind]}`],
    ['Required', when(f.required || f.version)],
    ['Default', defaultValue(f)],
    ['MinLength', number(f.minLength)],
    ['MaxLength', texts ? String(f.maxLength ?? (f.kind === 'text' ? 1_000_000 : 255)) : element === 'Text' ? String(f.maxLength ?? 255) : undefined],
    ['Pattern', f.pattern === undefined ? undefined : str(goPattern(f.pattern).pattern!)],
    ['Min', text(f.min ?? limits?.[0])],
    ['Max', text(f.max ?? limits?.[1])],
    ['MinBytes', number(f.minBytes)],
    ['MaxBytes', isBinary(f) ? String(f.maxBytes ?? DEFAULT_BLOB_BYTES) : f.kind === 'json' ? String(f.maxBytes ?? DEFAULT_JSON_BYTES) : undefined],
    ['Values', values && strings(values)],
    ['Element', element && `record.${element}`],
    ['ContentType', f.kind === 'imageBlob' ? str(`${f.name}ContentType`) : undefined],
  ]);
  if (f.kind !== 'imageBlob') return [main];
  return [main, inline([['Name', str(`${f.name}ContentType`)], ['Column', str(`${f.column}_content_type`)], ['Kind', 'record.Enum'], ['Values', strings(IMAGE_TYPES)]])];
}

/** The default in the Go type of the field (see record.Kind). */
function defaultValue(f: FieldModel): string | undefined {
  if (f.tsDefault === undefined || f.version) return undefined;
  switch (f.kind) {
    case 'integer': case 'long': return `int64(${f.tsDefault})`;
    case 'float': case 'double': return `float64(${f.tsDefault})`;
    case 'boolean': return f.tsDefault;
    default: return str(String(exampleValue(f.tsDefault)));
  }
}

const display = (r: RelationModel): string | undefined => (r.displayField && r.displayField !== 'id' ? str(r.displayField) : undefined);

const reference = (r: RelationModel): string =>
  inline([['Name', str(r.name)], ['Property', str(r.dtoProperty!)], ['Column', str(r.joinColumn!)], ['Target', str(r.target)], ['Display', display(r)], ['Required', when(r.required)]]);

const links = (r: RelationModel): string =>
  inline([['Name', str(r.name)], ['Property', str(r.dtoProperty!)], ['Table', str(pgName(r.joinTable!.name))], ['Own', str(r.joinTable!.ownerColumn)], ['Other', str(r.joinTable!.targetColumn)], ['Target', str(r.target)], ['Display', display(r)]]);

function dependents(e: EntityModel, m: ProjectModel, tools: RecordToolsModel): string[] {
  const effects: Readonly<Record<DependentModel['effect'], string>> = { blocks: 'Blocks', clears: 'Clears', unlinks: 'Unlinks', deletes: 'Deletes', keeps: 'Keeps' };
  return (e.actions.includes('delete') ? tools.dependents : []).map(d => inline([
    ['Target', str(m.entities.find(x => x.kebab === d.policyEntity)!.name)],
    ['Relation', str(d.relation)],
    ['Effect', `record.${effects[d.effect]}`],
    ['Column', str(d.column)],
    ['JoinTable', text(d.join?.table)],
    ['JoinOther', text(d.join?.other)],
    ['Drafts', when(d.relation === 'drafts' && d.column === DRAFT_COLUMNS.draftOfId)],
  ]));
}

/** The columns of the properties that the features add. */
const FEATURE_COLUMNS: Readonly<Record<string, string>> = { ...Object.fromEntries(AUDIT_COLUMNS.map(c => [c.property, c.column])), isDraft: DRAFT_COLUMNS.isDraft, draftOfId: DRAFT_COLUMNS.draftOfId };

function listSpec(e: EntityModel, m: ProjectModel): string {
  const entry = (name: string, column: string, kind: string, ops: readonly string[], values?: readonly string[]): string =>
    `${inline([['Name', str(name)], ['Column', str(column)], ['Kind', `query.${FILTER_KINDS[kind]!}`], ['Ops', `[]query.Op{${ops.map(op => `query.${OPERATORS[op]!}`).join(', ')}}`], ['Values', values && strings(values)]])},`;
  const fields = [
    entry('id', 'id', 'uuid', ['equals', 'in']),
    ...e.fields.filter(f => f.filters.length).map(f => entry(f.name, f.column, filterKind(f), f.filters, f.enumName ? m.enums.find(x => x.name === f.enumName)!.values.map(v => v.name) : undefined)),
    ...e.relations.filter(ownerSingle).map(r => entry(r.dtoProperty!, r.joinColumn!, 'uuid', ['equals', 'in', 'specified'])),
    ...featureFilters(e).map(([name, ops, kind]) => entry(name, FEATURE_COLUMNS[name]!, kind, ops)),
  ];
  const column = (property: string) => FEATURE_COLUMNS[property] ?? e.fields.find(f => f.name === property)?.column ?? property;
  return block('query.Spec{', pairs([
    ['Fields', block('[]query.Field{', fields)],
    ['Sortable', block('map[string]string{', pairs(sortableOf(e).map(name => [str(name), str(column(name))])))],
    ['MaxPageSize', String(m.security.maxPageSize)],
  ]));
}
