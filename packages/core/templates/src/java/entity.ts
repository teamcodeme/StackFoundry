import { AUDIT_COLUMNS, DRAFT_COLUMNS, OWNER_PROPERTY, type EntityModel, type FieldModel, type ProjectModel, type RelationModel } from '../nest/model.js';
import { goPattern } from '../go/pattern.js';
import { pgName } from '../nest/database/schema.js';
import { includableRelations } from '../nest/entity/includes.js';
import { featureFilters, filterKind, sortableOf } from '../nest/entity/model-files.js';
import { isBinary, ownerMany, ownerSingle } from '../nest/entity/types.js';
import { referencesOf, remotePath } from '../nest/federation/references.js';
import { isSynced, recordShape } from '../nest/offline/model.js';
import { recordToolsOf, type RecordToolsModel } from '../nest/records/model.js';
import { searchFields } from '../nest/search/search.js';
import { exampleValue } from '../nest/shared/code.js';
import { GENERATED_JAVA, JavaFile, SCAFFOLD_JAVA, call, doc, indent, str, strings } from './code.js';
import { enumPackage } from './enums.js';
import { basePackage, entityPackage, fieldName, upperFirst } from './names.js';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const DEFAULT_BLOB_BYTES = 1_048_576;
const DEFAULT_JSON_BYTES = 65_536;
export const INTEGERS = { integer: ['-2147483648', '2147483647'], long: ['-9007199254740991', '9007199254740991'] } as const;

export const KINDS: Readonly<Record<FieldModel['kind'], string>> = {
  string: 'TEXT', text: 'TEXT', enum: 'ENUM', uuid: 'UUID', integer: 'INTEGER', long: 'INTEGER', float: 'REAL', double: 'DOUBLE', decimal: 'DECIMAL', boolean: 'BOOLEAN',
  date: 'DATE', time: 'TIME', instant: 'INSTANT', zonedDateTime: 'INSTANT', duration: 'DURATION', blob: 'BINARY', imageBlob: 'BINARY', json: 'JSON', list: 'LIST',
};
/** The classes of your own code. A duration stays a text: ISO 8601 has some that no class of Java holds, such as P1Y2D. */
const TYPES: Readonly<Partial<Record<FieldModel['kind'], string>>> = {
  uuid: 'java.util.UUID', integer: 'java.lang.Long', long: 'java.lang.Long', float: 'java.lang.Double', double: 'java.lang.Double', decimal: 'java.math.BigDecimal', boolean: 'java.lang.Boolean',
  date: 'java.time.LocalDate', time: 'java.time.LocalTime', instant: 'java.time.Instant', zonedDateTime: 'java.time.Instant', json: 'tools.jackson.databind.JsonNode',
};
export const OPERATORS: Readonly<Record<string, string>> = {
  equals: 'EQUALS', notEquals: 'NOT_EQUALS', in: 'IN', contains: 'CONTAINS', gt: 'GREATER', gte: 'AT_LEAST', lt: 'LESS', lte: 'AT_MOST', specified: 'SPECIFIED',
};

/** The classes in the package of an entity: the record, its description, and your rules about it. */
export const entityClasses = (e: Pick<EntityModel, 'name'>) => ({ record: e.name, description: `${e.name}Description`, rules: `${e.name}Rules` });

const fileOf = (e: EntityModel, m: ProjectModel): JavaFile => new JavaFile(entityPackage(m, e.kebab), Object.values(entityClasses(e)));

/** What a pattern of the schema cannot say in RE2, for the check before anything is generated. */
export const patternProblems = (m: ProjectModel): string[] =>
  m.entities.flatMap(e => e.fields.flatMap(f => {
    const converted = f.pattern === undefined ? undefined : goPattern(f.pattern);
    return converted?.error ? [`${e.name}.${f.name}: the pattern ${f.pattern!} does not work in a Java service: ${converted.error}`] : [];
  }));

// The class -------------------------------------------------------------------------------------------------------------

