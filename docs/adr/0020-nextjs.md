# ADR 0020 — Native Next.js app on the React screens (Phase 4, part 3)

Status: proposed, 2026-12-13 (Phase 4). Builds on ADRs 0014, 0017, 0018 and 0019.

## Context
The roadmap lists Next.js as the third P4 frontend. ADR 0019 added a React (Vite) app whose screens, stores and SDK use
are framework-free apart from a few router calls. Next.js brings its own router, server rendering and server, so the
nginx serving layer of the other targets (static files, `sub_filter` for the CSP nonce) does not apply: a nonce in
Next.js has to be set per request, before rendering.

## Decision
1. **Same screens, different router.** The React screens import `Link`, `NavLink`, `useNavigate`, `useParams` and
   `useSearchParams` from `core/navigation/router.generated.tsx`. For Vite it re-exports React Router; for Next.js it
   implements the same API on `next/link` and `next/navigation`. Everything else in `core/`, `layout/`, `shared/` and
   `features/` is byte-for-byte the React target's (a test checks it). `src/pages/` is the Pages Router in Next.js, so
   the start, not-found and error screens live in `src/views/` there.
2. **App Router route files.** `src/app/` holds thin route files: `login`, the signed-in area `(app)/` (layout with an
   auth gate and the shell, start page, error page) and per entity `(app)/<resource>/{page,new/page,[id]/page,
   [id]/edit/page}.tsx`, which render the feature's screens. They have framework-mandated names, so they are `shared`
   (three-way merged); the root `layout.tsx` is `custom`. `planEntityLayout` takes the entity's route segment for them.
3. **Serving.** `next build --webpack` with `output: 'standalone'`; the image runs `node apps/web/server.js` as the
   `node` user on a read-only root file system, telemetry off. `src/proxy.ts` (Next.js 16 proxy) gives every page
   response a fresh 128-bit nonce in the same strict CSP as nginx (Trusted Types enforced; Next.js loads chunks through
   its `nextjs#bundler` policy) and forwards `/api/*` to `API_UPSTREAM`, which must be an http(s) origin. The root
   layout calls `connection()`, so pages render per request and Next.js puts the nonce on its scripts.
   `next.config` sends the other security headers on every response and turns off `X-Powered-By`.
   `/runtime-config.json` and `/healthz` are route handlers; OIDC settings are validated like the nginx script does.
4. **Webpack, not Turbopack.** The contracts package is TypeScript source with Node-style `.js` specifiers. Turbopack
   does not map those to `.ts` in a workspace package; webpack does with `resolve.extensionAlias`. Revisit when
   Turbopack supports it.
5. **Same tests.** The unit tests run on Vitest (`vitest.config.generated.ts`) plus proxy tests; the Playwright suite
   is unchanged except that alerts exclude Next.js's route announcer. CI adds fixture `next-store` to the
   `generated-app` matrix, so `native-nextjs` is verified.
6. **Regeneration.** A shared file that is no longer generated and is still exactly its baseline is deleted (the pages
   of a removed entity); an edited one is kept and reported. Directories a deletion leaves empty are removed.

## Consequences
- Server components and server-side data loading are not used yet: the screens fetch through the SDK in the browser,
  like the other targets, so the token stays in browser memory. Moving reads to the server would need a server-side
  session design and is out of scope here.
- One frontend per project still holds; all three native targets share the API, contracts, SDK and E2E suite.
