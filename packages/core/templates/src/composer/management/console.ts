import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/console.generated.mjs: serves the admin screen (ADR 0062). */
export const consoleModule = (): string => GENERATED_JS + String.raw`// The admin screen (ADR 0062) below /gateway/: static files without secrets. What it shows and changes goes through
// /api/gateway with the token of the person who signed in.
import { readFileSync, readdirSync } from 'node:fs';

const FOLDER = new URL('../console/', import.meta.url);
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', mjs: 'text/javascript; charset=utf-8' };

export function serveConsole(app, { issuer, consoleClientId, discovery }) {
  // Own scripts and styles only, calls to this origin and Keycloak only, no HTML from strings, never in a frame.
  const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' " + new URL(issuer).origin + "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
  const send = (reply, type, content) => reply.headers({ 'content-type': type, 'content-security-policy': policy, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' }).send(content);
  for (const name of readdirSync(FOLDER).filter(n => /^[a-z]+\.generated\.(html|css|mjs)$/.test(n))) {
    const content = readFileSync(new URL(name, FOLDER));
    app.get('/gateway/' + (name === 'index.generated.html' ? '' : name), (_req, reply) => send(reply, TYPES[name.split('.').pop()], content));
  }
  app.get('/gateway/config.json', (_req, reply) => send(reply, 'application/json; charset=utf-8', { issuer, clientId: consoleClientId, discovery }));
}
`;
