/**
 * Versioned project configuration (`stackestra.config.yaml`, also `.yml` or `.json`).
 * Strict: unknown keys are errors, so a typo never silently falls back to a default.
 * Secrets never belong here; credentials are referenced at runtime through the environment.
 */
import { AUTH_PROFILES, BACKEND_PROFILES, FRONTEND_TARGETS } from '@teamcodeme/stackestra-generator-core';
import { LineCounter, isNode, parseDocument, type Document } from 'yaml';
import { z } from 'zod';
import type { Diagnostic, SourceSpan } from './diagnostics.js';

export const CONFIG_FILE_NAMES = Object.freeze(['stackestra.config.yaml', 'stackestra.config.yml', 'stackestra.config.json'] as const);
export const MAX_CONFIG_LENGTH = 262_144;

const backendLanguages = [...new Set(BACKEND_PROFILES.map(p => p.language))] as [string, ...string[]];
const backendFrameworks = [...new Set(BACKEND_PROFILES.map(p => p.framework))] as [string, ...string[]];
const backendProviders = [...new Set(BACKEND_PROFILES.map(p => p.provider))] as [string, ...string[]];
const authModes = AUTH_PROFILES.map(p => p.mode) as unknown as [string, ...string[]];
const version = z.string().regex(/^\d+(\.(\d+|x))?(\.(\d+|x))?$/, 'expected a version such as 2.23.1, 2.23.x or 8');

export const BackendConfigSchema = z.strictObject({
  language: z.enum(backendLanguages),
  framework: z.enum(backendFrameworks),
  provider: z.enum(backendProviders),
  /** Provider version (external providers only); must be listed in the capability registry. */
  version: version.optional(),
});

export const FrontendConfigSchema = z.strictObject({
  framework: z.enum(FRONTEND_TARGETS as unknown as [string, ...string[]]),
  provider: z.enum(['native', 'crudforge']).default('native'),
  version: version.optional(),
});

