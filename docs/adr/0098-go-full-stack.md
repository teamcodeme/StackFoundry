# ADR 0098: Full-stack projects with a Go service

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0018](0018-fullstack-angular.md), [0063](0063-backend-conformance.md), [0078](0078-native-go-backend.md)

## Context

`mode: fullstack` adds an Angular, React or Next.js app to the service. The apps know the service only by its HTTP API, so its language
does not matter to them. They need two things that Go services did not have: the account of the caller (who they are, what they may do,
in which tenants), and, with `auth.mode: jwt`, users that the service keeps itself. No shared test covered either of them.

## Decision

1. **The web apps are the same files for every language.** Only the commands around them differ: how a user is made, how the service starts.
2. **The account and the sign-in follow ADR 0018**: the same routes, answers, cookie, settings and tables (`app_user`, `app_session`).
   A service can change its language and keep its users. Password hashes are `scrypt$cost$block$parallel$salt$key` in every language.
3. **The sign-in exists only where the service keeps the users**: full-stack with `auth.mode: jwt`. With Keycloak or another provider
   the routes, the command and the settings are absent.
4. **Operators use the program itself**: `api users create|password|disable|enable`. The password comes from
   `STACKFOUNDRY_USER_PASSWORD` or a pipe, never from the arguments, where other users of the machine could read it. It is refused at a
   terminal, which would show it.
5. **Few passwords are checked at once** (4, each takes 32 MB). The others wait, and a caller who gives up leaves the queue.
6. **Two new conformance suites**, `account` and `identity`, run for every language, and `limits` now covers sign-in attempts.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | Guessing a password | A lock after repeated failures, a limit for each client, at least 12 characters with 5 different ones, scrypt with the costs that OWASP recommends |
| Spoofing | A copied refresh token | Each works once. When one comes back, the whole session ends for both sides |
| Tampering | Another website makes the browser go on or sign out | The cookie is `SameSite=Strict`, and refresh and logout need a header that a form cannot send |
| Repudiation | Nobody knows who signed in | Sign-ins, refusals with their reason and reused tokens are in the audit trail |
| Information disclosure | The answer tells which users exist | One answer for every refusal, and a hash is made for unknown names too |
| Information disclosure | A copy of the database gives access | It holds hashes of passwords and refresh tokens only. The access token is never stored; scripts cannot read the cookie |
| Denial of service | Many sign-ins use up the memory | Decision 5, the limit for each client, and at most 256 characters |
| Elevation of privilege | The app shows more than the user may do | The account only helps to leave buttons out. The API decides on every request |

## Disaster recovery

No store is added. Users and sessions are tables of the service, in its encrypted backups, and the recovery drill of `go-fullstack-store`
runs on them. After a restore, sessions that began later are gone and those users sign in again.

## Changes for every language

- A username with a NUL character gave 500 in NestJS services. It is 401, as for every other wrong name.
- The contract names the answer 403 of `GET /api/account` for a caller who is not a member of the chosen tenant.
- The CI workflow of a Go project with Keycloak called `test:keycloak`, which only NestJS projects have.

## Not covered

- As in NestJS: people cannot register or reset a password themselves. That is what `auth.mode: keycloak` is for.
- CI runs the browser tests with Angular. React and Next.js are the same files as with NestJS, whose browser tests run in CI; with a Go
  service both were run by hand for this decision.
- A run of a Go service against a real Keycloak server.

## Testing

The fixture `go-fullstack-store` has the schema of `fullstack-store`. CI runs its unit tests with the race detector, every conformance suite,
the browser tests against the real web container with its strict CSP, the recovery drills, and a schema change.
