import { GENERATED_JS } from './header.js';

/** The role a person needs for the management API. */
export const GATEWAY_ADMIN_ROLE = 'gateway:admin';

/** apps/composer/src/management/http.generated.mjs: who may call the management API, and how its errors are answered. */
export const httpModule = (): string => GENERATED_JS + String.raw`// Shared by every management route (ADR 0059): the admin role, strict bodies and problem+json errors.
import { SourceError } from '../engine.generated.mjs';
import { KeycloakError } from './keycloak.generated.mjs';
import { StoreUnavailable } from './store.generated.mjs';

export const ADMIN_ROLE = '${GATEWAY_ADMIN_ROLE}';
const TITLES = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Content', 502: 'Bad Gateway', 503: 'Service Unavailable' };

/** The caller's mistake: answered as it is. errors: every problem found in a definition. */
export class Refused extends Error {
  constructor(status, detail, errors) { super(detail); this.status = status; this.errors = errors; this.expected = true; }
}

/** The JSON object of a request, with known keys only. */
export function body(req, keys) {
  const b = req.body;
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw new Refused(400, 'Expected a JSON object.');
  for (const k of Object.keys(b)) if (!keys.includes(k)) throw new Refused(400, 'Unknown key ' + JSON.stringify(k.slice(0, 64)) + ' (expected: ' + keys.join(', ') + ').');
  // PostgreSQL stores no NUL in text: the caller's mistake, not a server error.
  if (/(^|[^\\])(\\\\)*\\u0000/.test(JSON.stringify(b))) throw new Refused(400, 'Text must not hold NUL characters.');
  return b;
}

function answer(err) {
  if (err instanceof Refused) return { status: err.status, detail: err.message, errors: err.errors };
  if (err instanceof KeycloakError) return { status: err.status, detail: err.message };
  if (err instanceof StoreUnavailable) return { status: 503, detail: 'The gateway store is unavailable. APIs keep being served as they were.' };
  if (err instanceof SourceError) return { status: [400, 404].includes(err.status) ? err.status : 502, detail: err.detail || 'The source ' + err.step + ' answered: ' + err.kind + '.' };
  return undefined;
}

/**
 * Registers [method, path, handler(req, who, reply)] under /api/gateway. changed() runs after a change, before its
 * answer, so whoever made it can use it at once.
 */
export function register({ app, verify, unauthorized, problem, changed }, routes) {
  for (const [method, path, handler] of routes) {
    app.route({
      method, url: '/api/gateway' + path, bodyLimit: 131072,
      // Before the body is read: a caller without the role never gets past the headers.
      onRequest: async (req, reply) => {
        const caller = await verify(req);
        if (!caller) return unauthorized(req, reply);
        const { sub, preferred_username: username, azp } = caller.claims;
        const name = String(username || azp || '').slice(0, 200);
        if (!caller.roles.includes(ADMIN_ROLE)) {
          req.log.warn({ sub, name, requestId: req.id }, 'gateway management refused');
          return problem(reply, 403, 'Forbidden', 'Managing the gateway needs the role ' + ADMIN_ROLE + '.', req.id);
        }
        req.who = { actor: String(sub || azp || 'unknown') + (name ? ' (' + name + ')' : ''), requestId: req.id };
      },
      handler: async (req, reply) => {
        try {
          const result = await handler(req, req.who, reply);
          if (method !== 'GET') await changed();
          return reply.send(result);
        } catch (err) {
          const a = answer(err);
          if (!a) throw err;
          if (a.status === 503) {
            req.log.error({ err: String(err.cause?.message || err.message), requestId: req.id }, 'gateway management');
            reply.header('retry-after', '5');
          }
          return reply.code(a.status).type('application/problem+json').send(Object.assign({ type: 'about:blank', title: TITLES[a.status], status: a.status, detail: a.detail, requestId: req.id }, a.errors ? { errors: a.errors } : {}));
        }
      },
    });
  }
}
`;
