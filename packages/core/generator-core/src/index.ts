/** @teamcodeme/stackfoundry-generator-core — selection contracts and layout planners (no file writes). */
export * from './selection/auth.js';
export * from './selection/backend.js';
export { FRONTEND_TARGETS, planFrontendDelegation } from './selection/frontend.js';
export type { AngularProvider, FrontendDelegation, FrontendTarget, GenerationMode, GenerationSelection } from './selection/frontend.js';
export { LAYOUT_VERSION, planEntityLayout } from './layout/entity-layout.js';
export type { LayoutEntry, Ownership } from './layout/entity-layout.js';
export { PROJECT_LAYOUT_VERSION, MERGE_ZONE_MARKERS, planProjectLayout } from './layout/project-layout.js';