interface Property {
  readonly name: string;
  /** The name of the field and, after get and set, of its accessors. */
  readonly field: string;
  readonly accessor: string;
  readonly type: string;
  /** The type of the values in a list. */
  readonly item?: string | undefined;
  readonly comment: string;
  /** Your rules may change it. */
  readonly writable: boolean;
}

function propertiesOf(e: EntityModel, m: ProjectModel, file: JavaFile): Property[] {
  const taken = new Set<string>();
  const property = (name: string, type: string, comment: string, writable: boolean, item?: string): Property => {
    let field = fieldName(name);
    for (let i = 2; taken.has(upperFirst(field)); i++) field = fieldName(name) + i;
    taken.add(upperFirst(field));
    return { name, field, accessor: upperFirst(field), type: item ? `${file.use('java.util.List')}<${item}>` : type, item, comment, writable };
  };
  const text = file.use('java.lang.String');
  const [uuid, instant] = ['java.util.UUID', 'java.time.Instant'];
  const enumOf = (name: string) => file.use(`${enumPackage(m)}.${name}`);
  const own = (f: FieldModel): Property => {
    const about = doc(f.doc, `The field ${f.name} of the schema${f.required || f.version ? '' : '; null without a value'}.`);
    if (f.version) return property(f.name, file.use('java.lang.Long'), '/** The number of the version. Every change adds one. */', false);
    if (f.kind === 'list') return property(f.name, '', about, true, f.enumName ? enumOf(f.enumName) : { string: text, boolean: file.use('java.lang.Boolean') }[f.tsType.replace(/\[\]$/, '')] ?? file.use('java.lang.Double'));
    if (f.kind === 'enum') return property(f.name, enumOf(f.enumName!), about, true);
    if (f.kind === 'blob' || f.kind === 'imageBlob') return property(f.name, 'byte[]', about, true);
    return property(f.name, file.use(TYPES[f.kind] ?? 'java.lang.String'), about, true);
  };
  const set = (feature: string) => `/** Set by the service (${feature}). */`;
  return [
    property('id', file.use(uuid), '/** Null for a new record. */', false),
    ...e.fields.flatMap(f => [own(f), ...(f.kind === 'imageBlob' ? [property(`${f.name}ContentType`, text, `/** The type of the image in ${f.name}. */`, true)] : [])]),
    ...e.relations.filter(ownerSingle).map(r => property(r.dtoProperty!, file.use(uuid), `/** The id of the ${r.target}${r.required ? '' : '; null without one'}. */`, true)),
    ...(e.features.audited ? AUDIT_COLUMNS.map(c => property(c.property, c.property.endsWith('Date') ? file.use(instant) : text, set('&#64;Audited'), false)) : []),
    ...(e.features.draftable ? [property('isDraft', file.use('java.lang.Boolean'), set('&#64;Draftable'), false), property('draftOfId', file.use(uuid), set('&#64;Draftable'), false)] : []),
    ...(e.policy.rows === 'owner' ? [property(OWNER_PROPERTY, text, '/** The subject of the caller who created the record. */', false)] : []),
  ];
}

/** <package>/modules/<domain>/<entity>/<Entity>.java */
export function entityFile(e: EntityModel, m: ProjectModel): string {
  const file = fileOf(e, m);
  const values = file.use(`${basePackage(m)}.platform.record.Values`);
  const properties = propertiesOf(e, m, file);
  const read = (p: Property) => (p.item ? `values.items(${str(p.name)}, ${p.item}.class)` : `values.get(${str(p.name)}, ${p.type}.class)`);
  const write = (p: Property) => `values.${p.item ? 'setItems' : 'set'}(${str(p.name)}, ${p.field});`;
  const block = (head: string, body: readonly string[]) => `    ${head} {\n${body.map(line => `        ${line}\n`).join('')}    }`;
  const members = [
    properties.map(p => `    private ${p.type} ${p.field};`).join('\n'),
    // Only the service makes records.
    `    private ${e.name}() {\n    }`,
    block(`static ${e.name} read(${values} values)`, [`${e.name} record = new ${e.name}();`, ...properties.map(p => `record.${p.field} = ${read(p)};`), 'return record;']),
    block(`void write(${values} values)`, properties.filter(p => p.writable).map(write)),
    ...properties.flatMap(p => [
      `    ${p.comment}\n${block(`public ${p.type} get${p.accessor}()`, [`return ${p.field};`])}`,
      ...(p.writable ? [block(`public void set${p.accessor}(${p.type} ${p.field})`, [`this.${p.field} = ${p.field};`])] : []),
    ]),
  ];
  return file.text(GENERATED_JAVA, `${doc(e.doc, `A record of ${e.name}, as your own rules see it.`)}\npublic final class ${e.name} {\n${members.join('\n\n')}\n}`);
}

