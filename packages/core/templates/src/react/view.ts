/**
 * React (Vite) naming and paths. Labels, controls and field selection are shared with the Angular templates (same view
 * model, same rules: labels come from model names only, never from free-text docs).
 */
import type { EntityModel, ProjectModel } from '../nest/model.js';

export {
  contractsModule, controlOf, editable, entityLabel, exampleValue, filterFields, humanize, isMany, listFields, pluralLabel,
  references, titleField, type Control,
} from '../angular/view.js';

/** src/features/<domain>/entities/<entity>/ (planEntityLayout, React). */
export const featureDir = (m: ProjectModel, e: EntityModel) => `apps/web/src/features/${m.domain}/entities/${e.kebab}/`;
/** From src/app/ to an entity's routes. */
export const featureRoutesImport = (m: ProjectModel, e: EntityModel) => `../features/${m.domain}/entities/${e.kebab}/routing/${e.kebab}.routes.generated`;
/** From an entity sub-folder (models/, hooks/) to src/. */
export const SRC_FROM_SUB = '../../../../../';
/** From a component folder (components/<group>/<role>/) to src/. */
export const SRC_FROM_COMPONENT = '../../../../../../../';
/** From a component folder to the entity folder. */
export const ENTITY_FROM_COMPONENT = '../../../';
/** From an entity sub-folder to a sibling entity's folder. */
export const SIBLING_FROM_SUB = '../../';
export const SIBLING_FROM_COMPONENT = '../../../../';

/** PRODUCT_ORDER for ProductOrder (constants). */
export const constName = (e: EntityModel) => e.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
/** Identifier of the entity's client on the SDK object (`orderItems`). */
export const sdkProperty = (e: EntityModel) => e.resource.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
