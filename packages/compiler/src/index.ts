/** @teamcodeme/stackfoundry-compiler — JDL/GDL -> canonical IR v1 (Phase 1). */
export type { Dialect, SchemaDocument } from './ast.js';
export { DIAGNOSTIC_CODES, compareDiagnostics, formatDiagnostic } from './diagnostics.js';
export type { Diagnostic, DiagnosticCode, Severity, SourcePosition, SourceSpan } from './diagnostics.js';
export { detectDialect } from './dialect.js';
export type { DialectResult } from './dialect.js';
export { compile, MAX_SOURCES } from './compile.js';
export type { CompileResult, SourceInput } from './compile.js';
export { parseSource, MAX_SOURCE_LENGTH, MAX_BRACE_DEPTH } from './parse.js';
export { MAX_OBJECT_DEPTH } from './lower.js';
export {
  SchemaIRSchema, EntitySchema, FieldSchema, FieldTypeSchema, EnumSchema, RelationshipSchema, validateIR, irJsonSchema, canonicalize,
} from './ir.js';
export type {
  SchemaIR, Entity, EntityFeatures, Field, FieldType, ScalarKind, EnumDef, Relationship, RelationshipKind, Constraints, DefaultValue, CrudAction,
  IRValidation,
} from './ir.js';
export { parseConfig, ProjectConfigSchema, SecurityConfigSchema, DisasterRecoveryConfigSchema, CONFIG_FILE_NAMES, DR_TIERS, recoveryTargets, durationMinutes } from './config.js';
export type { ProjectConfig, ConfigResult } from './config.js';
export { PROVIDERS, checkCapabilities, requiredCapabilities, ruleFor } from './capabilities.js';
export type { CapabilityStatus, CapabilityRule, CapabilityFinding, CapabilityReport, ProviderEntry, ProviderVersion, Requirement } from './capabilities.js';
export { emitSchema } from './emit.js';
export type { EmitOptions, EmitResult } from './emit.js';
