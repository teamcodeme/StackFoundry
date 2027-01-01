# Multi-backend generation and interoperability

Status: NestJS is built, and the first twenty-two parts of native Go ([ADR 0078](../adr/0078-native-go-backend.md), [0079](../adr/0079-go-shared-tenancy.md), [0080](../adr/0080-go-events-between-services.md), [0081](../adr/0081-go-grpc.md), [0082](../adr/0082-go-messagepack-and-access-rules.md), [0083](../adr/0083-go-scheduled-jobs.md), [0084](../adr/0084-go-metering-and-tracing.md), [0085](../adr/0085-go-cache-and-shared-rate-limits.md), [0086](../adr/0086-go-file-storage.md), [0087](../adr/0087-go-search.md), [0088](../adr/0088-go-graphql.md), [0089](../adr/0089-go-kubernetes.md), [0090](../adr/0090-go-cloud-run.md), [0091](../adr/0091-go-questions-in-plain-language.md), [0092](../adr/0092-go-offline-clients.md), [0093](../adr/0093-go-schema-per-tenant.md), [0094](../adr/0094-go-tenant-databases.md), [0095](../adr/0095-go-reads-and-broadcasts-across-tenants.md), [0096](../adr/0096-go-mongodb-documents.md), [0097](../adr/0097-go-several-services.md), [0098](../adr/0098-go-full-stack.md), [0099](../adr/0099-go-aws-lambda.md)) and the first eighteen parts of native Java ([ADR 0100](../adr/0100-native-java-backend.md), [0101](../adr/0101-java-tenants.md), [0102](../adr/0102-java-tenant-databases.md), [0103](../adr/0103-java-reads-and-broadcasts-across-tenants.md), [0104](../adr/0104-java-events-between-services.md), [0105](../adr/0105-java-grpc.md), [0106](../adr/0106-java-messagepack-and-access-rules.md), [0107](../adr/0107-java-scheduled-jobs.md), [0108](../adr/0108-java-metering-and-tracing.md), [0109](../adr/0109-java-cache-and-shared-rate-limits.md), [0110](../adr/0110-java-file-storage.md), [0111](../adr/0111-java-search.md), [0112](../adr/0112-java-graphql.md), [0113](../adr/0113-java-kubernetes-and-cloud-run.md), [0114](../adr/0114-java-questions-in-plain-language.md), [0115](../adr/0115-java-offline-clients.md), [0116](../adr/0116-java-documents.md), [0117](../adr/0117-java-several-services.md)). The other profiles are typed, validated and planned only: no renderer or external tool runs for them.

For v1.0 ([ADR 0060](../adr/0060-v1-backend-languages.md)): NestJS (built), then native Go, Java and Python, in that order. .NET is the first candidate after v1.0. PHP is not part of v1.0.

## Language/framework/provider registry (initial design tuples)
| Language | Framework | Provider | Adapter |
|---|---|---|---|
| nodejs | nestjs | native | generator-nest |
| golang | gin-kratos | go-duck | integration-go-duck |
| golang | gin | native | generator-go |
| java | spring-boot | jhipster | integration-jhipster |
| java | spring-boot | native | generator-java |
| python | fastapi | native | generator-python |

GO-DUCK combines Gin REST and Kratos gRPC. JHipster supports generating Spring Boot with the client skipped; verify its pinned version and backend-only configuration. FastAPI's official full-stack template is a candidate scaffolding reference, not a JDL/GDL generator and not necessarily compatible with an independent frontend; evaluate Python/Copier or Cookiecutter integrations separately. Native adapters may invoke verified tooling. Additional Express/Fastify, Fiber/Echo, Quarkus, Django REST Framework and Flask profiles are candidates, not supported selection tuples.

## Orchestration
JDL/GDL -> canonical IR -> capability validation -> backend adapter projection + language-neutral OpenAPI/API profile and data model -> frontend adapter -> staged outputs -> contract/security/build validation -> reviewed write. External adapters receive versioned schema projection and config, report actual generated paths and own their backend tree. GO-DUCK accepts GDL; JHipster accepts JDL. Cross-dialect projection must report unsupported semantics, never silently discard constraints, tenancy or authorization. Native renderers consume IR directly. Shared TypeScript client SDK is independent of backend language; future neutral OpenAPI/JSON Schema/Protobuf contracts live in packages/contracts. TypeScript is the orchestration language, not a requirement of generated runtime. One backend and one optional frontend per project initially; polyglot services later.

