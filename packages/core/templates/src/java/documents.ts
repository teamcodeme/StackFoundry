/** Document entities of a Java service (ADR 0044, 0116): a description for each. */
import { type DocumentEntityModel, type DocumentFieldModel, type ProjectModel } from '../nest/model.js';
import { documentPatternProblemsOf } from '../go/documents.js';
import { goPattern } from '../go/pattern.js';
import { documentIncludes } from '../nest/documents/documents.js';
import { documentSearchFields } from '../nest/search/search.js';
import { GENERATED_JAVA, JavaFile, call, indent, str, strings } from './code.js';
import { INTEGERS, KINDS, OPERATORS, type Platform, fallbackOf } from './entity.js';
import { basePackage, packageName } from './names.js';

const documentsOf = (m: ProjectModel): readonly DocumentEntityModel[] => m.documents?.entities ?? [];

/** The package of a document entity. */
export const documentPackage = (d: DocumentEntityModel, m: ProjectModel): string => `${basePackage(m)}.modules.${packageName(m.domain, 'domain')}.documents.${packageName(d.kebab, 'entity')}`;

export const documentClass = (d: DocumentEntityModel): string => `${d.name}Description`;

/** What a pattern of the schema cannot say in RE2, at every depth. */
export const documentPatternProblems = (m: ProjectModel): string[] => documentPatternProblemsOf(m, 'a Java service');

/** <package>/modules/<domain>/documents/<entity>/<Entity>Description.java */
export function documentDescription(d: DocumentEntityModel, m: ProjectModel): string {
  const name = documentClass(d);
  const file = new JavaFile(documentPackage(d, m), [name]);
  const platform = (type: string) => file.use(`${basePackage(m)}.platform.${type}`);
  const entity = platform('document.DocumentEntity');
  return file.text(GENERATED_JAVA, `/** Tells the service how the documents of ${d.name} are stored, checked, listed and protected. */
public final class ${name} {
    private ${name}() {
    }

    /** The description. */
    public static ${entity} entity() {
        return new ${entity}(${strings([d.name, d.kebab, d.resource, d.collection])})
${steps(d, m, platform, file).map(step => indent(`.${step}`, 12)).join('\n')};
    }
}`);
}

function steps(d: DocumentEntityModel, m: ProjectModel, platform: Platform, file: JavaFile): string[] {
  const names = (name: string, items: readonly string[]): string[] => (items.length ? [`${name}(${strings(items)})`] : []);
  const when = (condition: boolean | undefined, step: string): string[] => (condition ? [step] : []);
  const references = d.fields.filter(f => f.reference);
  return [
    ...when(m.tenancy.mode !== 'single' && d.scope === 'global', 'global()'),
    ...when(!d.actions.includes('create'), 'readOnly()'),
    call('fields', d.fields.map(f => field(f, f.name, platform))),
    ...(references.length ? [call('references', references.map(f =>
      `new ${platform('document.DocumentReference')}(${strings([f.name.replace(/Id$/, ''), f.name, f.reference!.entity])}, ${f.reference!.document})`))] : []),
    ...(d.versionField ? [`version(${str(d.versionField)})`] : []),
    ...when(d.audited, 'audited()'),
    ...when(d.softDelete, 'softDelete()'),
    ...when(d.draftable, 'draftable()'),
    ...when(d.policy.rows === 'owner', 'owned()'),
    `list(${listSpec(d, m, platform, file)})`,
    ...names('includes', documentIncludes(d, m).map(i => i.name)),
    ...names('search', m.search && d.searchable ? documentSearchFields(d).map(f => f.name) : []),
  ];
}

/** A field, with those inside it. An item of a list has the name of the list, and is never required. */
function field(f: DocumentFieldModel, name: string, platform: Platform, isItem = false): string {
  const type = platform('document.DocumentField');
  const required = f.required && !isItem ? '.required()' : '';
  if (f.kind === 'list') return `${call(`${type}.list`, [str(name), field(f.element!, name, platform, true)])}${required}`;
  if (f.kind === 'object') return `${call(`${type}.object`, [str(name), ...f.fields!.map(x => field(x, x.name, platform))])}${required}`;
  const texts = f.kind === 'string' || f.kind === 'text';
  const limits = f.kind === 'integer' || f.kind === 'long' ? INTEGERS.long : undefined;
  const [least, most] = [f.min ?? limits?.[0], f.max ?? limits?.[1]];
  const fallback = isItem || f.version ? undefined : fallbackOf(f.kind, f.tsDefault);
  return `${type}.of(${[
    `${platform('record.Field')}.of(${platform('record.FieldKind')}.${KINDS[f.kind]}, ${str(name)})`,
    required,
    ...(fallback === undefined ? [] : [`.fallback(${fallback})`]),
    ...(texts ? [`.length(${f.minLength ?? 0}, ${f.maxLength ?? (f.kind === 'text' ? 65_535 : 255)})`] : []),
    ...(texts && f.pattern !== undefined ? [`.pattern(${str(goPattern(f.pattern).pattern!)})`] : []),
    ...(least === undefined ? [] : [`.least(${str(String(least))})`]),
    ...(most === undefined ? [] : [`.most(${str(String(most))})`]),
    ...(f.enumValues && f.kind === 'enum' ? [`.choices(${strings(f.enumValues)})`] : []),
  ].join('')})`;
}

function listSpec(d: DocumentEntityModel, m: ProjectModel, platform: Platform, file: JavaFile): string {
  const stored = (name: string) => (name === 'id' ? '_id' : name);
  const entry = (name: string, kind: string, ops: readonly string[], values?: readonly string[]): string => {
    const operators = ops.map(op => `${platform('query.Op')}.${OPERATORS[op]!}`).join(', ');
    return values ? `.choice(${strings([name, stored(name)])}, ${file.use('java.util.List')}.of(${strings(values)}), ${operators})`
      : `.filter(${strings([name, stored(name)])}, ${platform('query.ValueKind')}.${kind.toUpperCase()}, ${operators})`;
  };
  return [
    `${platform('query.ListSpec')}.pages(${m.security.maxPageSize})`,
    ...[
      ...d.sortable.map(name => `.sortable(${strings([name, stored(name)])})`),
      entry('id', 'uuid', ['equals', 'in']),
      ...d.filters.map(f => entry(f.name, f.kind, f.ops, f.kind === 'enum' ? f.enumValues : undefined)),
    ].map(line => indent(line, 4)),
  ].join('\n');
}

/** What the definition of the service says about its documents. */
export const documentDescriptions = (m: ProjectModel, file: JavaFile): string[] => documentsOf(m).map(d => `${file.use(`${documentPackage(d, m)}.${documentClass(d)}`)}.entity()`);
