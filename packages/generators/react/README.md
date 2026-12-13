# @teamcodeme/stackfoundry-generator-react

Native React web app for full-stack projects (P4, [ADR 0019](../../../docs/adr/0019-fullstack-react.md)): React 19,
Vite and React Router in the CRUDForge feature structure, on the typed SDK that `packages/contracts` exports.

- `renderReactApp(model)` renders `apps/web/` and `tests/generated/e2e/`. Every path is checked against the layout
  planners, which also set its ownership (generated, shared, custom).
- `src/catalog.ts` pins every package the generated app may import. An import that is not in the catalog fails
  generation.

The serving layer (nginx with a strict nonce-based CSP, runtime config) and the Playwright E2E suite are shared with
the Angular generator, so both targets are held to the same security checks.
