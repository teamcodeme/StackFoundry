# ADR 0091: Questions in plain language in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0076](0076-questions-in-plain-language.md), [0078](0078-native-go-backend.md)

## Context

With `ai.provider`, `POST /api/ask` answers a question such as "How many orders were placed last month?". A model chooses one read of the
REST API, and the service runs it as the caller. NestJS services have this. Their tests started NestJS in process, so no other
language could be held to them.

## Decision

1. **The contract is that of ADR 0076**: the route, the permission `ask:query`, the `AI_*` settings, both providers, one correction, and
   the limits per caller, process and question.
2. **One text for every language.** The instructions are in `nest/ask/instructions.ts`; a Go service has them as a constant. A test
   compares the two. What the model reads about resources and the form of a plan are the same, in the same order.
3. **A plan runs through the functions of the REST handlers.** `Records.Readable` returns the entities that the caller may read, each
   with its hidden fields, its list and its reports. Tenants, owners, field policies, access rules and the cache hold without
   a second copy.
4. **Each provider is a package of its own**, and only the chosen one is in the program. `ask/claude` uses the official SDK of Anthropic;
   `ask/chat` needs no library. Both share one HTTP client that follows no redirect and reads at most 256 KB.
5. **The SDK gets nothing from the environment and tells nothing to it.** Only the `AI_*` settings count, also when `ANTHROPIC_API_KEY`
   or `ANTHROPIC_BASE_URL` are set for other tools, and its own tracing is off, so that questions stay out of traces.
6. **A route may have a limit of its own** (`PerMinute`), because a question costs money. Where there is a cache, it counts for all
   replicas, like the usual limit.
7. **A shared suite with a stand-in provider** (`ask`), for every language. The runner starts the service with the address of the stand-in,
   which the suite opens.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Elevation of privilege | The question talks the model into reading more | The model has no rights. Its plan is checked and run as the caller |
| Tampering | The model answers with something else than a plan | Strict reading: exact names and types; everything else is refused, and nothing it writes becomes SQL |
| Information disclosure | The provider learns records | Only the question, and names of resources and fields that the caller may see |
| Information disclosure | The provider sends the request elsewhere, with the key | Redirects are refused |
| Information disclosure | The key or the question in logs or traces | Errors of the provider are reduced to a status; the question is never logged; tracing of the SDK is off |
| Spoofing | A key or address meant for another tool is used | The environment of the SDK is ignored |
| Denial of service | Slow providers or endless answers hold the service | One time limit for both tries, 256 KB per answer, and a limit on questions at the same time |
| Denial of service | One caller uses up the money | `AI_REQUESTS_PER_MINUTE`, counted before the token is checked |
| Repudiation | Nobody knows what a question cost | Model, tokens and time of each call are logged |

## Disaster recovery

Nothing is stored, so there is nothing to back up.

## Not covered

- As in ADR 0076: one request answers a question, and how well a real model understands questions was not measured: no provider key
  was available.
- MongoDB records, which Go services do not have yet.

## Testing

The runtime tests plans, prompts, limits, logs and both clients against a stand-in server. The `ask` suite runs in CI on `go-store`
(Claude API), `go-tenant-store` (chat completions), `demo-store`, `tenant-store` and `doc-store` (NestJS). It found one fault in NestJS
services: an answer that is JSON but no message, from a proxy for example, gave 500 instead of 503 with the Claude API.
