# Full-stack mode (P4)

`mode: fullstack` generates the NestJS API and a web app from one model. This page covers the native Angular app;
React and Next.js follow. Decisions: [ADR 0018](../adr/0018-fullstack-angular.md).

```yaml
mode: fullstack
frontend:
  framework: angular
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

## Run it

```bash
npm install && npm run build
npm run migration:run
STACKFOUNDRY_USER_PASSWORD='a long passphrase' npm run user:create -w apps/api -- alice ROLE_ADMIN
npm start                 # API on :3000
npm run start:web         # Angular dev server on :4200, /api proxied to :3000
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

- `npm run test:web`: Vitest unit tests (interceptor origin checks, list query, form validators and mappers).
- `npm run test:e2e`: Playwright against a running stack. Environment: `E2E_BASE_URL` (default
  `http://localhost:8080`), `E2E_USERNAME`/`E2E_PASSWORD`, and for shared tenancy with built-in sign-in
  `E2E_ADMIN_USERNAME`/`E2E_ADMIN_PASSWORD` (platform role) so the setup can create the `e2e` tenant membership.
  Set `E2E_EXPECT_HEADERS=false` against `ng serve`. Raise `RATE_LIMIT_LOGIN_PER_MINUTE` for the API under test.