Default if backend omitted: nodejs/nestjs/native for compatibility. All other profiles explicit. Unsupported combinations fail, not silently downgrade. API-only and Angular(native or CRUDForge)/React/Next are independent frontend choices at selection level. Selection acceptance does not imply runtime compatibility: exact adapter version and capability matrix gate generation, including all enabled enterprise features. No silent tenancy/security downgrade. Provider lock, local trusted executable, version probe, no shell interpolation, timeout, staged ownership and no auto-install without consent.

## Proposed command (not executable)
```sh
stackfoundry create bloom --preset fullstack --backend golang --backend-framework gin-kratos --backend-generator go-duck --frontend angular --frontend-generator crudforge --schema ./bloom.gdl
```

```yaml
project:
  name: bloom
  mode: fullstack
  frontend: angular
  frontendGenerator: crudforge
backend:
  language: golang
  framework: gin-kratos
  generator: go-duck
  database: postgresql
tenancy:
  enabled: true
  isolation: database
```
Configuration syntax is illustrative; exact compatible GO-DUCK version and tenancy profile must be tested. Backend provider version and manifest ownership pinned. Each target's build tooling is native (npm, Go modules, Maven/Gradle, Python packaging), not forced into npm workspaces. Root orchestrates per-target commands.

## Backend-friendly structure
Keep apps/api, apps/web, packages/contracts, config, jdl/gdl, infrastructure and .stackfoundry stable. Within apps/api, use language/framework idioms: NestJS modules/entities; native Go internal/domain packages and cmd; Spring Boot src/main/java and src/test/java; FastAPI app/modules and tests. External providers preserve native structures; never rename generated files blindly or put NestJS TS files in non-Node targets. CRUDForge retains its own output structure. Phase 0 planEntityLayout only emits native NestJS layout paths, shared TS contracts and native frontend layout paths; planBackend reports reserved/external backend ownership without inventing target files.

## Contract portability
Versioned paths, methods, request/response schemas, status/error format, paging, sort/filter grammar, decimal/bigint/date serialization, identity/tenant claims, relationship semantics, idempotency, optimistic locking, audit and event contracts. Actual provider defaults may differ. Use tested generated facade/adapter or fail incompatible features; do not expose weaker behavior. Tenant ownership is first-class in IR; each target independently enforces identity, membership, DB isolation, cache/search/jobs and events. Tests exercise equivalent schemas from JDL/GDL and contract, security and integration suites on real databases. No parity claims without evidence.

## Existing backend replacement
Not an automatic source translation or ordinary regenerate. Proposed backend migration plan command produces a staged replacement under a separate path, capability/contract diff, inventory of custom code, DB schema and migration ownership, tenant/security gap report and cutover/rollback plan. Port business logic explicitly; preserve frontend/API contracts where possible. Backup and test restore, validate data copy/mapping/constraints, compare reads, test tenant isolation, rehearse cutover and rollback; require approval before routing changes or destructive operations. No two ORMs applying migrations to same live schema concurrently. Use provider-native migration tooling after explicit transition. Polyglot microservices are a later architecture option with service-specific capability profiles, identity, data ownership and contracts.

## Implementation order
Phase 1 target-neutral IR and capability catalog; Phase 2 native NestJS reference and secure API profile; Phase 3 regeneration/migration plan safety; Phase 4 tenant/security profiles; Phase 5 native Go, then Java, then Python, each passing the same contract, security and DR suites as NestJS; after v1.0 .NET first, then extra frameworks. Pinned GO-DUCK/JHipster adapters are optional and not on the v1.0 path. Earlier enterprise roadmap remains baseline; this adds backend tracks, not a promise of feature parity at launch.

## References
- GO-DUCK https://goduck.theheavenscode.com/cli.html and https://goduck.theheavenscode.com/grpc.html
- JHipster https://www.jhipster.tech/jdl/getting-started/ and https://www.jhipster.tech/creating-an-app/
- FastAPI https://fastapi.tiangolo.com/project-generation/ and https://fastapi.tiangolo.com/features/

## Authentication amendment
See [authentication profiles](authentication.md): native JWT, Keycloak, external OIDC and local sessions are independent selection choices, gated by real provider capability and tests. No silent fallback.
