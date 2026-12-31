/**
 * Access policies (ADR 0021): turns `security.policies` from the project config into the RBAC roles, row policy and
 * field policies of each entity, and refuses combinations that would be unsafe or could never work.
 */
import type { ProjectConfig } from '@teamcodeme/stackfoundry-compiler';
import type { nest } from '@teamcodeme/stackfoundry-templates';

type CrudAction = nest.CrudAction;
type FieldModel = nest.FieldModel;
type RelationModel = nest.RelationModel;

export const ADMIN_ROLE = 'ROLE_ADMIN';
export const USER_ROLE = 'ROLE_USER';
const ACTIONS: readonly CrudAction[] = ['read', 'create', 'update', 'delete'];

type PolicyConfig = NonNullable<ProjectConfig['security']['policies']>[string];

export interface EntityPolicyInput {
  readonly name: string;
  readonly scope: 'tenant' | 'global';
  readonly actions: readonly CrudAction[];
  readonly publicActions: readonly CrudAction[];
  readonly fields: readonly FieldModel[];
  readonly relations: readonly RelationModel[];
}

export interface EntityPolicyResult {
  readonly policy: nest.EntityPolicyModel;
  readonly fields: readonly FieldModel[];
}

/** Default roles per action: authenticated users read, administrators write; global data is written by the platform. */
export function defaultRoles(action: CrudAction, scope: 'tenant' | 'global', shared: boolean, platformRole: string): string[] {
  if (shared && scope === 'global') return action === 'read' ? [USER_ROLE, ADMIN_ROLE, platformRole] : [platformRole];
  return action === 'read' ? [USER_ROLE, ADMIN_ROLE] : [ADMIN_ROLE];
}

const sorted = (roles: readonly string[]) => [...new Set(roles)].sort();

export function entityPolicy(
  e: EntityPolicyInput,
  config: PolicyConfig | undefined,
  opts: { readonly shared: boolean; readonly platformRole: string },
  errors: string[],
): EntityPolicyResult {
  const where = `security.policies.${e.name}`;
  const roles: Partial<Record<CrudAction, readonly string[]>> = {};
  for (const action of e.actions) {
    if (e.publicActions.includes(action)) {
      if (config?.[action]) errors.push(`${where}.${action}: ${e.name} ${action} is public by schema (GDL open), so it takes no roles`);
      // Public by schema: no role is needed; the default roles are listed so signed-in callers see the permission.
      roles[action] = sorted(defaultRoles(action, e.scope, opts.shared, opts.platformRole));
      continue;
    }
    const configured = config?.[action];
    // Admin boundary: shared reference data is changed only with the platform role from the token, never by a
    // tenant role (that would let one tenant change what every tenant sees).
    if (configured && opts.shared && e.scope === 'global' && action !== 'read' && configured.some(r => r !== opts.platformRole)) {
      errors.push(`${where}.${action}: ${e.name} is global (shared reference data); only ${opts.platformRole} may change it`);
    }
    roles[action] = sorted(configured ?? defaultRoles(action, e.scope, opts.shared, opts.platformRole));
  }
  for (const action of ACTIONS) {
    if (config?.[action] && !e.actions.includes(action)) errors.push(`${where}.${action}: ${e.name} does not expose ${action} (it is read-only)`);
  }

  const rows = config?.rows ?? 'all';
  const rowsBypass = sorted(config?.rowsBypass ?? [ADMIN_ROLE]);
  if (config?.rowsBypass && rows !== 'owner') errors.push(`${where}.rowsBypass: only used with rows: owner`);
  if (rows === 'owner') {
    if (e.publicActions.length) errors.push(`${where}.rows: owner rows need a signed-in caller, but ${e.name} has public actions (${e.publicActions.join(', ')})`);
    if (opts.shared && e.scope === 'global') errors.push(`${where}.rows: owner rows are not available for global (shared reference) entities`);
    if (!e.actions.includes('create')) errors.push(`${where}.rows: owner rows need records created through the API, but ${e.name} is read-only`);
  }

  const fields = e.fields.map(f => {
    const fc = config?.fields?.[f.name];
    if (!fc) return f;
    if (f.version) { errors.push(`${where}.fields.${f.name}: the version field is needed for optimistic locking and cannot have a policy`); return f; }
    if (!fc.read && !fc.write && !fc.personal) { errors.push(`${where}.fields.${f.name}: give read and/or write roles, or personal: true`); return f; }
    const personal = fc.personal ? personalField(f, `${where}.fields.${f.name}`, e.actions.includes('delete'), errors) : undefined;
    if (!fc.read && !fc.write) return personal ? { ...f, personal } : f;
    const read = fc.read ? sorted(fc.read) : undefined;
    // A role that may set a field must be able to see it; without explicit write roles the read roles write it.
    const write = fc.write ? sorted(fc.write) : read;
    if (read && write) {
      const blind = write.filter(r => !read.includes(r));
      if (blind.length) errors.push(`${where}.fields.${f.name}: ${blind.join(', ')} may write but not read the field; add them to read`);
    }
    if (read && e.publicActions.includes('read')) errors.push(`${where}.fields.${f.name}: ${e.name} read is public, so a field policy could not hide ${f.name}; remove open read or the policy`);
    if (write && f.required && f.tsDefault === undefined && e.actions.includes('create')) {
      const creators = roles.create ?? [];
      const missing = creators.filter(r => !write.includes(r));
      if (missing.length || e.publicActions.includes('create')) {
        errors.push(`${where}.fields.${f.name}: ${f.name} is required without a default, so everyone who may create ${e.name} must be able to write it (missing: ${e.publicActions.includes('create') ? 'public callers' : missing.join(', ')})`);
      }
    }
    if (f.unique && read) errors.push(`${where}.fields.${f.name}: a unique field cannot be hidden (duplicate errors would reveal it)`);
    return { ...f, access: { ...(read ? { read } : {}), ...(write ? { write } : {}) }, ...(personal ? { personal } : {}) };
  });
  for (const name of Object.keys(config?.fields ?? {})) {
    if (!e.fields.some(f => f.name === name)) {
      const rel = e.relations.some(r => r.name === name || r.dtoProperty === name);
      errors.push(`${where}.fields.${name}: ${rel ? 'relationship policies are not supported yet; use a field' : `${e.name} has no field ${name}`}`);
    }
  }
  return { policy: { roles, rows, rowsBypass }, fields };
}

