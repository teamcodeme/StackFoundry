# ADR 0019 — Native React (Vite) app and a typed API SDK from the contracts (Phase 4, part 2)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0014, 0017 and 0018.

## Context
ADR 0018 added full-stack mode with a native Angular app. The roadmap also promises React + Vite and a typed API SDK
generated from the shared contracts, so that every TypeScript caller (web app, scripts, other services) uses the
same paths, DTOs, filters and error shape as the API. The Angular app has its own HttpClient services; a React app
has no framework HTTP layer, so it is the natural first user of a framework-free SDK. ADR 0018 also left the
CRUDForge provider for later: CRUDForge 1.0.4 turns ids into numbers, which breaks our UUID ids (issue #51, P5).

## Decision
1. **Typed SDK in `packages/contracts/src/sdk/`**, generated for every project (API-only too):
   `client.generated.ts` (an `ApiClient` on `fetch`), one `<entity>.client.generated.ts` per entity under its domain
   (`list`, `get`, `create`, `replace`, `update`, `remove`, typed filters and sorts), and `index.generated.ts`
   (`createSdk`, plus `AccountClient` for full-stack projects and `AuthClient` with built-in sign-in). It has no
   dependencies. Paths must match `/api/...` (no `..`), ids are URL-encoded, list parameters are validated and the
   page size clamped, requests use `credentials: 'same-origin'` and `redirect: 'error'`, errors are `ApiError` with
   the problem+json body. A 401 runs one shared refresh and retries once, then calls `onUnauthorized`.
2. **React app** (`frontend: { framework: react, provider: native }`) rendered by
   `@teamcodeme/stackfoundry-generator-react` from the same model: React 19, React Router 8 data router (loaders do
   the sign-in check), Vite 8, Vitest + jsdom, plain CSS. No UI kit, form or query library: fewer dependencies to
   trust and audit, and every one comes from the version catalog. The entity code follows the same CRUDForge feature
   structure as Angular (`src/features/<domain>/entities/<entity>/{models,services,validators,mappers,constants,
   routing,components,hooks,custom,testing}`), `.tsx` components per role.
3. **Same security model as Angular.** Access token in memory, refresh in the HttpOnly cookie with the CSRF header,
   OIDC/Keycloak via `oidc-client-ts` with PKCE and an in-memory store; only the tenant choice uses
   `sessionStorage`. No `dangerouslySetInnerHTML`; images only from an allowlisted data-URL type. The nginx container
   is shared with Angular; Vite's `html.cspNonce` puts the per-request nonce on every script and style tag, and the
   CSP sets `trusted-types 'none'` (React needs no policy).
4. **Same tests.** The Playwright suite from ADR 0018 is framework-neutral (roles, labels, test ids) and runs
   unchanged; only the Angular nonce attribute check is Angular-only. CI adds fixture `react-store` to the
   `generated-app` matrix (build, web unit tests, browser E2E against nginx + PostgreSQL 17, regeneration with
   renames), so the capability registry marks `native-react` verified.
5. `provider: crudforge` stays a clear generation error pointing at issue #51; `framework: nextjs` is an error until
   its PR lands.

## Consequences
- Next.js can reuse the SDK and most React components; the Angular services can move onto the SDK later without a
  contract change.
- The SDK is part of the contracts package, so contract diffs (ADR 0017) already cover its breaking changes.
