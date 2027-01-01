# ADR 0114: Questions in plain language in the Java backend

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0076](0076-questions-in-plain-language.md), [0091](0091-go-questions-in-plain-language.md), [0100](0100-native-java-backend.md)

## Context

With `ai.provider`, `POST /api/ask` answers a question such as "How many orders were placed last month?". A model chooses one read of the
REST API, and the service runs it as the caller. NestJS and Go services have this; Java services refused the setting.

## Decision

1. **The contract is that of ADR 0076 and 0091**: the route, the permission `ask:query`, the `AI_*` settings, both providers, one
   correction, and the limits per caller, process and question. The instructions for the model are the same text, from the same file.
2. **A plan runs through the functions of the REST routes.** `Catalogue` is the small part of `Records` that questions see: the entities
   that the caller may read, a list and a report. Tenants, owners, field policies, drafts, access rules and the cache hold without a
   second copy.
3. **Each provider is a package of its own**, and only the chosen one is in the project. `ask.claude` uses the official SDK of Anthropic;
   `ask.chat` needs nothing but the HTTP client of Java. A project without questions has neither the code nor the library.
4. **The SDK gets nothing from the environment and tells nothing to it.** Its client is built from the `AI_*` settings alone, and its
   tracing is off. An interceptor stops reading an answer at 256 KB, and redirects are refused.
5. **One time limit for the whole question.** Both tries share `AI_TIMEOUT_MS`. Each runs on a thread of its own, so a provider that
   sends its answer byte by byte can't hold the request longer.
6. **Errors of a provider become a status or one word.** The errors of the SDK can quote what was sent, so they are never logged.

## Security (STRIDE)

The controls of ADR 0091 hold. What is special to Java:

| Threat | Risk | Control |
|---|---|---|
| Elevation of privilege | The question talks the model into reading more | The plan is checked and run as the caller; the model has no rights |
| Tampering | The answer creates Java objects | It is read as a JSON tree with exact names and types, never bound to classes |
| Information disclosure | The SDK finds a key or address meant for another tool | `fromEnv()` is never called; only the `AI_*` settings count |
| Information disclosure | The provider sends the request elsewhere, with the key | Redirects are refused in both clients, and a test holds each |
| Information disclosure | Exceptions carry the question into the log | Only errors that we wrote are logged with their text; of others, the name of the class |
| Denial of service | Slow providers or endless answers | One time limit for both tries, 256 KB per answer, and a limit on questions at the same time |
| Denial of service | One caller uses up the money | `AI_REQUESTS_PER_MINUTE`, shared by all replicas where there is a cache |

## Disaster recovery

Nothing is stored, so there is nothing to back up.

## Not covered

- As in ADR 0076: one request answers a question, and how well a real model understands questions was not measured: no provider key
  was available.
- The SDK for Java sends the key as `Authorization: Bearer`, where those for Node.js and Go send `X-Api-Key`. A proxy between
  the service and the provider has to pass both.
- MongoDB records, which Java services do not have yet.

## Testing

The runtime tests plans, prompts, limits, logs and both clients against a stand-in server. The `ask` suite runs in CI on `java-store`
(Claude API) and `java-tenant-store` (chat completions).
