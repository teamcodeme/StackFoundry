/**
 * Contract compatibility between two generations: what an API client built against the previous version would
 * notice. Breaking changes are listed in the plan and need an explicit approval before they are applied.
 */

export interface ContractField {
  readonly type: string;
  readonly required: boolean;
}

export interface ContractResource {
  /** URL path of the collection, e.g. /api/products. */
  readonly path: string;
  /** Operations offered, e.g. list, get, create, update, delete. */
  readonly operations: readonly string[];
  readonly request: Readonly<Record<string, ContractField>>;
  readonly response: Readonly<Record<string, ContractField>>;
  /** Accepted list filters, `field.op`. */
  readonly filters: readonly string[];
}

/** Stack-neutral API surface of a generation (.stackfoundry/snapshots/contract.json). */
export interface ContractSurface {
  readonly contractVersion: 1;
  readonly resources: Readonly<Record<string, ContractResource>>;
  readonly enums: Readonly<Record<string, readonly string[]>>;
}

export interface ContractChange {
  /** Stable id, used to approve a breaking change: `breaking-api:<resource>.<what>`. */
  readonly id: string;
  readonly breaking: boolean;
  readonly message: string;
}

/** Renames declared for this plan (`Old=New`, `Entity.old=new`): a renamed resource or field is compared with its old self. */
export interface Renames {
  readonly entities: Readonly<Record<string, string>>;
  readonly fields: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export const NO_RENAMES: Renames = { entities: {}, fields: {} };

export function diffContract(before: ContractSurface | undefined, after: ContractSurface, renames: Renames = NO_RENAMES): ContractChange[] {
  if (!before) return [];
  const out: ContractChange[] = [];
  const add = (breaking: boolean, id: string, message: string) => out.push({ id: `${breaking ? 'breaking-api' : 'api'}:${id}`, breaking, message });
  const renamedTo = (name: string) => renames.entities[name] ?? name;
  const seen = new Set<string>();
  for (const [oldName, was] of Object.entries(before.resources)) {
    const name = renamedTo(oldName);
    const now = after.resources[name];
    if (!now) { add(true, `${oldName}.removed`, `resource ${oldName} (${was.path}) is removed`); continue; }
    seen.add(name);
    if (now.path !== was.path) add(true, `${name}.path`, `${name} moves from ${was.path} to ${now.path}`);
    for (const op of was.operations) if (!now.operations.includes(op)) add(true, `${name}.${op}`, `${name}: operation ${op} is removed`);
    for (const op of now.operations) if (!was.operations.includes(op)) add(false, `${name}.${op}`, `${name}: operation ${op} is added`);
    const fieldRenames = renames.fields[name] ?? renames.fields[oldName] ?? {};
    const fieldTo = (f: string) => fieldRenames[f] ?? f;
    // Fields: one change per field, naming the sides (request, response) it affects.
    const fields = new Set([...Object.keys(was.request), ...Object.keys(was.response)]);
    const matched = new Set<string>();
    for (const oldField of [...fields].sort()) {
      const field = fieldTo(oldField);
      const sides = (['request', 'response'] as const).filter(side => was[side][oldField]);
      const gone = sides.filter(side => !now[side][field]);
      if (gone.length) { add(true, `${name}.${oldField}.removed`, `${name}: field ${oldField} is removed (${gone.join(' and ')})`); }
      const kept = sides.filter(side => now[side][field]);
      if (!kept.length) continue;
      matched.add(field);
      if (field !== oldField) add(true, `${name}.${oldField}.renamed`, `${name}: field ${oldField} is renamed to ${field}`);
      const typeChanged = kept.filter(side => was[side][oldField]!.type !== now[side][field]!.type);
      if (typeChanged.length) add(true, `${name}.${field}.type`, `${name}: field ${field} changes type ${was[typeChanged[0]!][oldField]!.type} -> ${now[typeChanged[0]!][field]!.type}`);
      if (kept.includes('request') && !was.request[oldField]!.required && now.request[field]!.required) add(true, `${name}.${field}.required`, `${name}: request field ${field} becomes required`);
      if (kept.includes('response') && was.response[oldField]!.required && !now.response[field]!.required) add(true, `${name}.${field}.optional`, `${name}: response field ${field} may now be missing`);
    }
    for (const field of [...new Set([...Object.keys(now.request), ...Object.keys(now.response)])].sort()) {
      if (matched.has(field) || fields.has(field)) continue;
      if (now.request[field]?.required) add(true, `${name}.${field}.added`, `${name}: new required request field ${field}`);
      else add(false, `${name}.${field}.added`, `${name}: new field ${field}`);
    }
    const lostFilters = new Map<string, string[]>();
    for (const f of was.filters) {
      const [field, op] = f.split('.');
      if (!now.filters.includes(`${fieldTo(field!)}.${op}`)) lostFilters.set(field!, [...(lostFilters.get(field!) ?? []), op!]);
    }
    for (const [field, ops] of lostFilters) add(true, `${name}.${field}.filters`, `${name}: filter(s) on ${field} removed (${ops.join(', ')})`);
  }
  for (const name of Object.keys(after.resources)) if (!seen.has(name)) add(false, `${name}.added`, `resource ${name} (${after.resources[name]!.path}) is added`);
  for (const [en, values] of Object.entries(before.enums)) {
    const now = after.enums[en];
    if (!now) { add(true, `enum.${en}.removed`, `enum ${en} is removed`); continue; }
    for (const v of values) if (!now.includes(v)) add(true, `enum.${en}.${v}`, `enum ${en}: value ${v} is removed`);
    for (const v of now) if (!values.includes(v)) add(false, `enum.${en}.${v}`, `enum ${en}: value ${v} is added`);
  }
  for (const en of Object.keys(after.enums)) if (!before.enums[en]) add(false, `enum.${en}.added`, `enum ${en} is added`);
  return out;
}

export function isContractSurface(v: unknown): v is ContractSurface {
  return typeof v === 'object' && v !== null && (v as { contractVersion?: unknown }).contractVersion === 1;
}
