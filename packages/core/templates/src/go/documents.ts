/** Document entities of a Go service (ADR 0044, 0096): a description for each, and the contract of their collections. */
import { type DocumentEntityModel, type DocumentFieldModel, type ProjectModel } from '../nest/model.js';
import { documentBackfill, documentIncludes, documentIndexes, documentValidator, tenantScoped } from '../nest/documents/documents.js';
import { documentSearchFields } from '../nest/search/search.js';
import { exampleValue } from '../nest/shared/code.js';
import { goPackage } from '../nest/shared/stack.js';
import { GENERATED_GO, block, imports, pairs, prose, str, strings, when, whenAny } from './code.js';
import { FILTER_KINDS, INTEGERS, KINDS, OPERATORS, inline, number, text } from './entity.js';
import { goPattern } from './pattern.js';
import { modulePath } from './project.js';

const documentsOf = (m: ProjectModel): readonly DocumentEntityModel[] => m.documents?.entities ?? [];

/** The folder of one document entity, below the project. */
export const documentFolder = (d: DocumentEntityModel, m: ProjectModel): string => `apps/api/internal/modules/${m.domain}/documents/${goPackage(d.kebab)}/`;

/** internal/modules/<domain>/documents/<entity>/<entity>.generated.go */
export function documentFile(d: DocumentEntityModel, m: ProjectModel): string {
  const own = modulePath(m);
  const name = goPackage(d.kebab);
  return `${GENERATED_GO}

// Package ${name} describes the documents of ${d.name}${d.doc ? `: ${prose(d.doc)}` : '.'}
package ${name}

${imports(own, ['document', 'query', 'record'].map(x => `${own}/internal/platform/${x}`))}

// Descriptor tells the service how ${d.name} is stored, checked, listed and protected.
func Descriptor() *document.Entity {
	return ${descriptor(d, m).split('\n').join('\n\t')}
}
`;
}

/** What a Go pattern cannot say, at every depth. */
export const documentPatternProblems = (m: ProjectModel): string[] => documentPatternProblemsOf(m, 'Go');

/** The patterns that RE2, the library of `where`, cannot work with. */
export const documentPatternProblemsOf = (m: ProjectModel, where: string): string[] => {
  const problems = (path: string, f: DocumentFieldModel): string[] => {
    const converted = f.pattern === undefined ? undefined : goPattern(f.pattern);
    return [
      ...(converted?.error ? [`${path}: the pattern ${f.pattern!} does not work in ${where}: ${converted.error}`] : []),
      ...(f.fields ?? []).flatMap(x => problems(`${path}.${x.name}`, x)), ...(f.element?.fields ?? []).flatMap(x => problems(`${path}.${x.name}`, x)),
    ];
  };
  return documentsOf(m).flatMap(d => d.fields.flatMap(f => problems(`${d.name}.${f.name}`, f)));
};

/** internal/contract/documents.generated.json: the collections with their validators and indexes, the same in every language. */
export const documentsDocument = (m: ProjectModel): string => `${JSON.stringify({
  collections: documentsOf(m).map(d => ({ name: d.collection, tenant: tenantScoped(m, d), validator: documentValidator(d, m), indexes: documentIndexes(d, m), backfill: documentBackfill(d) })),
}, null, 2)}\n`;

export function documentsContractFile(): string {
  return `${GENERATED_GO}

package contract

import _ "embed" // for the directive below

// Documents describes the collections in MongoDB, as Extended JSON.
//
//go:embed documents.generated.json
var Documents []byte
`;
}

