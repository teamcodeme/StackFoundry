/**
 * Which record tools (ADR 0069) an entity has, and what they need to know about it. Everything follows from the model,
 * so the endpoints, the contract, the SDK and the tests cannot disagree.
 */
import { ACTIVE_FIELD, ARCHIVED_FIELD, AUDIT_COLUMNS, DELETED_COLUMN, DRAFT_COLUMNS, type EntityModel, type FieldModel, type ProjectModel, type RelationModel } from '../model.js';
import { pgName } from '../database/schema.js';
import { filterables } from '../entity/model-files.js';
import { isBinary, ownerMany, ownerSingle } from '../entity/types.js';

export type DependentEffect = 'blocks' | 'clears' | 'unlinks' | 'deletes' | 'keeps';

export interface ExportColumnModel {
  readonly name: string;
  readonly kind: 'text' | 'number' | 'boolean';
  readonly property: string;
  readonly key?: string | undefined;
}

export interface DependentModel {
  readonly resource: string;
  readonly relation: string;
  readonly effect: DependentEffect;
  readonly permission: string | null;
  readonly policyEntity: string;
  readonly table: string;
  readonly column: string;
  readonly join?: { readonly table: string; readonly other: string } | undefined;
  readonly visible: readonly string[];
  readonly owned: boolean;
  readonly elsewhere: boolean;
}

export interface PersonalFieldModel {
  readonly property: string;
  readonly rule: 'empty' | 'text' | 'file';
  readonly suffix?: string | undefined;
  readonly maxLength?: number | undefined;
}

export interface RecordToolsModel {
  readonly columns: readonly ExportColumnModel[];
  readonly clone: boolean;
  /** Properties a clone copies from the response, as [create property, expression over `source`]. */
  readonly copied: readonly (readonly [string, string])[];
  readonly mustChange: readonly string[];
  readonly unique: readonly string[];
  readonly suggest: readonly string[];
  readonly impact: boolean;
  readonly dependents: readonly DependentModel[];
  readonly timeline: boolean;
  readonly personal: readonly PersonalFieldModel[];
  /** Reports (ADR 0070): fields a trend runs along, fields a pivot groups by and fields that can be measured. */
  readonly dates: readonly string[];
  readonly groups: readonly string[];
  readonly measures: readonly string[];
  /** Bulk changes (ADR 0070). */
  readonly changeMany: boolean;
  readonly replaceMany: boolean;
  readonly transitions: readonly TransitionModel[];
}

/** A field that says which state a record is in: an enum, or the flags of @Archivable and @ActiveStatus. */
export interface TransitionModel {
  readonly field: string;
  readonly values: readonly (string | boolean)[];
  readonly enumName?: string | undefined;
  readonly enumKebab?: string | undefined;
}

const columnKind = (f: FieldModel): ExportColumnModel['kind'] =>
  (f.version || ['integer', 'long', 'float', 'double'].includes(f.kind) ? 'number' : f.kind === 'boolean' ? 'boolean' : 'text');

export function recordToolsOf(e: EntityModel, m: ProjectModel): RecordToolsModel {
  const singles = e.relations.filter(ownerSingle);
  const manys = e.relations.filter(ownerMany);
  const create = e.actions.includes('create');
  const uniqueFields = create ? e.fields.filter(f => f.unique && !f.version) : [];
  const uniqueRefs = create ? singles.filter(r => r.side === 'one-to-one-owner') : [];
  const set = new Set<string>([ARCHIVED_FIELD, ACTIVE_FIELD]);
  const update = e.actions.includes('update');
  const ofKind = (...kinds: string[]) => filterables(e).filter(f => kinds.includes(f.kind)).map(f => f.name);
  return {
    columns: exportColumns(e, singles, manys),
    clone: create,
    copied: [
      ...e.fields.filter(f => !f.version && !f.unique && !set.has(f.name)).flatMap(f => [[f.name, `source.${f.name}`], ...(f.kind === 'imageBlob' ? [[`${f.name}ContentType`, `source.${f.name}ContentType`]] : [])] as [string, string][]),
      ...singles.filter(r => r.side !== 'one-to-one-owner').map((r): [string, string] => [r.dtoProperty!, `source.${r.name}?.id`]),
      ...manys.map((r): [string, string] => [r.dtoProperty!, `source.${r.name}.map(ref => ref.id)`]),
    ],
    mustChange: [...uniqueFields.filter(f => f.required && f.tsDefault === undefined).map(f => f.name), ...uniqueRefs.filter(r => r.required).map(r => r.dtoProperty!)],
    unique: [...uniqueFields.filter(f => f.filters.includes('equals')).map(f => f.name), ...uniqueRefs.map(r => r.dtoProperty!)],
    suggest: e.fields.filter(f => f.kind === 'string' && f.filters.includes('contains') && f.filters.includes('specified')).map(f => f.name),
    impact: e.actions.includes('delete'),
    dependents: dependentsOf(e, m),
    timeline: m.security.auditLog && (e.features.audited || e.features.trackViews),
    personal: e.actions.includes('delete') ? personalOf(e) : [],
    dates: ofKind('date', 'instant'),
    groups: ofKind('string', 'integer', 'boolean', 'date', 'uuid', 'enum').filter(name => name !== 'id'),
    measures: ofKind('integer', 'number', 'decimal'),
    changeMany: update,
    replaceMany: create && update,
    transitions: update ? e.fields.flatMap((f): TransitionModel[] => {
      const states = f.enumName ? m.enums.find(x => x.name === f.enumName) : undefined;
      if (states) return [{ field: f.name, values: states.values.map(v => v.value), enumName: states.name, enumKebab: states.kebab }];
      return f.kind === 'boolean' && set.has(f.name) ? [{ field: f.name, values: [true, false] }] : [];
    }) : [],
  };
}

