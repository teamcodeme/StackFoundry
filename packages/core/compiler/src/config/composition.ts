/**
 * Composed API definitions (`compositions/<name>.composition.yaml`, ADR 0046 build 3). This module checks the file's
 * shape; the CLI then checks it against the topology (services, resources, fields, step order).
 * Strict: unknown keys are errors.
 */
import { LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';

export const MAX_COMPOSITION_LENGTH = 65_536;
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, 'expected a lower-case name such as owner-overview');
const stepName = z.string().regex(/^[a-z][A-Za-z0-9]{0,62}$/, 'expected a camelCase step name');
const value = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

const StepSchema = z.strictObject({
  service: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  /** `GET /api/<resource>/{expr}` (one record) or `GET /api/<resource>` (a page). */
  call: z.string().regex(/^GET \/api\/[a-z0-9-]+(\/\{[^{}]+\})?$/, 'expected GET /api/<resource> or GET /api/<resource>/{expression}'),
  query: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]*(\.[a-zA-Z]+)?$/), value).optional(),
  optional: z.boolean().default(false),
  /** caller (default for authenticated APIs) or service; open APIs always use service. */
  as: z.enum(['caller', 'service']).optional(),
});

/** One value a caller may send (ADR 0061). The composer's runtime checks definitions made there the same way. */
const inputFields = {
  type: z.enum(['text', 'uuid', 'integer', 'boolean', 'date']).default('text'),
  values: z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
  maxLength: z.number().int().min(1).max(1000).optional(),
  min: z.number().int().min(-1e12).max(1e12).optional(),
  max: z.number().int().min(-1e12).max(1e12).optional(),
};
const inputName = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,62}$/, 'expected a name such as status');
const PathInputSchema = z.strictObject(inputFields).superRefine(checkInput);
const QueryInputSchema = z.strictObject({ ...inputFields, required: z.boolean().optional(), default: z.union([z.string(), z.number(), z.boolean()]).optional() }).superRefine(checkInput);
const inputs = <T extends z.ZodType>(schema: T) => z.record(inputName, schema).refine(o => Object.keys(o).length <= 50, 'expected at most 50 parameters');

export interface CompositionInput {
  readonly type: 'text' | 'uuid' | 'integer' | 'boolean' | 'date';
  readonly values?: readonly string[] | undefined;
  readonly maxLength?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly required?: boolean | undefined;
  readonly default?: string | number | boolean | undefined;
}

function checkInput(input: CompositionInput, ctx: z.RefinementCtx): void {
  const problem = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
  if (input.type !== 'text') for (const k of ['values', 'maxLength'] as const) if (input[k] !== undefined) problem(k, 'for type text only');
  if (input.type !== 'integer') for (const k of ['min', 'max'] as const) if (input[k] !== undefined) problem(k, 'for type integer only');
  if (input.min !== undefined && input.max !== undefined && input.min > input.max) problem('min', 'is above max');
  if (input.default === undefined) return;
  if (input.required) problem('default', 'a required parameter has none');
  else if (!accepts(input, String(input.default))) problem('default', 'not a value this parameter takes');
}

/** Whether a call may send this text: the same rules as readInput in the composer's engine. */
function accepts(input: CompositionInput, text: string): boolean {
  switch (input.type) {
    case 'integer': return /^-?\d{1,15}$/.test(text) && Number(text) >= (input.min ?? -Infinity) && Number(text) <= (input.max ?? Infinity);
    case 'boolean': return text === 'true' || text === 'false';
    case 'uuid': return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
    default: return text.length > 0 && text.length <= (input.maxLength ?? 200) && (!input.values || input.values.includes(text));
  }
}

type Node = z.infer<typeof value> | { [key: string]: Node };
const NodeSchema: z.ZodType<Node> = z.lazy(() => z.union([value, z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), NodeSchema)]));

export const CompositionFileSchema = z.strictObject({
  name,
  method: z.literal('GET').default('GET'),
  path: z.string().regex(/^(\/([a-z0-9-]+|\{[A-Za-z][A-Za-z0-9]{0,62}\}))+$/, 'expected a path such as /owners/{ownerId}/overview'),
  exposure: z.enum(['authenticated', 'open']).default('authenticated'),
  rateLimit: z.strictObject({ perMinute: z.number().int().min(1).max(100_000) }).optional(),
  timeoutMs: z.number().int().min(100).max(30_000).default(5000),
  /** What callers may send, checked before any service is called; `{query.<name>}` reads a value (ADR 0061). */
  request: z.strictObject({ path: inputs(PathInputSchema).optional(), query: inputs(QueryInputSchema).optional() }).optional(),
  steps: z.record(stepName, StepSchema).refine(s => Object.keys(s).length >= 1 && Object.keys(s).length <= 20, 'expected 1 to 20 steps'),
  response: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), NodeSchema),
  /** Keycloak clients (machines) granted this API's role: client credentials only (ADR 0046 build 4). */
  clients: z.array(z.strictObject({
    clientId: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/, 'expected a lower-case client id such as partner-portal'),
    grant: z.literal('client_credentials').default('client_credentials'),
  })).max(20).optional(),
});

export type CompositionFile = z.infer<typeof CompositionFileSchema>;

/** Parses one composition file; errors name the file and the key path. */
export function parseComposition(text: string, file: string): { composition?: CompositionFile; errors: string[] } {
  if (text.length > MAX_COMPOSITION_LENGTH) return { errors: [`${file}: larger than ${MAX_COMPOSITION_LENGTH} characters`] };
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, uniqueKeys: true });
  if (doc.errors.length) return { errors: doc.errors.map(e => `${file}:${lineCounter.linePos(e.pos[0]).line}: ${e.message.split('\n')[0]}`) };
  const parsed = CompositionFileSchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
  if (!parsed.success) return { errors: parsed.error.issues.map(i => `${file}: ${i.path.join('.') || '(root)'}: ${i.message}`) };
  return { composition: parsed.data, errors: [] };
}