/** <package>/modules/<domain>/<entity>/<Entity>Rules.java, yours. */
export function entityRules(e: EntityModel, m: ProjectModel): string {
  const file = fileOf(e, m);
  const rules = file.use(`${basePackage(m)}.platform.record.Rules`);
  const component = file.use('org.springframework.stereotype.Component');
  return file.text(SCAFFOLD_JAVA, `/**
 * Your own rules about ${e.name}. ${rules} says what each method may do, for example:
 *
 * <pre>
 * &#64;Override
 * public void beforeSave(Tx tx, ${e.name} before, ${e.name} after) {
 *     throw Problem.conflict("Not on a Sunday.");
 * }
 * </pre>
 */
@${component}
class ${entityClasses(e).rules} implements ${rules}<${e.name}> {
}`);
}

// The description -------------------------------------------------------------------------------------------------------

/** <package>/modules/<domain>/<entity>/<Entity>Description.java */
export function entityDescription(e: EntityModel, m: ProjectModel): string {
  const file = fileOf(e, m);
  const entity = file.use(`${basePackage(m)}.platform.record.Entity`);
  const steps = descriptionSteps(e, m, file);
  return file.text(GENERATED_JAVA, `/** Tells the service how ${e.name} is stored, checked, listed and protected. */
public final class ${entityClasses(e).description} {
    private ${entityClasses(e).description}() {
    }

    /** The description. */
    public static ${entity}<${e.name}> entity() {
        return new ${entity}<>(${e.name}.class, ${str(e.kebab)}, ${str(e.resource)}, ${str(pgName(e.table))})
${steps.map(step => indent(`.${step}`, 12)).join('\n')};
    }
}`);
}

