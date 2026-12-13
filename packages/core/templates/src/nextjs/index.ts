/**
 * Native Next.js templates (P4, ADR 0020): Next.js 16 App Router on a standalone Node server. The screens are the
 * React target's (core, layout, pages, shared, features); these templates add the route files, the request proxy
 * (CSP nonce, /api), the start and auth gates, and the container.
 */
export * from './project/project.js';
export * from './core/core.js';
export * from './app/app.js';
export * from './deploy/deploy.js';
