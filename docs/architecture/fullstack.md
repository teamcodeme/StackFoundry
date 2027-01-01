# Full-stack mode (P4)

`mode: fullstack` generates the NestJS API and a web app from one model: the native Angular app, the native React
(Vite) app or the native Next.js app. Decisions: [ADR 0018](../adr/0018-fullstack-angular.md) (Angular, sign-in,
browser security), [ADR 0019](../adr/0019-react-and-typed-sdk.md) (React, typed SDK) and
[ADR 0020](../adr/0020-nextjs.md) (Next.js).

```yaml
mode: fullstack
frontend:
  framework: angular  # or react, nextjs
  provider: native
auth:
  mode: jwt          # built-in sign-in; keycloak or oidc use the identity provider's login (PKCE)
tenancy:
  mode: shared       # optional: tenant switcher, X-Tenant-ID, row-level security
```

## What is generated

| Path | Ownership | What |
| --- | --- | --- |
| `apps/api/src/account/` | generated | `GET /api/account` (roles, permissions), `GET /api/account/tenants` |
| `apps/api/src/identity/` | generated | built-in sign-in (`jwt` only): login, refresh rotation, logout, user CLI |
| `apps/web/angular.json`, `package.json`, `src/index.html`, `src/app/app.routes.ts` | shared | merged on regeneration (3-way, zones) |
| `apps/web/src/app/core/` | generated | runtime config, auth service, interceptor, guard, `*sfCan`, account, tenancy |
| `apps/web/src/app/layout/`, `pages/`, `shared/base`, `shared/ui` | generated | shell, navigation, list query, confirm dialog |
| `apps/web/src/app/features/<domain>/entities/<entity>/` | generated | CRUDForge structure: models, services, validators, mappers, constants, routing, components, testing |
| `.../<entity>/custom/<entity>-extensions.ts`, `src/main.ts`, `src/app/app.ts`, `app.config.ts`, `styles.scss` | custom | yours, scaffolded once |
| `apps/web/Dockerfile.generated`, `apps/web/nginx/` | generated | nginx-unprivileged, CSP with nonce, security headers, `/api` proxy, runtime config |
| `tests/generated/e2e/` | generated | Playwright tests against the running stack |

## React (Vite)

`framework: react` keeps the API, nginx container, security model and E2E suite, and changes `apps/web/`:

| Path | Ownership | What |
| --- | --- | --- |
| `index.html`, `src/app/routes.tsx` | shared | merged on regeneration (zones for head, imports and custom routes) |
| `vite.config.generated.ts`, `tsconfig.generated.json` | generated | Vite 8 + React plugin, CSP nonce on tags, `/api` dev proxy, Vitest |
| `vite.config.ts`, `tsconfig.json`, `src/main.tsx`, `src/app/app.tsx`, `src/styles.css` | custom | yours, scaffolded once |
| `src/core/` | generated | runtime config, SDK binding (`api.generated.ts`), auth client, `requireAuth` loader, `<Can>`, account, tenancy |
| `src/layout/`, `src/pages/`, `src/shared/` | generated | shell, navigation, list query, field, pager, confirm dialog |
| `src/features/<domain>/entities/<entity>/` | generated | same structure as Angular, `.tsx` components, `hooks/use-<entity>` |

## Next.js

`framework: nextjs` uses the React screens on the App Router and serves them with the standalone Next.js server
instead of nginx. Only these parts differ from React:

| Path | Ownership | What |
| --- | --- | --- |
| `next.config.generated.ts`, `tsconfig.generated.json`, `vitest.config.generated.ts` | generated | standalone output, security headers, webpack, unit tests |
| `next.config.ts`, `tsconfig.json`, `src/app/layout.tsx`, `src/styles.css` | custom | yours, scaffolded once |
| `src/proxy.ts`, `src/app/**/page.tsx`, `route.ts`, `(app)/layout.tsx`, `error.tsx`, `not-found.tsx` | shared | thin route files, merged on regeneration |
| `src/core/security/proxy.generated.ts` | generated | per-request CSP nonce, `/api` forwarding to `API_UPSTREAM` |
| `src/core/auth/auth-gate.generated.tsx`, `src/core/config/start-gate.generated.tsx` | generated | sign-in check, runtime config before the app renders |
| `src/core/navigation/router.generated.tsx` | generated | the router API the screens use, on `next/navigation` |
| `src/views/` | generated | start, not-found and error screens (`src/pages/` is reserved by Next.js) |

`npm run start:web` runs `next dev` on :4200; the proxy forwards `/api` to `API_UPSTREAM` (default
`http://127.0.0.1:3000`). The container runs on :8080 as the `node` user.

## Typed API SDK

Every project (API-only too) gets `packages/contracts/src/sdk/`: an `ApiClient` on `fetch` and one client per
entity, built from the same contracts as the API. The React app uses it; any other TypeScript caller can too:

```ts
import { ApiClient, createSdk } from '@react-store/contracts';
const sdk = createSdk(new ApiClient({ accessToken: () => token }));
const page = await sdk.products.list({ page: 0, size: 20, sort: 'name,asc', filters: { 'name.contains': 'lamp' } });
```

It only calls `/api/...` paths, URL-encodes ids, clamps page sizes, raises `ApiError` with the problem+json body,
and refreshes once on a 401.

## Run it

```bash
npm install && npm run build
npm run migration:run
STACKFOUNDRY_USER_PASSWORD='a long passphrase' npm run user:create -w apps/api -- alice ROLE_ADMIN
# with a Go service, instead of the line above:
STACKFOUNDRY_USER_PASSWORD='a long passphrase' apps/api/bin/api users create alice ROLE_ADMIN
npm start                 # API on :3000
npm run start:web         # Angular or Vite dev server on :4200, /api proxied to :3000
docker compose -f infrastructure/docker/compose.generated.yaml up -d   # or everything in containers, web on :8080
```

With shared tenancy a user works only in tenants they are a member of; add memberships with the platform API
(`PUT /api/platform/tenants/{id}/members/{subject}`, platform role).

## Security model in the browser

- Access tokens in memory only, sent only to this origin's `/api`; the refresh token is an `HttpOnly`, `Secure`,
  `SameSite=Strict` cookie scoped to `/api/auth`, rotated on every use, with reuse detection.
- `*sfCan` and route guards only hide what the API would refuse; the API authorises every request.
- nginx sends a strict CSP (per-request nonce, Trusted Types, no inline scripts, no framing) and the usual headers on
  every response. The E2E suite fails on any CSP violation during real use.
- Labels come from model names, never from free-text docs, so nothing user-written reaches Angular templates.

## Tests

- `npm run test:web`: Vitest unit tests (Angular: interceptor origin checks; React: navigation and return URLs; both: list query, form validators and mappers).
- `npm run test:e2e`: Playwright against a running stack. Environment: `E2E_BASE_URL` (default
  `http://localhost:8080`), `E2E_USERNAME`/`E2E_PASSWORD`, and for shared tenancy with built-in sign-in
  `E2E_ADMIN_USERNAME`/`E2E_ADMIN_PASSWORD` (platform role) so the setup can create the `e2e` tenant membership.
  Set `E2E_EXPECT_HEADERS=false` against a dev server. Raise `RATE_LIMIT_LOGIN_PER_MINUTE` for the API under test.