function descriptionSteps(e: EntityModel, m: ProjectModel, file: JavaFile): string[] {
  const platform = (name: string) => file.use(`${basePackage(m)}.platform.${name}`);
  const list = (items: readonly string[]) => `${file.use('java.util.List')}.of(${strings(items)})`;
  const all = <T>(name: string, items: readonly T[], line: (item: T) => string): string[] => (items.length ? [call(name, items.map(line))] : []);
  const names = (name: string, items: readonly string[]): string[] => (items.length ? [`${name}(${strings(items)})`] : []);
  const when = (condition: boolean | undefined, step: string): string[] => (condition ? [step] : []);
  const tools = recordToolsOf(e, m);
  const f = e.features;
  return [
    `convert(${e.name}::read, ${e.name}::write)`,
    ...when(e.readOnly, 'readOnly()'),
    ...when(m.tenancy.mode !== 'single' && e.scope === 'global', 'global()'),
    ...when(m.tenancy.mode === 'shared' && f.federated, 'federated()'),
    ...all('fields', e.fields.flatMap(x => fieldsOf(x, m, platform)), x => x),
    ...all('files', e.files ?? [], x => `new ${platform('record.FileField')}(${strings([x.name, x.kebab, x.column])}, ${x.image}, ${x.maxBytes})`),
    ...all('references', e.relations.filter(ownerSingle), r => `new ${platform('record.Reference')}(${strings([r.name, r.dtoProperty!, r.joinColumn!, r.target])}, ${display(r)}, ${r.required})`),
    ...all('foreign', referencesOf(m, e), r => `new ${platform('record.ForeignReference')}(${strings([r.property, r.service, r.resource, r.rpc ? remotePath(r).slice(1) : ''])})`),
    ...all('links', e.relations.filter(ownerMany), r => `new ${platform('record.Links')}(${strings([r.name, r.dtoProperty!, pgName(r.joinTable!.name), r.joinTable!.ownerColumn, r.joinTable!.targetColumn, r.target])}, ${display(r)})`),
    ...when(e.versionField !== undefined, `version(${str(e.versionField ?? '')})`),
    ...when(f.audited, 'audited()'),
    ...when(f.softDelete, 'softDelete()'),
    ...when(f.draftable, 'draftable()'),
    ...when(e.policy.rows === 'owner', 'owned()'),
    ...when(f.activeStatus, 'activeStatus()'),
    ...(e.receiptTable ? [`receipts(${str(pgName(e.receiptTable))})`] : []),
    `list(${listSpec(e, m, platform, list)})`,
    ...names('includes', includableRelations(e, m).map(r => r.name)),
    ...names('search', m.search && f.searchable ? searchFields(e).map(x => x.name) : []),
    ...names('suggest', tools.suggest),
    ...when(isSynced(m, e), `offline(${str(recordShape(e))})`),
    ...names('unique', tools.unique),
    ...when(tools.clone || tools.mustChange.length > 0, `clones(${list(tools.clone ? tools.copied.map(([property]) => property) : [])}, ${list(tools.mustChange)})`),
    ...all('dependents', e.actions.includes('delete') ? tools.dependents : [], d => dependent(d, m, platform)),
    ...all('personal', tools.personal, p => `${platform('record.Personal')}.${p.rule === 'text' ? `replaced(${str(p.property)}, ${str(p.suffix ?? '')}, ${p.maxLength ?? 255})` : `cleared(${str(p.property)})`}`),
    ...when(tools.timeline, 'timeline()'),
    ...when(tools.dates.length > 0, 'trends()'),
    ...when(tools.groups.length > 0, 'pivot()'),
    ...all('states', tools.transitions, t => `${platform('record.State')}.of(${str(t.field)}, ${t.values.map(v => (typeof v === 'string' ? str(v) : String(v))).join(', ')})`),
  ];
}

const display = (r: RelationModel): string => (r.displayField && r.displayField !== 'id' ? str(r.displayField) : 'null');

export type Platform = (name: string) => string;

function fieldsOf(f: FieldModel, m: ProjectModel, platform: Platform): string[] {
  const kind = (name: string) => `${platform('record.FieldKind')}.${name}`;
  const field = (name: string, property: string, column: string) => `${platform('record.Field')}.of(${kind(name)}, ${strings([property, column])})`;
  const element = f.kind === 'list' ? (f.enumName ? 'ENUM' : { string: 'TEXT', boolean: 'BOOLEAN' }[f.tsType.replace(/\[\]$/, '')] ?? 'DOUBLE') : undefined;
  const limits = f.kind === 'integer' || f.kind === 'long' ? INTEGERS[f.kind] : undefined;
  const texts = f.kind === 'string' || f.kind === 'text' || element === 'TEXT';
  const [least, most] = [f.min ?? limits?.[0], f.max ?? limits?.[1]];
  const fallback = defaultValue(f);
  const main = [
    field(KINDS[f.kind], f.name, f.column),
    ...(f.required || f.version ? ['.required()'] : []),
    ...(fallback === undefined ? [] : [`.fallback(${fallback})`]),
    ...(texts ? [`.length(${f.minLength ?? 0}, ${f.maxLength ?? (f.kind === 'text' ? 1_000_000 : 255)})`] : []),
    ...(f.pattern === undefined ? [] : [`.pattern(${str(goPattern(f.pattern).pattern!)})`]),
    ...(least === undefined ? [] : [`.least(${str(least)})`]),
    ...(most === undefined ? [] : [`.most(${str(most)})`]),
    ...(isBinary(f) || f.kind === 'json' ? [`.bytes(${f.minBytes ?? 0}, ${f.maxBytes ?? (f.kind === 'json' ? DEFAULT_JSON_BYTES : DEFAULT_BLOB_BYTES)})`] : []),
    ...(f.enumName ? [`.choices(${strings(m.enums.find(x => x.name === f.enumName)!.values.map(v => v.name))})`] : []),
    ...(element ? [`.element(${kind(element)})`] : []),
    ...(f.kind === 'imageBlob' ? [`.contentType(${str(`${f.name}ContentType`)})`] : []),
  ].join('');
  if (f.kind !== 'imageBlob') return [main];
  return [main, `${field('ENUM', `${f.name}ContentType`, `${f.column}_content_type`)}.choices(${strings(IMAGE_TYPES)})`];
}

