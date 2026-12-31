/** Questions in plain language (ADR 0076): what can be asked about, who may ask, and the settings. */
import type { EntityModel, ProjectModel } from '../model.js';
import { lines, q } from '../shared/code.js';

export const ASK_PERMISSION = 'ask:query';
export const ASK_ACTIONS = ['list', 'aggregate', 'trends', 'pivot'] as const;
export const MAX_QUESTION_LENGTH = 1000;

/** Entities a question can be about. */
export const askEntities = (m: ProjectModel): readonly EntityModel[] => m.entities.filter(e => e.actions.includes('read'));

/** Every role that may read something may ask; each question still needs the read permission of what it is about. */
export const askRoles = (m: ProjectModel): readonly string[] => [...new Set(m.entities.flatMap(e => e.policy.roles['read'] ?? []))].sort();

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-6';

/** The part of AppConfig about the model provider. */
export const askConfigType = (): string => lines(
  '  /** Questions in plain language (ADR 0076). ready: false = no provider is set up, and /api/ask answers 503. */',
  '  readonly ask: {',
  '    readonly ready: boolean; readonly baseUrl: string | undefined; readonly apiKey: string | undefined; readonly model: string;',
  "    readonly effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined; readonly timeoutMs: number; readonly concurrency: number; readonly perMinute: number;",
  '  };',
);

export function askConfigLoader(m: ProjectModel): string {
  const anthropic = m.ask?.provider === 'anthropic';
  return lines(
    "const ASK_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;",
    '',
    "function loadAskConfig(env: NodeJS.ProcessEnv, production: boolean): AppConfig['ask'] {",
    "  const baseUrl = env['AI_BASE_URL']?.replace(/\\/+$/, '') || undefined;",
    '  if (baseUrl) {',
    '    let parsed: URL;',
    "    try { parsed = new URL(baseUrl); } catch { throw new ConfigError('AI_BASE_URL must be an http(s) URL'); }",
    "    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new ConfigError('AI_BASE_URL must be an http(s) URL');",
    "    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new ConfigError('AI_BASE_URL takes no credentials or parameters; the key belongs in AI_API_KEY');",
    "    if (production && parsed.protocol !== 'https:' && !bool(env, 'AI_TLS_EXEMPT_PRIVATE_NETWORK', false)) throw new ConfigError('AI_BASE_URL must use https:// in production (or set AI_TLS_EXEMPT_PRIVATE_NETWORK=true for a model server reachable only on a private network)');",
    '  }',
    "  const apiKey = env['AI_API_KEY'] || undefined;",
    `  const model = env['AI_MODEL'] || ${anthropic ? q(DEFAULT_ANTHROPIC_MODEL) : "''"};`,
    `  const effort = ${anthropic ? "env['AI_EFFORT'] ?? 'low'" : "env['AI_EFFORT'] ?? ''"};`,
    "  if (effort !== '' && !(ASK_EFFORTS as readonly string[]).includes(effort)) throw new ConfigError(`AI_EFFORT must be one of ${ASK_EFFORTS.join(', ')}, or empty`);",
    '  return {',
    `    ready: ${anthropic ? 'apiKey !== undefined' : "baseUrl !== undefined && model !== ''"}, baseUrl, apiKey, model,`,
    "    effort: effort === '' ? undefined : effort as (typeof ASK_EFFORTS)[number],",
    "    // For the whole question, a second try included. Keep it below the timeout of the proxies in front.",
    "    timeoutMs: int(env, 'AI_TIMEOUT_MS', 25000, 100, 300000),",
    "    concurrency: int(env, 'AI_CONCURRENCY', 4, 1, 100),",
    "    perMinute: int(env, 'AI_REQUESTS_PER_MINUTE', 10, 1, 100000),",
    '  };',
    '}',
    '',
  );
}

export function askEnvExample(m: ProjectModel): string {
  const anthropic = m.ask?.provider === 'anthropic';
  return lines(
    '# Questions in plain language, POST /api/ask (ADR 0076). Names of resources and fields, and the question itself, go to',
    '# the model provider; records never do. Without these settings the application runs and /api/ask answers 503.',
    anthropic
      ? ['AI_API_KEY=', `# AI_MODEL=${DEFAULT_ANTHROPIC_MODEL}`, '# low, medium, high, xhigh, max; empty for a model without this setting.', '# AI_EFFORT=low', '# Only for a proxy of your own in front of the Claude API.', '# AI_BASE_URL=']
      : ['# Any server with the OpenAI chat completions API and JSON schemas, for example https://api.openai.com/v1 or', '# http://localhost:11434/v1 (Ollama, no key).', 'AI_BASE_URL=', 'AI_API_KEY=', 'AI_MODEL=', '# Only for a model that takes reasoning_effort.', '# AI_EFFORT='],
    '# AI_TIMEOUT_MS=25000',
    '# Questions at the same time in one process, and per caller and minute.',
    '# AI_CONCURRENCY=4',
    '# AI_REQUESTS_PER_MINUTE=10',
    '',
  );
}
