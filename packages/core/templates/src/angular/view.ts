/**
 * Helpers that turn the shared view model into Angular names, paths and labels. Every name in the model is already
 * a safe identifier; labels are derived from names only (never from free-text docs), so nothing user-written is
 * printed into Angular templates, where `{{` would be evaluated.
 */
import type { EntityModel, FieldModel, ProjectModel, RelationModel } from '../nest/model.js';

/** src/app/features/<domain>/entities/<entity>/ (planEntityLayout, Angular). */
export const featureDir = (m: ProjectModel, e: EntityModel) => `apps/web/src/app/features/${m.domain}/entities/${e.kebab}/`;
export const featureRoutesImport = (m: ProjectModel, e: EntityModel) => `./features/${m.domain}/entities/${e.kebab}/routing/${e.kebab}.routes.generated`;
/** From a file in an entity sub-folder (models/, components/x/y/ is deeper: use APP_FROM_COMPONENT) to src/app/. */
export const APP_FROM_SUB = '../../../../../';
export const APP_FROM_COMPONENT = '../../../../../../../';
/** From an entity sub-folder to a sibling entity's folder. */
export const SIBLING_FROM_SUB = '../../';
export const SIBLING_FROM_COMPONENT = '../../../../';

/** 'releasedOn' -> 'Released on', 'product-orders' -> 'Product orders', 'SKU' stays readable. */
export function humanize(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').trim().split(/\s+/);
  return words.map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : /^[A-Z0-9]+$/.test(w) ? w : w.toLowerCase())).join(' ');
}

export const entityLabel = (e: EntityModel) => humanize(e.name);
export const pluralLabel = (e: EntityModel) => humanize(e.resource);
export const contractsModule = (m: ProjectModel) => `@${m.name}/contracts`;

/** How a field is edited in the generated form. */
export type Control =
  | 'text' | 'textarea' | 'number' | 'integer' | 'decimal' | 'checkbox' | 'date' | 'time' | 'datetime'
  | 'enum' | 'enum-list' | 'list' | 'json' | 'file' | 'image';

export function controlOf(f: FieldModel): Control {
  switch (f.kind) {
    case 'text': return 'textarea';
    case 'integer': case 'long': return 'integer';
    case 'float': case 'double': return 'number';
    case 'decimal': return 'decimal';
    case 'boolean': return 'checkbox';
    case 'date': return 'date';
    case 'time': return 'time';
    case 'instant': case 'zonedDateTime': return 'datetime';
    case 'enum': return 'enum';
    case 'list': return f.enumName ? 'enum-list' : 'list';
    case 'json': return 'json';
    case 'blob': return 'file';
    case 'imageBlob': return 'image';
    default: return 'text';
  }
}

/** Fields the form edits: everything except the optimistic-lock version. */
export const editable = (e: EntityModel) => e.fields.filter(f => !f.version);
/** Fields shown as list columns: short, comparable values first, at most five. */
export function listFields(e: EntityModel): FieldModel[] {
  const short = e.fields.filter(f => !f.version && !['text', 'json', 'blob', 'imageBlob', 'list'].includes(f.kind));
  return short.slice(0, 5);
}
/** The field that names a row in cards, selects and titles. */
export function titleField(e: EntityModel): FieldModel | undefined {
  return e.fields.find(f => f.kind === 'string' && f.required) ?? e.fields.find(f => f.kind === 'string') ?? listFields(e)[0];
}
/** Relations the form edits (owner sides). */
export const references = (e: EntityModel): RelationModel[] => e.relations.filter(r => r.writable && r.dtoProperty !== undefined);
export const isMany = (r: RelationModel) => r.side === 'many-to-many-owner';
/** Filters shown in the filter bar: text search and exact matches on enums and booleans, at most four. */
export function filterFields(e: EntityModel): { field: FieldModel; op: 'contains' | 'equals' }[] {
  const out: { field: FieldModel; op: 'contains' | 'equals' }[] = [];
  for (const f of e.fields) {
    if (out.length >= 4) break;
    if ((f.kind === 'string' || f.kind === 'text') && f.filters.includes('contains')) out.push({ field: f, op: 'contains' });
    else if ((f.kind === 'enum' || f.kind === 'boolean') && f.filters.includes('equals')) out.push({ field: f, op: 'equals' });
  }
  return out;
}

/** TypeScript literal -> JSON value (examples are TS literals that are also valid JSON, or numbers/strings). */
export function exampleValue(literal: string | undefined): unknown {
  if (literal === undefined) return undefined;
  try { return JSON.parse(literal.replace(/^'(.*)'$/s, (_m, s: string) => JSON.stringify(s.replace(/\\'/g, "'")))); } catch { return undefined; }
}

/** Single-quoted TypeScript string literal (same rules as the NestJS templates). */
export { q } from '../nest/shared/code.js';
