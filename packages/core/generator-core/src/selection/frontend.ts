import { readSelection } from './read-selection.js';
import { planAuthentication } from './auth.js';
import type { AuthMode } from './auth.js';
import { planBackend } from './backend.js';
import type { BackendSelection } from './backend.js';

export type GenerationMode = 'api' | 'fullstack';
export const FRONTEND_TARGETS = Object.freeze(['angular', 'react', 'nextjs'] as const);
export type FrontendTarget = typeof FRONTEND_TARGETS[number];
export type AngularProvider = 'native' | 'crudforge';
export type GenerationSelection = (
  | { readonly mode: 'api'; readonly frontend?: never; readonly frontendGenerator?: never }
  | { readonly mode: 'fullstack'; readonly frontend: 'angular'; readonly frontendGenerator?: AngularProvider }
  | { readonly mode: 'fullstack'; readonly frontend: 'react' | 'nextjs'; readonly frontendGenerator?: 'native' }) & { readonly backend?: BackendSelection; readonly auth?: AuthMode; readonly tenancy?: TenancySelection; readonly cache?: CacheSelection; readonly messaging?: MessagingSelection; readonly metrics?: boolean; readonly tracing?: boolean; readonly search?: boolean; readonly references?: boolean; readonly graphql?: boolean; readonly grpc?: boolean; readonly documents?: boolean; readonly storage?: boolean; readonly kubernetes?: boolean; readonly serverless?: boolean; readonly cloudRun?: boolean; readonly metering?: boolean; readonly jobs?: boolean; readonly messagePack?: boolean; readonly ask?: boolean; readonly offline?: boolean; readonly accessRules?: boolean; readonly broadcast?: boolean; readonly sharedRateLimits?: boolean; readonly mobile?: boolean; readonly wso2?: boolean; readonly javaPackage?: string };

/** Messaging (P5, ADR 0031): NATS JetStream with a transactional outbox. */
export type MessagingSelection = 'nats' | 'mqtt';

/** Response cache (P4, ADR 0026): Redis or Valkey, keys namespaced per tenant. */
export type CacheSelection = 'redis' | 'valkey';

/** Tenancy modes with a planned layout. `shared` adds the tenant registry, tenant guard and platform API. */
export type TenancySelection = 'single' | 'shared' | 'schema' | 'database' | 'hybrid';

export interface FrontendDelegation {
  readonly provider: 'crudforge';
  readonly packageName: '@crudforge/cli';
  readonly executable: 'crudforge';
  readonly outputRoot: 'apps/web';
  readonly configPath: 'config/crudforge.config.yml';
  readonly ownership: 'external-provider';
  readonly requiresVerifiedVersion: true;
}

