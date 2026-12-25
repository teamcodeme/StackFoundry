# ADR 0043 — Partial failure through the gateway, and the consistency matrix (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Closes the "explicit consistency and partial-failure tests" item of #38.

## Context
Each generated service already tests its own failure modes (broker, cache, search engine down; handler, step or
reference check failing), mostly in isolation with stubs. Nothing showed what a real topology does when one service
is down: nginx answered its default HTML 502 page, and no test proved that the other services stay reachable.

## Decision
1. **Gateway: 503 for an unreachable service.** `error_page 502 504 = @service_unavailable` answers
   `503 application/problem+json` with `Retry-After: 5`. `proxy_intercept_errors` stays off, so errors a service
   returns itself (its own 503s, 4xx) pass through unchanged. Connect timeout stays 5 s.
2. **Generated partial-failure script.** `tests/generated/gateway/partial-failure.generated.sh <service>` runs while
   that service is stopped: its health and resource routes must answer 503 in under 7 s, every other service must
   stay healthy and routed, and the 503 must be problem+json with `Retry-After`.
3. **StackFoundry CI.** The `generated-microservices` job stops each service of micro-store in turn, runs the script,
   restarts the service and reruns the smoke test (recovery without restarting the gateway).
4. **Consistency matrix.** `docs/architecture/consistency.md` lists each cross-component feature, what happens when
   its dependency fails, what stays consistent, and the test that proves it.

## Consequences
Clients of a topology get a machine-readable, retryable error instead of an HTML page, and the isolation between
services is tested. Scaling a service to zero in the kind job is a follow-up.
