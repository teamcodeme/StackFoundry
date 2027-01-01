/** Templates of the native Java backend (ADR 0100). Everything that does not depend on the language comes from ../nest. */
export * from './code.js';
export * from './documents.js';
export * from './entity.js';
export * from './enums.js';
export * from './names.js';
export * from './project.js';
export { goPattern as re2Pattern } from '../go/pattern.js';
export { documentsDocument } from '../go/documents.js';
export { contractDocument } from '../go/project.js';
export { migrationFile, migrationFileName } from '../go/migrations.js';
