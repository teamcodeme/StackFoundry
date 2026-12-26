# ADR 0051: gRPC-Web for browsers

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: gRPC-Web)

## Context

The read-only gRPC API (ADR 0037, health in ADR 0046) listens on its own HTTP/2 port. Browsers cannot speak
gRPC directly: they cannot read HTTP/2 trailers or control framing. go-duck serves gRPC-Web so a web client can
use the same contract. The usual answer is an Envoy sidecar that translates gRPC-Web to gRPC, which adds a
process, a port and a second place to configure CORS, TLS and limits.

## Decision

When `api.grpc` is on, the API can also answer gRPC-Web itself, on the HTTP port:

```
POST /api/grpc-web/<package>.<Service>/<Method>
content-type: application/grpc-web+proto | application/grpc-web | application/grpc-web-text(+proto)
```

- **Off by default.** `GRPC_WEB_ENABLED=true` turns it on. Without it the route does not exist (404). It does
  not need `GRPC_ENABLED`; the HTTP/2 listener and gRPC-Web are switched separately.
- **Same handlers.** Each call runs the listener's own handler: per-peer rate limit, bearer token from the
  `authorization` header, the tenant header (shared tenancy) with the same membership check, `<entity>:read`,
  field policies, and the same status mapping. The only metadata copied from HTTP headers is `authorization`,
  `x-request-id` and the tenant header. `grpc.health.v1.Health/Check` is served too, without a token.
- **Unary only, one frame.** The request body must be exactly one uncompressed message frame (flag 0,
  4-byte length). Compressed or extra frames, bad base64 and undecodable messages answer `INVALID_ARGUMENT`;
  unknown methods `UNIMPLEMENTED`. Bodies over 64 KiB are refused (413), like the listener's
  `grpc.max_receive_message_length`.
- **Response.** HTTP 200 with a message frame (on success) and a trailer frame carrying `grpc-status` and a
  percent-encoded `grpc-message`. The `-text` variants are base64 both ways. Errors never echo the input.
- **Browser access.** It is an ordinary route under `/api`, so the security headers, request ids, no-store
  caching, TLS and `CORS_ORIGINS` allow-list are the REST ones. CORS also allows the `x-grpc-web` and
  `x-user-agent` request headers that gRPC-Web clients send. Nothing is readable cross-origin unless the origin
  is allow-listed.

## Consequences

- A browser client generated from `packages/contracts/proto` (for example with `protoc-gen-grpc-web` or
  Connect-ES in gRPC-Web mode) works against the API URL with `/api/grpc-web` as its base.
- No Envoy sidecar to run or harden.
- Not covered: server streaming over gRPC-Web, routing `/api/grpc-web` through the microservice gateway
  (each service has its own package and service name, so the gateway would route by service name), and
  generating the browser client itself.

## Security (STRIDE)

| Threat | Control |
| --- | --- |
| Spoofing | Same token verifier as REST and gRPC; no cookies, so no CSRF; peer address from the trusted-proxy rules |
| Tampering | Strict framing check; protobuf decode errors refused; read-only methods |
| Repudiation | Denials go to the audit log with `transport: grpc`; request id per call |
| Information disclosure | Same permissions, tenant scope and field policies as the listener; generic error text |
| Denial of service | Off by default; 64 KiB body limit; per-peer rate limit of the gRPC handlers |
| Elevation of privilege | No new roles or bypasses: the handler is the listener's own |

## Disaster recovery

No new state: gRPC-Web reads the same database through the same services, so the existing backups, restore
scripts and drills cover it.
