# ADR 0076: Questions in plain language

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0063](0063-backend-conformance.md), [ADR 0069](0069-record-tools.md), [ADR 0070](0070-reports-and-bulk-changes.md)

## Context

go-duck has `POST /ask`: a language model turns a question into SQL, and the service runs that SQL in a read-only
transaction. Read-only is not enough. SQL written by a model does not know who asks: it can read another person's rows, a
hidden field or a table that no API shows. It can also be slow in ways nobody planned for.

The API already has lists, aggregates, trends and pivot tables, with permissions, tenants, row owners and field rules on each.
Most business questions fit one of them.

## Decision

1. **The model chooses a request, not SQL.** `ai.provider` adds `POST /api/ask {question, timeZone}`. The model answers with a
   plan: a resource, one of list, aggregate, trends or pivot, and its parameters. The plan runs through the same parsers and
   services as the request over HTTP, as the caller.
2. **The answer shows its work.** It has the result, the request that gives the same result without a model, and one sentence
   on how the question was understood, so that a wrong reading can be seen.
3. **Only names go to the provider**: the question, and the resources and fields that this caller may read. No record is ever
   sent, also not the result. A person can still type personal data into a question, so the log never holds the question.
4. **A condition on another record** ("orders of Silva") is a second list, whose ids become a filter. At most 100 records may
   match. More is an error: part of them would give a wrong number that looks right.
5. **One correction.** When the API refuses a plan, the model gets the plan and the error once more. After that the answer is 422.
6. **Two providers.** `anthropic` uses the Claude API with its official SDK. `openai-compatible` uses any server with the OpenAI
   chat completions API and JSON schemas, such as OpenAI, vLLM or Ollama on your own machine. Only the code of the chosen one is
   generated.
7. **It costs money and time, so it is bounded**: 10 questions per caller and minute, 4 at a time in each process, 25 seconds for a
   question. No database connection is held while the model thinks.
8. **It is optional at run time too.** Without a key the application runs, and the route answers 503.

The default model is `claude-opus-5-6`, set with `AI_MODEL`. Anthropic keeps requests to this model for 30 days; an organization with
zero data retention has to use `claude-opus-5-5`. When a safety check of the model declines by mistake, the provider asks a substitute model in the same call.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Elevation of privilege | The question, or a text in it, talks the model into reading more | The model has no rights. Its plan is checked and run as the caller, like a request the caller typed |
| Tampering | The model answers with something else than a plan | Strict reading; unknown resources, fields, operators and actions are refused. Nothing it writes becomes SQL or code |
| Information disclosure | The provider learns records | Records and results are never sent |
| Information disclosure | The model names a hidden field or a closed resource | They are left out of what it reads, and refused in a plan |
| Information disclosure | The key leaks | Only from the environment, sent only to the configured host, redirects refused, never logged or answered |
| Spoofing | `AI_BASE_URL` points at a server without TLS | Refused in production, unless the private network is named as an exemption |
| Denial of service | Questions use up money, sockets or memory | Limits per caller and process, a time limit, and a limit on the size of an answer |
| Repudiation | Nobody knows what a question cost | Model, tokens and time of each call are logged |

## Disaster recovery

No new store.

## Limits

- One request answers a question. "Compare March with April" works when one report shows both; a calculation over two reports does not.
- MongoDB records cannot be asked about yet: they have no trends and pivot tables.
- A model can misread a question. That is why the answer names the request.
- How well a real model understands the questions was not measured: no provider key was available while this was built.

## Testing

A stand-in server takes the place of the provider in the tests of three generated applications: what is sent, that results are
those of the API, that hidden fields and closed resources stay out, 20 kinds of wrong plans, provider failures, the time limit
and the limit on questions at the same time.

Since [ADR 0091](0091-go-questions-in-plain-language.md) the `ask` suite holds every language to this contract, and Go services have the feature.
