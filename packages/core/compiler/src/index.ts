/** @teamcodeme/stackfoundry-compiler — JDL/GDL -> canonical IR v1 (Phase 1). */
export type { Dialect, SchemaDocument } from './parser/ast.js';
export { DIAGNOSTIC_CODES, compareDiagnostics, formatDiagnostic } from './validator/diagnostics.js';
export type { Diagnostic, DiagnosticCode, Severity, SourcePosition, SourceSpan } from './validator/diagnostics.js';
export { detectDialect } from './parser/dialect.js';
export type { DialectResult } from './parser/dialect.js';
export { compile, MAX_SOURCES } from './compile.js';
export type { CompileResult, SourceInput } from './compile.js';
export { parseSource, MAX_SOURCE_LENGTH, MAX_BRACE_DEPTH } from './parser/parse.js';
export { MAX_OBJECT_DEPTH } from './ir/lower.js';
export {
  SchemaIRSchema, EntitySchema, FieldSchema, FieldTypeSchema, EnumSchema, RelationshipSchema, ApplicationSchema, DeploymentSchema, validateIR, irJsonSchema, canonicalize,
} from './ir/schema.js';
export type {
  SchemaIR, Entity, EntityFeatures, Field, FieldType, ScalarKind, EnumDef, Relationship, RelationshipKind, Constraints, DefaultValue, CrudAction,
  IRValidation, Application, Deployment, ConfigValue,
} from './ir/schema.js';
export { parseConfig, ProjectConfigSchema, SecurityConfigSchema, EntityPolicyConfigSchema, DisasterRecoveryConfigSchema, CONFIG_FILE_NAMES, DR_TIERS, recoveryTargets, durationMinutes } from './config/project-config.js';
export type { ProjectConfig, ConfigResult } from './config/project-config.js';
export { PROVIDERS, checkCapabilities, requiredCapabilities, ruleFor } from './validator/capabilities.js';
export type { CapabilityStatus, CapabilityRule, CapabilityFinding, CapabilityReport, ProviderEntry, ProviderVersion, Requirement } from './validator/capabilities.js';
export { parseComposition, CompositionFileSchema, MAX_COMPOSITION_LENGTH } from './config/composition.js';
export type { CompositionFile } from './config/composition.js';
export { emitSchema } from './converter/emit.js';
export type { EmitOptions, EmitResult } from './converter/emit.js';
