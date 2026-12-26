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

type Node = z.infer<typeof value> | { [key: string]: Node };
const NodeSchema: z.ZodType<Node> = z.lazy(() => z.union([value, z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), NodeSchema)]));

export const CompositionFileSchema = z.strictObject({
  name,
  method: z.literal('GET').default('GET'),
  path: z.string().regex(/^(\/([a-z0-9-]+|\{[A-Za-z][A-Za-z0-9]{0,62}\}))+$/, 'expected a path such as /owners/{ownerId}/overview'),
  exposure: z.enum(['authenticated', 'open']).default('authenticated'),
  rateLimit: z.strictObject({ perMinute: z.number().int().min(1).max(100_000) }).optional(),
  timeoutMs: z.number().int().min(100).max(30_000).default(5000),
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
