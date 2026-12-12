/** @teamcodeme/stackfoundry-generator-nest — native NestJS reference backend (P2). Pure: IR + config in, files out. */
import type { ProjectConfig, SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { buildModel, type ModelOptions } from './model/build-model.js';
import { renderNestProject } from './render/render-project.js';

export { buildModel, backupCron, backupInterval, DOMAIN } from './model/build-model.js';
export type { ModelOptions, ModelResult } from './model/build-model.js';
export { renderNestProject, plannedLayout } from './render/render-project.js';
export { deriveDependencies, importsOf, packageOf } from './dependencies/derive.js';
export { CATALOG } from './dependencies/catalog.js';
export { kebab, snake, camel, pascal, plural, singular } from './model/naming.js';

export type NestGeneration =
  | { readonly ok: true; readonly files: readonly GeneratedFile[]; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly string[] };

export function generateNest(ir: SchemaIR, config: ProjectConfig, options: ModelOptions): NestGeneration {
  const { model, errors } = buildModel(ir, config, options);
  if (!model) return { ok: false, errors };
  return { ok: true, files: renderNestProject(model), errors: [] };
}
