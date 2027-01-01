/** Go (Gin + pgx + PostgreSQL) templates (ADR 0078). They read the same model as the NestJS ones. */
export * from './documents.js';
export { ENTITY_PACKAGE_NAMES, entityFile, entityRules, patternProblems } from './entity.js';
export * from './enums.js';
export * from './migrations.js';
export * from './project.js';
export { goPattern, type GoPattern } from './pattern.js';
