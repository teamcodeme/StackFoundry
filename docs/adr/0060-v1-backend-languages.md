# ADR 0060: Backend languages for v1.0

- Status: Accepted (Diya chose "NestJS, Go, Java, Python", 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Supersedes: the target list of [ADR 0007](0007-polyglot-backend-targets.md). Its other rules stay (one IR, explicit
  tuples, no silent downgrade, one backend per project).

## Decision

1. StackFoundry v1.0 supports four backend languages: **NestJS** (built), then **Go**, **Java** (Spring Boot) and
   **Python** (FastAPI), built in that order.
2. Each one is a native generator. It has to pass the same API contract, security and disaster recovery suites as the
   NestJS output before it counts as supported.
3. go-duck and JHipster stay references for features. Their adapters are optional and not on the way to v1.0.
4. **.NET** is the first candidate after v1.0.
5. **PHP** is not part of v1.0. The planned `php`/`laravel`/`native` profile never generated anything, so it is removed
   from the config schema and the capability registry instead of staying as a promise.

## Consequences

- A config with `language: php` is now refused as an unknown combination; before, it was refused as planned.
- The gateway, the realm, Compose and Helm output stay independent of a service's language, so a topology can mix them
  once the other generators exist.

The comparison and its sources: https://claude.ai/artifact/PFHZmeHhv7XfSRtmD65Zez
