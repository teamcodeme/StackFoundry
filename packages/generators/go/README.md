# Native Go generator

Generates a Go (Gin) service: `backend: { language: golang, framework: gin, provider: native }`.
The design is [ADR 0078](../../../docs/adr/0078-native-go-backend.md); tenants are [ADR 0079](../../../docs/adr/0079-go-shared-tenancy.md),
events between services [ADR 0080](../../../docs/adr/0080-go-events-between-services.md),
gRPC [ADR 0081](../../../docs/adr/0081-go-grpc.md), MessagePack and access rules
[ADR 0082](../../../docs/adr/0082-go-messagepack-and-access-rules.md), scheduled jobs
[ADR 0083](../../../docs/adr/0083-go-scheduled-jobs.md), usage metering and tracing
[ADR 0084](../../../docs/adr/0084-go-metering-and-tracing.md), cache and shared rate limits
[ADR 0085](../../../docs/adr/0085-go-cache-and-shared-rate-limits.md), files
[ADR 0086](../../../docs/adr/0086-go-file-storage.md), search
[ADR 0087](../../../docs/adr/0087-go-search.md), GraphQL
[ADR 0088](../../../docs/adr/0088-go-graphql.md), Kubernetes
[ADR 0089](../../../docs/adr/0089-go-kubernetes.md), Google Cloud Run
[ADR 0090](../../../docs/adr/0090-go-cloud-run.md), questions in plain language
[ADR 0091](../../../docs/adr/0091-go-questions-in-plain-language.md), offline clients
[ADR 0092](../../../docs/adr/0092-go-offline-clients.md), a schema for each tenant
[ADR 0093](../../../docs/adr/0093-go-schema-per-tenant.md), databases for tenants
[ADR 0094](../../../docs/adr/0094-go-tenant-databases.md),
reads and broadcasts across tenants [ADR 0095](../../../docs/adr/0095-go-reads-and-broadcasts-across-tenants.md), documents in MongoDB
[ADR 0096](../../../docs/adr/0096-go-mongodb-documents.md), several services behind the gateway
[ADR 0097](../../../docs/adr/0097-go-several-services.md), full-stack projects
[ADR 0098](../../../docs/adr/0098-go-full-stack.md), AWS Lambda
[ADR 0099](../../../docs/adr/0099-go-aws-lambda.md).

- `src/`: the `Backend` of Go for the shared generator core (`packages/generators/nest/src/generate.ts`): commands, files,
  and `check.ts`, which refuses names and patterns that Go cannot hold.
- `runtime/`: a Go module with the behaviour that all services share, and its tests. It is copied into each project as
  `apps/api/internal/platform/`. Change it here, never in a generated project.
- The templates for entities, enums, migrations and the start of the program are in `packages/core/templates/src/go/`.

Work on the runtime: `cd runtime && gofmt -l . && go vet ./... && go test -race ./...`. Tests that need a
server are skipped without `TEST_DATABASE_URL` (PostgreSQL), `TEST_MESSAGING_URL` (`nats://` or `mqtt://`), `TEST_CACHE_URL`
(`redis://`), `TEST_STORAGE_URL` (`http://key:secret@host:port`) and `TEST_SEARCH_URL` (`http://user:password@host:port`,
Elasticsearch). Building the templates package puts
its files into the CLI (`packages/core/templates/embed-runtime.mjs`).

Then generate a fixture (`go-store`, or with tenants `go-tenant-store` and `go-schema-store`) and test it as a whole:

```sh
npm run build
cp -R tests/fixtures/generator/go-store /tmp/go-store
node packages/core/cli/bin/stackfoundry.mjs generate --config /tmp/go-store/config/stackfoundry.config.yaml
```
