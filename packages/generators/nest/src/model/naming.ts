/** Name normalisation for generated code, files, tables and routes. Deterministic and locale-independent. */

const words = (name: string): string[] =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => w.toLowerCase());

export const kebab = (name: string): string => words(name).join('-');
export const snake = (name: string): string => words(name).join('_');
export const camel = (name: string): string => words(name).map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join('');
export const pascal = (name: string): string => words(name).map(w => w[0]!.toUpperCase() + w.slice(1)).join('');

/** English plural of the last word (good enough for REST resource names). */
export function plural(word: string): string {
  if (/(s|x|z|ch|sh)$/i.test(word)) return word + 'es';
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

export function singular(word: string): string {
  if (/ies$/i.test(word) && word.length > 3) return word.slice(0, -3) + 'y';
  if (/(ses|xes|zes|ches|shes)$/i.test(word)) return word.slice(0, -2);
  if (/s$/i.test(word) && !/ss$/i.test(word) && word.length > 1) return word.slice(0, -1);
  return word;
}

/** Names that would shadow globals or generated infrastructure classes in the NestJS output. */
export const RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
  'Array', 'ArrayBuffer', 'BigInt', 'Boolean', 'Buffer', 'DataView', 'Date', 'Error', 'Function', 'Infinity', 'Intl', 'JSON',
  'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'URL',
  'WeakMap', 'WeakSet', 'Record', 'Partial', 'Readonly', 'Required', 'Pick', 'Omit',
  'App', 'AppModule', 'GeneratedAppModule', 'AuditLogEntry', 'AuditService', 'AuditModule', 'Page', 'Problem', 'ProblemFilter',
  'HealthController', 'HealthModule', 'SecurityModule', 'TokenVerifier', 'AuthenticationGuard', 'AuthorizationGuard',
  'Migration', 'Migrations', 'InitialSchema',
  'Tenant', 'TenantMember', 'TenantGuard', 'TenantService', 'PlatformModule', 'UnitOfWork',
  'AppUser', 'AppSession', 'IdentityModule', 'IdentityService', 'IdentityController', 'AccountModule', 'AccountController',
  'Account', 'TenantMembership', 'LoginRequest', 'TokenResponse',
]);

/** Tables the generated platform code owns. */
export const RESERVED_TABLE_NAMES: ReadonlySet<string> = new Set(['audit_log', 'tenant', 'tenant_member', 'app_user', 'app_session', 'migrations', 'typeorm_metadata']);

/** Field names the generator uses itself or that break JavaScript objects. */
export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set([
  'id', 'constructor', 'prototype', '__proto__', 'toString', 'valueOf', 'hasOwnProperty',
]);

/** Suffixes of the classes generated per entity; `<Entity><Suffix>` must not be another entity's name. */
export const ENTITY_CLASS_SUFFIXES = [
  'Module', 'GeneratedModule', 'Service', 'GeneratedService', 'Controller', 'Repository', 'ResponseDto', 'PageDto', 'ListQuery',
  // Entity features (ADR 0025).
  'ReadReceipt', 'ReceiptDto', 'ReceiversDto', 'HistoryEntryDto',
] as const;