export const ProjectConfigSchema = z.strictObject({
  configVersion: z.literal(1),
  project: z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'use lower-case kebab-case, e.g. my-shop'),
    description: z.string().max(500).optional(),
  }),
  /** Schema files or directories, relative to the config file. Directories contribute *.jdl and *.gdl files. */
  schema: z.array(z.string().min(1)).min(1).default(['domain']),
  mode: z.enum(['api', 'fullstack']).default('api'),
  backend: BackendConfigSchema.default({ language: 'nodejs', framework: 'nestjs', provider: 'native' }),
  frontend: FrontendConfigSchema.optional(),
  auth: z.strictObject({ mode: z.enum(authModes) }).default({ mode: 'jwt' }),
  tenancy: z.strictObject({
    mode: z.enum(['single', 'shared', 'schema', 'database', 'hybrid']).default('single'),
    /** Explicit opt-in to cross-tenant federation for entities marked @Federated (ADR 0006). */
    federation: z.boolean().default(false),
  }).default({ mode: 'single', federation: false }),
  persistence: z.strictObject({
    relational: z.enum(['postgresql']).default('postgresql'),
    document: z.enum(['mongodb']).optional(),
  }).default({ relational: 'postgresql' }),
  integrations: z.strictObject({
    search: z.enum(['elasticsearch']).optional(),
    cache: z.enum(['redis']).optional(),
    messaging: z.enum(['nats', 'mqtt', 'kafka']).optional(),
  }).default({}),
  api: z.strictObject({
    rest: z.literal(true).default(true),
    graphql: z.boolean().default(false),
    grpc: z.boolean().default(false),
  }).default({ rest: true, graphql: false, grpc: false }),
  deployment: z.strictObject({
    docker: z.boolean().default(true),
    kubernetes: z.boolean().default(false),
  }).default({ docker: true, kubernetes: false }),
}).superRefine((c, ctx) => {
  const b = c.backend;
  if (!BACKEND_PROFILES.some(p => p.language === b.language && p.framework === b.framework && p.provider === b.provider)) {
    ctx.addIssue({ code: 'custom', path: ['backend'], message: `unsupported backend combination ${b.language}/${b.framework}/${b.provider}; supported: ${BACKEND_PROFILES.map(p => `${p.language}/${p.framework}/${p.provider}`).join(', ')}` });
  }
  if (b.provider === 'native' && b.version !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['backend', 'version'], message: 'native providers are versioned with Stackestra; remove version' });
  }
  if (c.mode === 'api' && c.frontend) ctx.addIssue({ code: 'custom', path: ['frontend'], message: 'API-only mode does not take a frontend; set mode: fullstack' });
  if (c.mode === 'fullstack' && !c.frontend) ctx.addIssue({ code: 'custom', path: ['mode'], message: 'fullstack mode needs a frontend' });
  if (c.frontend?.provider === 'crudforge' && c.frontend.framework !== 'angular') {
    ctx.addIssue({ code: 'custom', path: ['frontend', 'provider'], message: 'CRUDForge is an Angular-only provider' });
  }
  if (c.frontend?.provider === 'native' && c.frontend.version !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['frontend', 'version'], message: 'native providers are versioned with Stackestra; remove version' });
  }
  if (c.tenancy.federation && c.tenancy.mode === 'single') {
    ctx.addIssue({ code: 'custom', path: ['tenancy', 'federation'], message: 'federation needs a multi-tenant mode' });
  }
});

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export type ConfigResult =
  | { readonly ok: true; readonly config: ProjectConfig; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** Parse and validate config text. YAML 1.2 is a superset of JSON, so one parser serves both formats. */
export function parseConfig(text: string, file: string): ConfigResult {
  if (typeof text !== 'string' || text.length > MAX_CONFIG_LENGTH) {
    return { ok: false, diagnostics: [{ code: 'NK1004', severity: 'error', message: `Config must be text of at most ${MAX_CONFIG_LENGTH} characters.` }] };
  }
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const spanOf = (start: number, end: number): SourceSpan => {
    const a = lineCounter.linePos(start);
    const b = lineCounter.linePos(end);
    return { file, start: { offset: start, line: a.line, column: a.col }, end: { offset: end, line: b.line, column: b.col } };
  };
  if (doc.errors.length > 0) {
    return {
      ok: false,
      diagnostics: doc.errors.map(e => ({ code: 'NK5001' as const, severity: 'error' as const, message: `Config syntax error: ${e.message.split('\n')[0]}`, span: spanOf(e.pos[0], e.pos[1]) })),
    };
  }
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 }); // YAML aliases are refused (no alias expansion)
  } catch {
    return { ok: false, diagnostics: [{ code: 'NK5001', severity: 'error', message: 'Config may not use YAML aliases or anchors.' }] };
  }
  const result = ProjectConfigSchema.safeParse(raw ?? {});
  if (result.success) return { ok: true, config: result.data, diagnostics: [] };
  return {
    ok: false,
    diagnostics: result.error.issues.map(issue => {
      const path = issue.path.map(String);
      const at = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
      const span = nodeSpan(doc, at as (string | number)[], spanOf);
      const where = path.length ? path.join('.') : '<root>';
      const message = issue.code === 'unrecognized_keys'
        ? `Unknown config key${issue.keys.length > 1 ? 's' : ''} ${issue.keys.map(k => `'${k}'`).join(', ')} in ${where}.`
        : `Invalid config at ${where}: ${issue.message}.`;
      return { code: 'NK5002' as const, severity: 'error' as const, message, ...(span ? { span } : {}) };
    }),
  };
}

function nodeSpan(doc: Document, path: (string | number)[], spanOf: (a: number, b: number) => SourceSpan): SourceSpan | undefined {
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
    if (isNode(node) && node.range) return spanOf(node.range[0], node.range[1]);
  }
  return undefined;
}
