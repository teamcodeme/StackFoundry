# ADR 0105: gRPC in the Java backend

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0037](0037-grpc-read-api.md), [0051](0051-grpc-web.md), [0081](0081-go-grpc.md),
  [0100](0100-native-java-backend.md)

## Context

`api.grpc: true` gives NestJS and Go services a read-only gRPC API, and browsers the same calls as gRPC-Web. Java services refused the
setting. A client must not notice which language answers it.

## Decision

1. **Contract, rules and settings are those of ADR 0081.** `api.generated.proto`, its names and its field numbers come from the same
   template. The service loads the same description as data, so there is no `protoc` step and no generated message class.
2. **Every gRPC method is a read of the REST API, inside the service.** `Server.ask` answers a `GET` without the network. To make that
   possible, the server no longer depends on the servlet interfaces: it reads a `Sent` and writes to a `Reply`, which HTTP is one kind
   of. There is one path through rate limit, token, tenant, permission, audit and metrics, and no second copy of it. The later parts
   that need reads from inside, such as GraphQL, use the same door.
3. **Such a read always needs a signed-in caller**, also for records that everyone may read, as in the other languages. Only the health
   check does without.
4. **The port is that of grpc-java on Netty**, with the versions that Spring Boot 4.2 manages. Tomcat keeps the HTTP port, and answers
   gRPC-Web there behind the same security headers and CORS rules. Both ports open last and close first, side by side, and calls that
   have begun finish.
5. **Calls run on virtual threads**, like requests over HTTP.
6. **A project without gRPC has neither the package nor its libraries.** The generator leaves them out, like those of the brokers.

Libraries: `grpc-netty`, `grpc-protobuf`, `grpc-services` (the standard health check) and `protobuf-java-util`.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A call without TLS shows its token | In production the port needs a certificate, or an explicit exemption for a private network |
| Spoofing | A caller sends `X-Forwarded-For` to get around the limit | It is not passed on; the address is that of the connection, or for browsers the one that HTTP trusts |
| Tampering | An id such as `../health` changes the address | Anything but a UUID is replaced before the address is made, and refused |
| Tampering | An error text adds a line to the trailer that a browser reads | The text is percent-encoded |
| Repudiation | A refused call leaves no trace | It is in the audit log like a refused REST request, with the request id |
| Information disclosure | A hidden field or a record of another tenant | The message is made from the JSON that REST shows this caller |
| Information disclosure | An error tells about the inside | A server error always says "The service could not answer." |
| Denial of service | Large messages, many streams, idle or slow connections | 64 KiB for a request, 32 KiB for headers, 100 calls at a time for a connection, 10 seconds for the handshake, idle ones are closed after 5 minutes, and the rate limit |
| Denial of service | A caller opens calls and breaks them off at once | A connection that does so more than 200 times in 30 seconds is closed |
| Elevation of privilege | gRPC forgets a check that REST has | There is one set of checks |

## Disaster recovery

No new store and nothing to back up.

## Consequences

- Metrics and logs show a gRPC call under the REST route that it reads.
- References between services over gRPC (ADR 0046) come with gateway topologies, which Java does not have yet.

## Testing

The runtime has tests with a real gRPC client, with and without TLS, and of a stop during a call. The conformance suite for gRPC and
gRPC-Web runs in CI on `java-store` and `java-tenant-store`. A generator test compares the description that the service loads with the
`.proto` file, and checks that a project without gRPC has nothing of it.
