# @teamcodeme/stackfoundry-generator-react

Native React web apps for full-stack projects (P4): React 19 in the CRUDForge feature structure, on the typed SDK that
`packages/contracts` exports. Two targets share the same screens.

- `renderReactApp(model)`: Vite and React Router, served by nginx ([ADR 0019](../../../docs/adr/0019-react-and-typed-sdk.md)).
- `renderNextApp(model)`: the Next.js App Router on its standalone Node server ([ADR 0020](../../../docs/adr/0020-nextjs.md)).
  Only the router adapter (`core/navigation/router.generated.tsx`), the route files in `src/app/`, the request proxy
  (CSP nonce, `/api`) and the container differ.

Both render `apps/web/` and `tests/generated/e2e/`. Every path is checked against the layout planners, which also set
its ownership (generated, shared, custom). `src/catalog.ts` pins every package the generated app may import; an
import that is not in the catalog fails generation.

The Playwright E2E suite is shared with the Angular generator, so every target is held to the same security checks.
