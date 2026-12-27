# ADR 0062: Admin screen of the managed gateway

- Status: Accepted (Diya asked for one gateway that people manage while it runs, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0059](0059-managed-gateway.md), [ADR 0061](0061-gateway-plans-versions-usage.md)

## Context

The gateway can be managed through `/api/gateway`, but the people who manage APIs do not write JSON. They need a screen to
copy or combine APIs, open and close them, and give clients access.

## Decision

1. **Static files served by the composer below `/gateway/`.** Plain JavaScript modules, one stylesheet, no framework and no
   build step, like the composer itself. Nothing is added to the supply chain, and the image does not change.
   - Considered: Angular or React, as in the generated front ends. It would add a build and its dependencies to a gateway
     that may serve projects with another front end or none.
   - Considered: a part of the generated front end. An API-only project would then have no screen.
2. **It has no rights of its own.** Every call goes to `/api/gateway` with the token of the person who signed in. What the
   screen can do, the API checks.
3. **Sign-in with Keycloak** through the public client `gateway-console`: authorization code flow with PKCE (S256). Tokens
   stay in the memory of the page. A reload asks Keycloak again, which answers without a form while its session lasts.
   The client may put only one role in a token: `gateway:admin`, and only for people who have it.
4. **A form for combined APIs that never loses anything.** A definition is shown as a form only if the form gives back the
   same definition. Any other definition is edited as text.
5. **On by default** with `gateway.management`. `GATEWAY_CONSOLE=false` leaves the routes out. `GATEWAY_PUBLIC_URL`, read
   by Keycloak at import, is the address people use for the gateway.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Someone signs in as another person, or a stolen code is used | PKCE, `state`, one exact redirect address, no password form of our own |
| Tampering | A name or description in the store runs as script | Text is only set as text nodes; Trusted Types and `script-src 'self'` refuse the rest |
| Repudiation | A change without an author | The management API writes the audit log with the person's id |
| Information disclosure | A token leaks through storage, a log or another site | Tokens in memory only, `no-referrer`, calls only to this origin and Keycloak |
| Denial of service | The page is used to load the composer | Served from memory, behind the rate limit of the edge |
| Elevation of privilege | A person without the role uses the screen, or it is put in a frame | The API answers 403; `frame-ancestors 'none'` |

The page is reachable without signing in. It holds no data, only code that is the same in every project.

## Disaster recovery

The screen keeps nothing. The store and the realm are covered by ADR 0059.

## Testing

Generated tests check the policy and that only the screen's own files are served. CI runs the screen in Chromium, through
nginx, signed in on a real Keycloak: copy, combine, plan, client, secret, limit, usage, block, history, reload, a phone-sized
window and a person without the role.
