import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';

const HEAD = (about: string, imports: string) => `${GENERATED_TS}
${about}
${imports}import type { AppConfig } from '../config/configuration.generated.js';

export interface AskPrompt {
  readonly instructions: string;
  /** What the caller may read: the same for everyone with the same roles, so providers can cache it. */
  readonly resources: string;
  readonly message: string;
  readonly schema: Record<string, unknown>;
}

export interface ModelAnswer {
  /** null: the model declined. */
  readonly text: string | null;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** The provider did not give a usable answer. The message is for the log and holds nothing of the question. */
export class ModelError extends Error {}
`;

const ANTHROPIC = `${HEAD('// The Claude API behind /api/ask (ADR 0076). It gets the question and the names of resources and fields, never a record.', "import Anthropic from '@anthropic-ai/sdk';\n")}
export class AskModel {
  private readonly client: Anthropic | undefined;

  constructor(private readonly config: AppConfig['ask']) {
    // authToken null: only AI_API_KEY counts, whatever else the environment holds for other tools.
    if (config.ready) this.client = new Anthropic({
      apiKey: config.apiKey ?? null, authToken: null, baseURL: config.baseUrl ?? 'https://api.anthropic.com', maxRetries: 1, timeout: config.timeoutMs, logLevel: 'off',
      fetchOptions: { redirect: 'error' },
    });
  }

  get ready(): boolean { return this.client !== undefined; }

  async plan(prompt: AskPrompt, signal: AbortSignal): Promise<ModelAnswer> {
    if (!this.client) throw new ModelError('not set up');
    const answer = await this.client.beta.messages.create({
      model: this.config.model,
      max_tokens: 16000,
      system: [{ type: 'text', text: prompt.instructions }, { type: 'text', text: prompt.resources, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt.message }],
      output_config: { ...(this.config.effort ? { effort: this.config.effort } : {}), format: { type: 'json_schema', schema: prompt.schema } },
      // When a safety check of the model declines by mistake, the provider asks its substitute in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }, { signal }).catch((err: unknown) => {
      throw new ModelError(err instanceof Anthropic.APIError ? \`\${err.name} \${err.status ?? ''}\`.trim() : 'no connection');
    });
    // The types promise a message; something else that answers on this address does not.
    if (!Array.isArray((answer as Partial<typeof answer> | null)?.content) || !answer.usage) throw new ModelError('answer is no message');
    const usage = { model: answer.model, inputTokens: answer.usage.input_tokens + (answer.usage.cache_read_input_tokens ?? 0) + (answer.usage.cache_creation_input_tokens ?? 0), outputTokens: answer.usage.output_tokens };
    if (answer.stop_reason === 'refusal') return { text: null, ...usage };
    if (answer.stop_reason !== 'end_turn') throw new ModelError(\`stopped: \${answer.stop_reason}\`);
    return { text: answer.content.map(block => (block.type === 'text' ? block.text : '')).join(''), ...usage };
  }
}
`;

const OPENAI_COMPATIBLE = `${HEAD('// The model server behind /api/ask (ADR 0076): anything with the OpenAI chat completions API and JSON schemas. It gets the\n// question and the names of resources and fields, never a record.', '')}
const MAX_ANSWER_BYTES = 256 * 1024;

interface Completion {
  readonly model?: unknown;
  readonly choices?: readonly { readonly finish_reason?: unknown; readonly message?: { readonly content?: unknown; readonly refusal?: unknown } }[];
  readonly usage?: { readonly prompt_tokens?: unknown; readonly completion_tokens?: unknown };
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

async function bounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new ModelError('answer too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class AskModel {
  constructor(private readonly config: AppConfig['ask']) {}

  get ready(): boolean { return this.config.ready; }

  async plan(prompt: AskPrompt, signal: AbortSignal): Promise<ModelAnswer> {
    if (!this.config.ready) throw new ModelError('not set up');
    let answer: Completion;
    try {
      const response = await fetch(\`\${this.config.baseUrl}/chat/completions\`, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', accept: 'application/json', ...(this.config.apiKey ? { authorization: \`Bearer \${this.config.apiKey}\` } : {}) },
        body: JSON.stringify({
          model: this.config.model,
          messages: [{ role: 'system', content: \`\${prompt.instructions}\\n\\n\${prompt.resources}\` }, { role: 'user', content: prompt.message }],
          response_format: { type: 'json_schema', json_schema: { name: 'request_plan', strict: true, schema: prompt.schema } },
          ...(this.config.effort ? { reasoning_effort: this.config.effort } : {}),
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ModelError(\`status \${response.status}\`);
      }
      answer = JSON.parse(await bounded(response)) as Completion;
    } catch (err) {
      throw err instanceof ModelError ? err : new ModelError(err instanceof SyntaxError ? 'answer is not JSON' : 'no connection');
    }
    const choice = answer?.choices?.[0];
    const usage = { model: typeof answer?.model === 'string' ? answer.model : this.config.model, inputTokens: count(answer?.usage?.prompt_tokens), outputTokens: count(answer?.usage?.completion_tokens) };
    if (typeof choice?.message?.refusal === 'string' && choice.message.refusal !== '') return { text: null, ...usage };
    if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') throw new ModelError(\`stopped: \${String(choice?.finish_reason).slice(0, 40)}\`);
    return { text: choice.message.content, ...usage };
  }
}
`;

/** apps/api/src/ask/ask.model.generated.ts — only the code of the provider the project uses. */
export const askModel = (m: ProjectModel): string => file(m.ask?.provider === 'anthropic' ? ANTHROPIC : OPENAI_COMPATIBLE);
