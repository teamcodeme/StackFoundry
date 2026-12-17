/** @teamcodeme/stackfoundry-generator-nest — native NestJS reference backend (P2, regeneration P3). Pure: IR + config in, files out. */
import type { ProjectConfig, SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import type { ContractSurface, GeneratedFile, SecurityPosture } from '@teamcodeme/stackfoundry-generator-core';
import { nest } from '@teamcodeme/stackfoundry-templates';
import { buildModel, type ModelOptions } from './model/build-model.js';
import { renderNestProject } from './render/render-project.js';
import { planMigrations, type ExistingMigration, type MigrationPlan } from './regeneration/migrations.js';
import { contractSurface, securityPosture } from './regeneration/snapshots.js';

export { buildModel, KUBERNETES_IN_CONFIG, backupCron, backupInterval, DOMAIN } from './model/build-model.js';
export type { ModelOptions, ModelResult } from './model/build-model.js';
export { renderNestProject, plannedLayout, selectionOf } from './render/render-project.js';
export { deriveDependencies, importsOf, packageOf } from './dependencies/derive.js';
export { CATALOG } from './dependencies/catalog.js';
export { kebab, snake, camel, pascal, plural, singular } from './model/naming.js';
export { planMigrations, MIGRATIONS_DIR } from './regeneration/migrations.js';
export type { ExistingMigration, MigrationInput, MigrationPlan } from './regeneration/migrations.js';
export { contractSurface, securityPosture } from './regeneration/snapshots.js';

/** What the previous generation left behind (read from .stackfoundry/ by the CLI). Absent for a new project. */
export interface NestPrevious {
  /** Schema snapshot of the previous generation. */
  readonly schema?: nest.DbSchema | undefined;
  /** Projects generated before P3 have no schema snapshot: their schema is rebuilt from the previous IR snapshot. */
  readonly ir?: SchemaIR | undefined;
  readonly migrations: readonly ExistingMigration[];
}

export interface NestRegenerationOptions {
  readonly previous?: NestPrevious | undefined;
  readonly renames?: nest.SchemaRenames | undefined;
}

export interface NestSnapshots {
  readonly schema: nest.DbSchema;
  readonly contract: ContractSurface;
  readonly security: SecurityPosture;
}

export type NestGeneration =
  | { readonly ok: true; readonly model: nest.ProjectModel; readonly files: readonly GeneratedFile[]; readonly snapshots: NestSnapshots; readonly migrations: MigrationPlan; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * GDL `@Delete` (features.markedForDeletion): the entity leaves the model, so the plan proposes dropping its table
 * (destructive, needs --approve) and its generated files. Relationships that still use it are an error.
 */
export function withoutDeleted(ir: SchemaIR): { ir: SchemaIR; deleted: readonly string[]; errors: readonly string[] } {
  const deleted = ir.entities.filter(e => e.features.markedForDeletion === true).map(e => e.name);
  if (!deleted.length) return { ir, deleted, errors: [] };
  const gone = new Set(deleted);
  const errors = ir.relationships
    .filter(r => gone.has(r.from.entity) !== gone.has(r.to.entity))
    .map(r => `${gone.has(r.from.entity) ? r.from.entity : r.to.entity} is marked @Delete but the ${r.kind} relationship ${r.from.entity} -> ${r.to.entity} still uses it; remove the relationship first`);
  return {
    ir: { ...ir, entities: ir.entities.filter(e => !gone.has(e.name)), relationships: ir.relationships.filter(r => !gone.has(r.from.entity) && !gone.has(r.to.entity)) },
    deleted, errors,
  };
}

export function generateNest(input: SchemaIR, config: ProjectConfig, options: ModelOptions & NestRegenerationOptions): NestGeneration {
  const pruned = withoutDeleted(input);
  if (pruned.errors.length) return { ok: false, errors: pruned.errors };
  const ir = pruned.ir;
  const { model, errors } = buildModel(ir, config, options);
  if (!model) return { ok: false, errors };
  const schema = nest.schemaOf(model);
  let previousSchema = options.previous?.schema;
  if (!previousSchema && options.previous?.ir) {
    const old = buildModel(withoutDeleted(options.previous.ir).ir, config, options);
    if (!old.model) return { ok: false, errors: ['the previous IR snapshot no longer builds, so its schema cannot be reconstructed:', ...old.errors] };
    previousSchema = nest.schemaOf(old.model);
  }
  let migrations;
  try {
    migrations = planMigrations(schema, { previousSchema, existing: options.previous?.migrations ?? [], renames: options.renames });
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
  }
  return {
    ok: true,
    model,
    files: renderNestProject(model, migrations.files),
    snapshots: { schema, contract: contractSurface(model), security: securityPosture(model) },
    migrations: { ...migrations.plan, markedForDeletion: pruned.deleted },
    errors: [],
  };
}