/** The default in the type of the stored value (see FieldKind). */
const defaultValue = (f: FieldModel): string | undefined => (f.version ? undefined : fallbackOf(f.kind, f.tsDefault));

export function fallbackOf(kind: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  switch (kind) {
    case 'integer': case 'long': return `${value}L`;
    case 'float': case 'double': return `${value}d`;
    case 'boolean': return value;
    default: return str(String(exampleValue(value)));
  }
}

function dependent(d: RecordToolsModel['dependents'][number], m: ProjectModel, platform: Platform): string {
  const target = m.entities.find(x => x.kebab === d.policyEntity)!.name;
  const start = `${strings([target, d.relation])}, ${platform('record.Effect')}.${d.effect.toUpperCase()}`;
  const type = platform('record.Dependent');
  if (d.join) return `${type}.through(${start}, ${strings([d.join.table, d.column, d.join.other])})`;
  return `${type}.${d.relation === 'drafts' && d.column === DRAFT_COLUMNS.draftOfId ? 'drafts' : 'by'}(${start}, ${str(d.column)})`;
}

/** The columns of the properties that the features add. */
const FEATURE_COLUMNS: Readonly<Record<string, string>> = { ...Object.fromEntries(AUDIT_COLUMNS.map(c => [c.property, c.column])), isDraft: DRAFT_COLUMNS.isDraft, draftOfId: DRAFT_COLUMNS.draftOfId };

function listSpec(e: EntityModel, m: ProjectModel, platform: Platform, list: (items: readonly string[]) => string): string {
  const entry = (name: string, column: string, kind: string, ops: readonly string[], values?: readonly string[]): string => {
    const operators = ops.map(op => `${platform('query.Op')}.${OPERATORS[op]!}`).join(', ');
    return values ? `.choice(${strings([name, column])}, ${list(values)}, ${operators})` : `.filter(${strings([name, column])}, ${platform('query.ValueKind')}.${kind.toUpperCase()}, ${operators})`;
  };
  const column = (property: string) => FEATURE_COLUMNS[property] ?? e.fields.find(f => f.name === property)?.column ?? property;
  return [
    `${platform('query.ListSpec')}.pages(${m.security.maxPageSize})`,
    ...[
      ...sortableOf(e).map(name => `.sortable(${strings([name, column(name)])})`),
      entry('id', 'id', 'uuid', ['equals', 'in']),
      ...e.fields.filter(f => f.filters.length).map(f => entry(f.name, f.column, filterKind(f), f.filters, f.enumName ? m.enums.find(x => x.name === f.enumName)!.values.map(v => v.name) : undefined)),
      ...e.relations.filter(ownerSingle).map(r => entry(r.dtoProperty!, r.joinColumn!, 'uuid', ['equals', 'in', 'specified'])),
      ...featureFilters(e).map(([name, ops, kind]) => entry(name, FEATURE_COLUMNS[name]!, kind, ops)),
    ].map(line => indent(line, 4)),
  ].join('\n');
}
