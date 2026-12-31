# ADR 0081: gRPC in the Go backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0037](0037-grpc-read-api.md), [0046](0046-service-grpc-and-composition-gateway.md), [0051](0051-grpc-web.md),
  [ADR 0078](0078-native-go-backend.md)

## Context

`api.grpc: true` gives a NestJS service a read-only gRPC API, and browsers the same calls as gRPC-Web. A client must not
notice which language answers it. The rules for tokens, tenants, owners, drafts and hidden fields must hold here as on REST.

## Decision

1. **One contract.** `packages/contracts/proto/api.generated.proto`, with its names and field numbers, comes from the same
   template for every language. The service loads the same description as data, so there is no `protoc` step.
2. **Every gRPC method is a read of the REST API.** The service turns the call into a `GET` that it answers itself, without
   the network, and turns the JSON into the message. Rate limit, token, tenant, permission, row and field rules, audit and
   metrics are those of REST because they are the same code. The price is one JSON conversion for each call.
3. **Three things differ from REST, as in NestJS.** Every method needs a token, also for records that everyone may read. The
   health check needs none. A related record has its text in the field `label`.
4. **Only the token, the request id and the tenant go along** with a call. An id that is no UUID never becomes part of an
   address, so a call cannot reach another route.
5. **gRPC-Web is part of the service**, on the HTTP port, behind the same security headers and CORS rules.
6. **The gRPC packages are in the program only when the project has gRPC**, like the packages of the brokers.
7. **A suite for every language**: `tests/conformance/suites/grpc`. It has a small client of its own, so the suites stay
   without dependencies. NestJS passed it before the Go service was built.

Libraries: `google.golang.org/grpc` and `google.golang.org/protobuf`. Settings are those of ADR 0037 and 0051.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A call without TLS shows its token | In production the port needs a certificate, or an explicit exemption for a private network |
| Spoofing | A caller sends `X-Forwarded-For` to get around the limit | It is not passed on; the address is that of the connection, or for browsers the one that HTTP trusts |
| Tampering | An id such as `../health` changes the address | Anything but a UUID is replaced before the address is made, and refused |
| Repudiation | A refused call leaves no trace | It is in the audit log like a refused REST request, with the request id |
| Information disclosure | A hidden field or a record of another tenant | The message is made from the JSON that REST shows this caller |
| Information disclosure | An error tells about the inside | A server error always says "The service could not answer." |
| Denial of service | Large messages, many streams, idle connections | 64 KiB for a request, 100 streams for a connection, idle ones are closed after 5 minutes, and the rate limit |
| Elevation of privilege | gRPC forgets a check that REST has | There is one set of checks |

## Disaster recovery

No new store and nothing to back up. On shutdown the port takes no new calls and lets those that have begun finish.

## Consequences

- Metrics and logs show a gRPC call under the REST route that it reads.
- References between services over gRPC (ADR 0046) come with gateway topologies, which Go does not have yet.
- `GRPC_WEB_ENABLED` allows the headers `x-grpc-web` and `x-user-agent` in CORS, as in NestJS.

## Testing

The runtime has tests with a real gRPC client, with and without TLS. The conformance suite runs in CI on `go-store`,
`go-tenant-store` and the NestJS projects with gRPC. A generator test compares the description that the service loads with
the `.proto` file.