function exportColumns(e: EntityModel, singles: readonly RelationModel[], manys: readonly RelationModel[]): ExportColumnModel[] {
  const shown = (r: RelationModel) => (r.displayField && r.displayField !== 'id' ? r.displayField : undefined);
  return [
    { name: 'id', kind: 'text', property: 'id' },
    // Bytes do not belong in a table: blobs and stored files have their own endpoints.
    ...e.fields.filter(f => !isBinary(f)).map(f => ({ name: f.name, kind: columnKind(f), property: f.name })),
    ...singles.flatMap(r => [{ name: r.dtoProperty!, kind: 'text' as const, property: r.name, key: 'id' }, ...(shown(r) ? [{ name: `${r.name}.${shown(r)!}`, kind: 'text' as const, property: r.name, key: shown(r)! }] : [])]),
    ...manys.map(r => ({ name: r.dtoProperty!, kind: 'text' as const, property: r.name, key: 'id' })),
    ...(e.features.audited ? AUDIT_COLUMNS.map(c => ({ name: c.property, kind: 'text' as const, property: c.property })) : []),
    ...(e.features.draftable ? [{ name: 'isDraft', kind: 'boolean' as const, property: 'isDraft' }, { name: 'draftOfId', kind: 'text' as const, property: 'draftOfId' }] : []),
  ];
}

/** The records that point at an entity, with the effect of the foreign keys in database/schema.ts. */
function dependentsOf(e: EntityModel, m: ProjectModel): DependentModel[] {
  const out: DependentModel[] = [];
  const row = (x: EntityModel, relation: string, effect: DependentEffect, column: string, extra: Partial<DependentModel> = {}): DependentModel => ({
    resource: x.resource, relation, effect: e.features.softDelete ? 'keeps' : effect,
    permission: x.publicActions.includes('read') ? null : `${x.kebab}:read`, policyEntity: x.kebab, table: pgName(x.table), column,
    visible: [...(x.features.softDelete ? [`t."${DELETED_COLUMN}" IS NULL`] : []), ...(x.features.draftable ? [`t."${DRAFT_COLUMNS.isDraft}" = false`] : [])],
    owned: x.policy.rows === 'owner',
    elsewhere: m.tenancy.mode !== 'single' && e.scope === 'global' && x.scope === 'tenant',
    ...extra,
  });
  for (const x of m.entities) for (const r of x.relations) {
    const target = m.entities.find(t => t.name === r.target);
    if (r.joinTable && x.name === e.name && target) out.push(row(target, r.name, 'unlinks', r.joinTable.ownerColumn, { join: { table: pgName(r.joinTable.name), other: r.joinTable.targetColumn } }));
    if (r.target !== e.name) continue;
    if (r.joinColumn) out.push(row(x, r.name, r.required ? 'blocks' : 'clears', r.joinColumn));
    if (r.joinTable) out.push(row(x, r.name, 'unlinks', r.joinTable.targetColumn, { join: { table: pgName(r.joinTable.name), other: r.joinTable.ownerColumn } }));
  }
  if (e.features.draftable) out.push(row(e, 'drafts', 'deletes', DRAFT_COLUMNS.draftOfId, { visible: e.features.softDelete ? [`t."${DELETED_COLUMN}" IS NULL`] : [] }));
  return out;
}

function personalOf(e: EntityModel): PersonalFieldModel[] {
  return [
    ...e.fields.filter(f => f.personal).flatMap((f): PersonalFieldModel[] => [
      f.required ? { property: f.name, rule: 'text', suffix: f.personal!.suffix, maxLength: f.maxLength } : { property: f.name, rule: 'empty' },
      ...(f.kind === 'imageBlob' ? [{ property: `${f.name}ContentType`, rule: 'empty' as const }] : []),
    ]),
    ...(e.files ?? []).filter(f => f.personal).map((f): PersonalFieldModel => ({ property: f.name, rule: 'file' })),
  ];
}
