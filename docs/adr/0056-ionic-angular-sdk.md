# ADR 0056: Angular SDK for Ionic apps

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: `generate-angular-sdk` and Ionic clients)

## Context

go-duck generates an Angular SDK that Ionic apps use. StackFoundry already generates a typed, framework-free SDK in
`packages/contracts/src/sdk/` (ADR 0019), but an Ionic (Capacitor) app could not use the API as generated:

- The app runs in a webview at `capacitor://localhost` (iOS) or `https://localhost` (Android), never on the API's
  origin. The CORS allow-list only took `http(s)` URLs, and the API refused any other origin at start-up.
- Built-in sign-in keeps the refresh token in an HttpOnly cookie for the API's own site. A webview on another origin
  never sends it, so the app would be signed out every time the access token expires.
- Angular apps expect injectable services and Observables, not a client they construct themselves.

## Decision

`mobile: { framework: ionic }` (default off) generates `packages/sdk-angular/` and opens the API to the app.

- **Angular SDK package.** `@<project>/sdk-angular` depends on `@<project>/contracts` and has `@angular/core` and
  `rxjs` as peers. `provideStackFoundry({ baseUrl, accessToken, refresh, onUnauthorized, headers })` registers the
  contracts `ApiClient`, the SDK and an Observable version of it. `injectSdk()` gives Promise results;
  `injectApi()` gives cold Observables (nothing is sent before subscribe, each subscription sends its own request).
  The package adds no HTTP code: paths, ids, paging and errors still go through `ApiClient`.
- **Explicit https origin.** `baseUrl` is required and must be an https origin with no path, user info, query or
  fragment. `http://` works only with `allowHttpForDevelopment: true`, for a dev server on the local network.
- **Sign-in is OIDC with PKCE.** `mobile` is refused unless `auth.mode` is `keycloak` or `oidc`. The app signs in
  in the system browser (RFC 8252), keeps tokens in native secure storage, and hands the access token to the SDK
  through `accessToken()` and `refresh()`. The SDK only sends the token to `baseUrl`'s `/api` paths.
- **App origins in CORS.** The model adds `capacitor://localhost` and `https://localhost` to `security.corsOrigins`.
  At start-up the API accepts `capacitor://localhost` as the one non-http origin; every other `CORS_ORIGINS` entry
  must still be https (http outside production). CORS keeps `credentials: false`, so no cookie is ever sent
  cross-origin. Because the origins are part of the security snapshot, turning `mobile` on in an existing project
  shows them in the plan's security diff and needs approval.
- **Checks.** The root `build` runs `npm run typecheck -w packages/sdk-angular`, so the generated CI typechecks the
  package against the contracts on every change. `tenant-store` uses `mobile` and runs in the generated-app job.
- **Refused for now** in gateway topologies (CORS lives at the gateway there).

## Security (STRIDE)

| Threat | Control |
|---|---|
| Spoofing: another app claims the Capacitor origin | Origins are not authentication. Every request still needs a valid OIDC access token with the right audience and roles. |
| Tampering: token sent to a foreign host | `ApiClient` only builds `/api` paths on the configured origin; `baseUrl` must be https and origin-only. |
| Repudiation | Same audit log as the web app: the token subject is recorded on every write. |
| Information disclosure: cookies cross-origin | CORS `credentials: false`; built-in cookie sign-in is refused for mobile. |
| Denial of service | Same per-IP and per-user rate limits as every other caller. |
| Elevation of privilege | Same RBAC, row and field policies; the SDK has no admin bypass. |

## Disaster recovery

The package is generated code with no state. Recovery is regeneration from the schema and config; the API's own
backups, restore scripts and drills cover the data the app reads and writes.

## Consequences

- Ionic and other Angular apps get a typed client with one line of setup, and the API works from a phone without
  opening CORS to wildcards.
- A generated Ionic app (screens) is not part of this ADR; the generated Angular web app stays the reference UI.
- React Native or Flutter clients can use the OpenAPI contract; they are not generated.
