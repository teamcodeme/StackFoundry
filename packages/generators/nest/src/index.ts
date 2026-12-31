/**
 * @teamcodeme/stackfoundry-generator-nest: the model of a project, the files that every backend language shares, and the native
 * NestJS reference backend. Pure: IR + config in, files out.
 */
export { buildModel, KUBERNETES_IN_CONFIG, backupCron, backupInterval, DOMAIN } from './model/build-model.js';
export type { ModelOptions, ModelResult } from './model/build-model.js';
export type { Backend, MigrationFormat } from './backend.js';
export { generateWith, withoutDeleted } from './generate.js';
export type { Generation, PreviousGeneration, RegenerationOptions, Snapshots } from './generate.js';
export { NEST, generateNest } from './nest-backend.js';
export { FileList, type RenderedFile } from './render/files.js';
export { plannedLayout, renderProject, selectionOf } from './render/render-project.js';
export { deriveDependencies, importsOf, packageOf } from './dependencies/derive.js';
export { CATALOG } from './dependencies/catalog.js';
export { kebab, snake, camel, pascal, plural, singular } from './model/naming.js';
export { planMigrations } from './regeneration/migrations.js';
export type { ExistingMigration, MigrationInput, MigrationPlan } from './regeneration/migrations.js';
export { contractSurface, securityPosture } from './regeneration/snapshots.js';