function descriptor(d: DocumentEntityModel, m: ProjectModel): string {
  const includes = documentIncludes(d, m);
  const references = d.fields.filter(f => f.reference);
  return block('&document.Entity{', pairs([
    ['Name', str(d.name)],
    ['Key', str(d.kebab)],
    ['Resource', str(d.resource)],
    ['Collection', str(d.collection)],
    ['Global', when(m.tenancy.mode !== 'single' && d.scope === 'global')],
    ['ReadOnly', when(!d.actions.includes('create'))],
    ['Fields', fieldList(d.fields)],
    ['References', whenAny(references, all => block('[]document.Reference{', all.map(f =>
      `${inline([['Name', str(f.name.replace(/Id$/, ''))], ['Property', str(f.name)], ['Target', str(f.reference!.entity)], ['Document', when(f.reference!.document)]])},`)))],
    ['Version', text(d.versionField)],
    ['Audited', when(d.audited)],
    ['SoftDelete', when(d.softDelete)],
    ['Draftable', when(d.draftable)],
    ['Owned', when(d.policy.rows === 'owner')],
    ['List', listSpec(d, m)],
    ['Includes', whenAny(includes.map(i => i.name), strings)],
    ['Search', m.search && d.searchable ? whenAny(documentSearchFields(d).map(f => f.name), strings) : undefined],
  ]));
}

const fieldList = (fields: readonly DocumentFieldModel[]): string => block('[]document.Field{', fields.map(f => `${field(f)},`));

/** A field, with those inside it. An item of a list has no name. */
function field(f: DocumentFieldModel, name: string | undefined = f.name): string {
  const inside = f.kind === 'object' ? fieldList(f.fields!) : undefined;
  const item = f.kind === 'list' ? `&document.Field${field(f.element!, '')}` : undefined;
  const checks = `record.Field${recordField(f, name)}`;
  return inside || item ? block('{', pairs([['Field', checks], ['Of', item], ['Fields', inside]])) : inline([['Field', checks]]);
}

function recordField(f: DocumentFieldModel, name: string): string {
  const texts = f.kind === 'string' || f.kind === 'text';
  const limits = f.kind === 'integer' || f.kind === 'long' ? INTEGERS.long : undefined;
  return inline([
    ['Name', text(name)],
    ['Kind', f.kind === 'object' ? 'document.Object' : `record.${KINDS[f.kind]}`],
    ['Required', when(name !== '' && f.required)],
    ['Default', f.version ? undefined : defaultValue(f)],
    ['MinLength', texts ? number(f.minLength) : undefined],
    ['MaxLength', texts ? String(f.maxLength ?? (f.kind === 'text' ? 65_535 : 255)) : undefined],
    ['Pattern', texts && f.pattern !== undefined ? str(goPattern(f.pattern).pattern!) : undefined],
    ['Min', f.min !== undefined ? str(String(f.min)) : text(limits?.[0])],
    ['Max', f.max !== undefined ? str(String(f.max)) : text(limits?.[1])],
    ['Values', f.enumValues && f.kind === 'enum' ? strings(f.enumValues) : undefined],
  ]);
}

/** The default as the field is stored. */
function defaultValue(f: DocumentFieldModel): string | undefined {
  if (f.tsDefault === undefined) return undefined;
  switch (f.kind) {
    case 'integer': case 'long': return `int64(${f.tsDefault})`;
    case 'float': case 'double': return `float64(${f.tsDefault})`;
    case 'boolean': return f.tsDefault;
    default: return str(String(exampleValue(f.tsDefault)));
  }
}

function listSpec(d: DocumentEntityModel, m: ProjectModel): string {
  const entry = (name: string, kind: string, ops: readonly string[], values?: readonly string[]): string =>
    `${inline([['Name', str(name)], ['Column', str(name === 'id' ? '_id' : name)], ['Kind', `query.${FILTER_KINDS[kind]!}`], ['Ops', `[]query.Op{${ops.map(op => `query.${OPERATORS[op]!}`).join(', ')}}`], ['Values', values && strings(values)]])},`;
  return block('query.Spec{', pairs([
    ['Fields', block('[]query.Field{', [entry('id', 'uuid', ['equals', 'in']), ...d.filters.map(f => entry(f.name, f.kind, f.ops, f.kind === 'enum' ? f.enumValues : undefined))])],
    ['Sortable', block('map[string]string{', pairs(d.sortable.map(name => [str(name), str(name === 'id' ? '_id' : name)])))],
    ['MaxPageSize', String(m.security.maxPageSize)],
  ]));
}