/** What replaces a required personal text (as in the generated RecordTools): a random part, then a suffix that keeps the form valid. */
const PERSONAL_SUFFIXES = ['', '@example.invalid'];
const RANDOM_HEX = ['0123456789abcdef'.repeat(2), 'fedcba9876543210'.repeat(2), '7'.repeat(32), 'c'.repeat(32)];
/** Shortest replacement of a unique field: 'anonymized-' and 12 random characters. */
const UNIQUE_LENGTH = 23;

/** How anonymizing treats a field marked `personal`, or an error when no value could take its place. */
function personalField(f: FieldModel, where: string, deletable: boolean, errors: string[]): FieldModel['personal'] {
  if (!deletable) { errors.push(`${where}.personal: only records that can be deleted can be anonymized`); return undefined; }
  if (!f.required) return {};
  if (f.kind !== 'string' && f.kind !== 'text') {
    errors.push(`${where}.personal: ${f.name} is required, so it cannot be emptied, and only a text can be replaced; make it optional`);
    return undefined;
  }
  const room = f.maxLength ?? 255;
  const pattern = f.pattern === undefined ? undefined : new RegExp(f.pattern);
  const suffix = PERSONAL_SUFFIXES.find(s => {
    if (room - s.length < (f.unique ? UNIQUE_LENGTH : 1)) return false;
    return RANDOM_HEX.every(hex => {
      const value = `anonymized-${hex}`.slice(0, room - s.length) + s;
      return value.length >= (f.minLength ?? 0) && (pattern?.test(value) ?? true);
    });
  });
  if (suffix === undefined) errors.push(`${where}.personal: ${f.name} is required, and no replacement text fits its length and pattern; make it optional`);
  return suffix === undefined ? undefined : { suffix };
}

/** Checks that need every entity: policies for unknown entities and hidden fields used as display fields elsewhere. */
export function checkPolicyReferences(entities: readonly nest.EntityModel[], config: ProjectConfig['security']['policies'], errors: string[], documents: readonly string[] = []): void {
  for (const name of Object.keys(config ?? {})) {
    if (!entities.some(e => e.name === name) && !documents.includes(name)) errors.push(`security.policies.${name}: there is no entity ${name}`);
  }
  for (const e of entities) {
    for (const r of e.relations) {
      const target = entities.find(t => t.name === r.target);
      const shown = target?.fields.find(f => f.name === r.displayField);
      if (shown?.access?.read) {
        errors.push(`security.policies.${r.target}.fields.${shown.name}: ${shown.name} is the display field of ${e.name}.${r.name}, which would show it to everyone who may read ${e.name}; pick another display field or drop the read policy`);
      }
    }
  }
}
