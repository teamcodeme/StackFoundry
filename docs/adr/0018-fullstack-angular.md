# ADR 0018 — Full-stack mode with a native Angular app, built-in sign-in and browser security (Phase 4, part 1)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0004, 0005, 0008, 0013, 0014, 0016 and 0017.

## Context
Phases 2 and 3 generate and evolve a hardened NestJS API. Phase 4 adds the frontends (Angular, React, Next.js),
end-to-end authentication and multi-tenancy across the stack. The API already verifies JWT and OIDC/Keycloak tokens
and isolates tenants with PostgreSQL row-level security (ADR 0016), but in `auth.mode: jwt` it only verified tokens
someone else issued: a full-stack app had nobody to sign users in. Browser apps also bring their own risks: token
theft through XSS, open redirects, clickjacking, tokens sent to the wrong origin, and CSP that teams disable when
it gets in the way.

## Decision
1. **Full-stack mode** (`mode: fullstack`, `frontend: { framework: angular, provider: native }`). The NestJS model
   gains `frontend` and `identity`; the API adds `GET /api/account` (caller, roles and effective permissions in the
   selected tenant) and, with shared tenancy, `GET /api/account/tenants`. A separate package,
   `@teamcodeme/stackfoundry-generator-angular`, renders `apps/web/` and `tests/generated/e2e/` from the same model,
   so API, contracts and UI cannot drift. Every path is checked against the layout planners (ADR 0014); the NestJS
   renderer checks everything else.
2. **CRUDForge feature structure, native code.** Entities live in
   `src/app/features/<domain>/entities/<entity>/{models,services,validators,mappers,constants,routing,components,custom,testing}`
   with `presentation/{list,detail,card}`, `forms/{form,form-page}` and `interaction/{actions,filter}` components
   (ts/html/scss each). Angular 22: standalone, zoneless, signals, OnPush, Angular Material, typed reactive forms.
   The published CRUDForge CLI (`@team-codeme/crud-forge`) targets JHipster API conventions (numeric ids, array
   responses with `X-Total-Count`, PUT updates); wiring it as a provider needs an adapter and comes in a follow-up PR.
   Until then `provider: crudforge` is a clear generation error.
3. **Built-in sign-in for `jwt`.** Users in `app_user` (scrypt N=2^15, generic errors, constant-time checks against
   a dummy hash, lockout after 5 failures for 15 minutes, login rate limit), sessions in `app_session`. Access tokens
   are HS256 (`JWT_SECRET`), 10 minutes by default; refresh tokens rotate on every use, live only in an `HttpOnly;
   Secure; SameSite=Strict` cookie scoped to `/api/auth`, need a CSRF header, end after `AUTH_SESSION_HOURS`, and a
   reused refresh token revokes its whole session family (audited). The revocation runs after the refused
   transaction so it is not rolled back. `npm run user:create -w apps/api` manages users.
4. **OIDC/Keycloak in the browser** uses the authorization code flow with PKCE (`oidc-client-ts`), an in-memory user
   store and session-scoped state only. Issuer and client id come from `/runtime-config.json`, written by the web
   container from `WEB_OIDC_*` at start.
5. **Token handling.** Access tokens are kept in memory only; the interceptor adds them (and the selected tenant
   header) only to same-origin `/api` requests. A 401 triggers one shared refresh and retry. Return URLs are
   validated (same-origin paths only).
6. **Serving.** `nginx-unprivileged` (uid 101, read-only root, only `/tmp` writable) serves the build and proxies
   `/api` on the same origin. Every response carries the security headers; the CSP allows scripts and styles only from
   the origin or with a per-request nonce (`$request_id`, substituted into `ngCspNonce`), enforces Trusted Types for
   Angular, and forbids framing, plugins and other origins (except the OIDC issuer for `connect-src`/`form-action`).
   Critical CSS inlining is off and the build uses subresource integrity.
7. **Tenancy in the UI.** The app lists the caller's tenants, remembers the choice for the browser session, sends it
   in `X-Tenant-ID` and reloads permissions; the API still decides everything (RLS + membership roles).
8. **Tests.** Generated web unit tests (Vitest) and Playwright E2E tests against the running stack: sign-in/out,
   token storage, cookie flags, generic login errors, open-redirect protection, CSP violations during real use,
   security headers and nonce freshness, every entity list, and a create/show/delete round trip. The repository CI
   generates `fullstack-store` and runs all of them against the real nginx container and PostgreSQL 17; the
   capability registry marks `native-angular` verified because of that job.

## Consequences
- React (with a typed SDK from the contracts) and Next.js, and the CRUDForge adapter, follow as separate P4 PRs on
  the same model and E2E suite.
- Full-stack `jwt` projects need `JWT_SECRET`; `JWT_JWKS_URL` is for API-only projects that trust another issuer.
- The CSP is strict by default. Adding third-party scripts, fonts or analytics means changing
  `apps/web/nginx/runtime-config.generated.sh` deliberately (and accepting the reduced security).
