# ADR 0075: MessagePack next to JSON

- Status: Accepted (Diya asked for every go-duck feature in StackFoundry, 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0063](0063-backend-conformance.md), [ADR 0074](0074-complete-contract-and-postman.md)

## Context

go-duck answers in MessagePack when the caller asks for it. MessagePack is a binary form of the same data. It helps callers
that pay for bytes or have a fast native decoder: mobile apps, devices, and services in Go or Java.

It is no gain for every caller. Measured on a list of 100 records, the message is 18% smaller than JSON, but JavaScript reads
and writes JSON about four times as fast, because JSON is built into the engine. That is why it is an option and off by default.

## Decision

1. **`api.messagepack: true` adds the format to every route that speaks JSON.** `Accept: application/msgpack` chooses it for
   the answer, `Content-Type: application/msgpack` for the request body. `application/vnd.msgpack`, the registered name, works
   too. JSON stays the default, and quality values (`;q=`) are respected.
2. **One place in the server does it**, below the handlers: validation, permissions, field rules, drafts and the cache see
   the same values as before. No route has code for it.
3. **The same data model as JSON.** Dates are ISO text and binary fields are base64 text, as in JSON. Binary values, extension
   types, keys that are not text, and numbers that JavaScript would round are refused. So a client can change format without
   changing its types, and each backend language can use its usual library.
4. **Problems stay `application/problem+json`**, and exports, files and event streams keep their own format.
5. **Our own codec, about 200 lines, instead of a package.** The usual package gives dates a type of its own, and reserves
   memory for the length that a message claims before the items are there. A strict reader was needed in any case, the SDK
   stays free of dependencies, and the speed is the same.
6. **The SDK has the option `messagePack: true`.** It also still understands JSON answers.
7. **The contract names both media types** for bodies and answers.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Denial of service | A few bytes claim a list of 4 billion items | Nothing is reserved for a claimed length. The body limit applies before reading, nesting ends at 100 |
| Tampering | A key such as `__proto__` changes objects | Refused, as the JSON parser of the server does |
| Tampering | A second value hides behind the first | Exactly one value is accepted |
| Elevation of privilege | Another format gets around validation | The values go through the same validation, tested with an unknown property |
| Information disclosure | A cache gives one caller the format of another | `Vary: Accept` on every JSON or MessagePack answer, and answers are not stored (`no-store`) |

## Disaster recovery

No new store.

## Limits

- gRPC, GraphQL variables with binary data, and messages on NATS or MQTT are unchanged. (A GraphQL request and its answer can
  be MessagePack like any other route.)
- The gateway passes MessagePack through to a service. Its composed APIs and its copies of APIs answer in JSON.

## Testing

Every deployment that turns the option on gets tests for the same data as JSON, the choice of the format, validation, 14 kinds
of malformed messages, and the size limit. The codec was compared with `@msgpack/msgpack` 3.1.3 in both directions on 20,000
random values (identical bytes), and read 300,000 random messages without any error other than its own.