/** Selection validation and provider boundary only; never executes or installs a CLI. */
export function validateSelection(value: unknown): GenerationSelection {
  const selection = readSelection(value, ['mode', 'frontend', 'frontendGenerator', 'backend', 'auth', 'tenancy', 'cache', 'messaging', 'metrics', 'tracing', 'search', 'references', 'graphql', 'grpc', 'documents', 'storage', 'kubernetes', 'serverless', 'cloudRun', 'metering', 'jobs', 'messagePack', 'ask', 'offline', 'accessRules', 'broadcast', 'sharedRateLimits', 'mobile', 'wso2', 'javaPackage'], 'generation selection');
  if (selection.sharedRateLimits !== undefined && typeof selection.sharedRateLimits !== 'boolean') throw new Error('Unsupported sharedRateLimits selection');
  if (selection.javaPackage !== undefined && (typeof selection.javaPackage !== 'string' || !/^[a-z][a-z0-9]*(\/[a-z][a-z0-9]*)*$/.test(selection.javaPackage))) throw new Error('Unsupported javaPackage selection');
  if (selection.jobs !== undefined && typeof selection.jobs !== 'boolean') throw new Error('Unsupported jobs selection');
  if (selection.messagePack !== undefined && typeof selection.messagePack !== 'boolean') throw new Error('Unsupported messagePack selection');
  if (selection.ask !== undefined && typeof selection.ask !== 'boolean') throw new Error('Unsupported ask selection');
  if (selection.offline !== undefined && typeof selection.offline !== 'boolean') throw new Error('Unsupported offline selection');
  if (selection.accessRules !== undefined && typeof selection.accessRules !== 'boolean') throw new Error('Unsupported accessRules selection');
  if (selection.broadcast !== undefined && typeof selection.broadcast !== 'boolean') throw new Error('Unsupported broadcast selection');
  if (selection.metering !== undefined && typeof selection.metering !== 'boolean') throw new Error('Unsupported metering selection');
  if (selection.wso2 !== undefined && typeof selection.wso2 !== 'boolean') throw new Error('Unsupported wso2 selection');
  if (selection.mobile !== undefined && typeof selection.mobile !== 'boolean') throw new Error('Unsupported mobile selection');
  if (selection.cloudRun !== undefined && typeof selection.cloudRun !== 'boolean') throw new Error('Unsupported cloudRun selection');
  if (selection.serverless !== undefined && typeof selection.serverless !== 'boolean') throw new Error('Unsupported serverless selection');
  if (selection.storage !== undefined && typeof selection.storage !== 'boolean') throw new Error('Unsupported storage selection');
  if (selection.documents !== undefined && typeof selection.documents !== 'boolean') throw new Error('Unsupported documents selection');
  if (selection.grpc !== undefined && typeof selection.grpc !== 'boolean') throw new Error('Unsupported grpc selection');
  if (selection.graphql !== undefined && typeof selection.graphql !== 'boolean') throw new Error('Unsupported graphql selection');
  if (selection.references !== undefined && typeof selection.references !== 'boolean') throw new Error('Unsupported references selection');
  if (selection.metrics !== undefined && typeof selection.metrics !== 'boolean') throw new Error('Unsupported metrics selection');
  if (selection.tracing !== undefined && typeof selection.tracing !== 'boolean') throw new Error('Unsupported tracing selection');
  if (selection.search !== undefined && typeof selection.search !== 'boolean') throw new Error('Unsupported search selection');
  if (selection.messaging !== undefined && selection.messaging !== 'nats' && selection.messaging !== 'mqtt') throw new Error('Unsupported messaging selection');
  if (selection.kubernetes !== undefined && typeof selection.kubernetes !== 'boolean') throw new Error('Unsupported kubernetes selection');
  if (selection.cache !== undefined && selection.cache !== 'redis' && selection.cache !== 'valkey') throw new Error('Unsupported cache selection');
  if (selection.tenancy !== undefined && selection.tenancy !== 'single' && selection.tenancy !== 'shared' && selection.tenancy !== 'schema' && selection.tenancy !== 'database' && selection.tenancy !== 'hybrid') throw new Error('Unsupported tenancy selection');
  planBackend(selection.backend);
  planAuthentication(selection.auth);
  const { mode, frontend, frontendGenerator } = selection;
  if (mode === 'api') {
    if (frontend !== undefined || frontendGenerator !== undefined) throw new Error('API-only mode does not accept a frontend or provider');
    return selection as GenerationSelection;
  }
  if (mode !== 'fullstack' || !FRONTEND_TARGETS.some(target => target === frontend)) {
    throw new Error('Fullstack requires angular, react or nextjs');
  }
  if (frontendGenerator !== undefined && frontendGenerator !== 'native' && frontendGenerator !== 'crudforge') {
    throw new Error('Unsupported frontend generator');
  }
  if (frontendGenerator === 'crudforge' && frontend !== 'angular') throw new Error('CRUDForge is an Angular-only provider');
  return selection as GenerationSelection;
}

export function planFrontendDelegation(value: unknown): FrontendDelegation | null {
  return delegateFrontend(validateSelection(value));
}

export function delegateFrontend(selection: GenerationSelection): FrontendDelegation | null {
  if (selection.frontendGenerator !== 'crudforge') return null;
  return {
    provider: 'crudforge',
    packageName: '@crudforge/cli',
    executable: 'crudforge',
    outputRoot: 'apps/web',
    configPath: 'config/crudforge.config.yml',
    ownership: 'external-provider',
    requiresVerifiedVersion: true,
  };
}
