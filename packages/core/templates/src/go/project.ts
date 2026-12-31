import type { DocumentEntityModel, EntityModel, ProjectModel } from '../nest/model.js';
import { ASK_PERMISSION, askEntities, askRoles } from '../nest/ask/model.js';
import { INSTRUCTIONS } from '../nest/ask/instructions.js';
import { openapiDocument } from '../nest/contracts/contracts.js';
import { tenantRestoreOrder } from '../nest/disaster-recovery/scripts.js';
import { grpcReferences, referencedServices } from '../nest/federation/references.js';
import { graphqlSdl } from '../nest/graphql/graphql.js';
import { grpcContract, grpcFileDescriptor } from '../nest/grpc/grpc.js';
import { BROADCAST_PERMISSION, broadcastTargets, hasBroadcast } from '../nest/broadcast/model.js';
import { jobsRoute } from '../nest/jobs/model.js';
import { hasSystemStatus, systemStatusRoute } from '../nest/observability/status.js';
import { accessRulesRoute } from '../nest/security/access-rules.js';
import { SYNC_PERMISSION, syncRoles } from '../nest/offline/model.js';
import { ADMIN_PERMISSIONS, eventReaders, graphqlReaders, platformPermissions } from '../nest/security/security.js';
import { GENERATED_HASH, file } from '../nest/shared/code.js';
import { GO_RELEASE, goPackage } from '../nest/shared/stack.js';
import { GENERATED_GO, SCAFFOLD_GO, block, imports, pairs, str, strings, when, whenAny, type Pair } from './code.js';
import { RUNTIME_FILES, RUNTIME_MODULE } from './runtime/embedded.js';

/** The Go module of the API. It is never published, so its name only has to be right within the project. */
export const modulePath = (m: Pick<ProjectModel, 'name'>): string => `${m.name}/api`;

/** go.mod, go.sum and internal/platform/: the runtime that packages/generators/go/runtime develops and tests. */
export function runtimeFiles(m: ProjectModel): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(RUNTIME_FILES).map(([path, text]) => [path, text.replaceAll(RUNTIME_MODULE, modulePath(m))]));
}

/** cmd/api/main.go, yours. */
export function mainFile(m: ProjectModel): string {
  const own = modulePath(m);
  return `${SCAFFOLD_GO}

// Command api serves the API of ${m.name} and changes its database.
package main

${imports(own, ['os', `${own}/internal/app`, `${own}/internal/platform/service`])}

func main() {
	os.Exit(service.Main(app.Definition()))
}
`;
}

/** The tables of a tenant that moves, those that others point at first. Without an order that suits their foreign keys there are none. */
function movableTables(m: ProjectModel): readonly string[] {
  const { tables, joins, cyclic } = tenantRestoreOrder(m);
  return cyclic ? [] : [...tables, ...joins];
}

/** Only the package of the broker that a project uses becomes part of its program. */
const BROKERS = { nats: { setting: 'NATS', name: 'natsbroker' }, mqtt: { setting: 'MQTT', name: 'mqttbroker' } } as const;

/** internal/app/app.generated.go */
export function appFile(m: ProjectModel): string {
  const own = modulePath(m);
  const packages = m.entities.map(e => goPackage(e.kebab));
  const documents = (m.documents?.entities ?? []).map(d => goPackage(d.kebab));
  const broker = m.messaging && BROKERS[m.messaging.provider];
  const definition = block('service.Definition{', pairs([
    ['Defaults', block('config.Defaults{', pairs([
      ['Project', str(m.name)],
      ['Generator', str(`${m.generator.name} ${m.generator.version}`)],
      ['AuthMode', `config.${{ jwt: 'AuthJWT', oidc: 'AuthOIDC', keycloak: 'AuthKeycloak' }[m.auth.mode]}`],
      ['Identity', when(m.identity)],
      ['CORSOrigins', whenAny(m.security.corsOrigins, strings)],
      ['BodyLimitBytes', String(m.bodyLimitBytes)],
      ['RateLimit', m.security.rateLimiting ? `config.RateLimitDefaults{Offered: true, Required: ${m.security.level === 'high'}, PerMinute: ${m.security.rateLimitPerMinute}}` : undefined],
      ['AuditLog', when(m.security.auditLog)],
      ['Metrics', when(m.observability.metrics)],
      ['Broker', broker && `config.${broker.setting}`],
      ['GraphQL', when(m.graphql)],
      ['Ask', m.ask && (m.ask.provider === 'anthropic' ? 'config.Claude' : 'config.ChatCompletions')],
      ['GRPC', when(m.grpc)],
      ['MessagePack', when(m.messagePack)],
      ['AccessRules', when(m.security.accessRules)],
      ['Jobs', when(m.jobs)],
      ['Broadcast', when(hasBroadcast(m))],
      ['Metering', when(m.observability.metering)],
      ['Tracing', when(m.observability.tracing)],
      ['Cache', m.cache && `config.CacheDefaults{Server: ${str(m.cache.provider)}${m.security.encryptionAtRest ? ', Encrypted: true' : ''}}`],
      ['Storage', when(m.storage !== undefined)],
      ['Search', when(m.search !== undefined)],
      ['Documents', when(m.documents !== undefined)],
      ['References', whenAny(referencedServices(m), all => `config.ReferenceDefaults{Services: ${strings(all)}${grpcReferences(m) ? ', GRPC: true' : ''}}`)],
      ['Offline', when(m.offline !== undefined)],
      ['CloudLogging', when(m.serverless === 'google-cloud-run')],
    ]))],
    ['Tenancy', m.tenancy.mode === 'single' ? undefined : `database.${{ shared: 'SharedTables', schema: 'OwnSchemas', database: 'OwnDatabases', hybrid: 'SomeOwnDatabases' }[m.tenancy.mode]}`],
    ['TenantTables', m.tenancy.mode === 'hybrid' ? whenAny(movableTables(m), strings) : undefined],
    ['Policies', 'security.Policies()'],
    ['Entities', block('[]*record.Entity{', packages.map(name => `${name}.Descriptor(),`))],
    ['Documents', m.documents && block('document.Definition{', pairs([
      ['Contract', 'contract.Documents'],
      ['Entities', block('[]*document.Entity{', documents.map(name => `${name}.Descriptor(),`))],
    ]))],
    ['Migrations', 'migrations.Files'],
    ['Contract', 'contract.OpenAPI'],
    ['Routes', 'Routes'],
    ['Host', when(m.serverless === 'aws-lambda', 'awslambda.Lambda{}')],
    ['Account', when(m.frontend !== undefined)],
    ['Messaging', broker && block('&service.Messaging{', pairs([['Connect', `${broker.name}.New`], ['Handlers', 'EventHandlers'], ['Sagas', 'Sagas']]))],
    ['Jobs', when(m.jobs, 'Jobs')],
    ['Broadcasts', whenAny(broadcastTargets(m), targets => block('[]broadcast.Target{', targets.map(t =>
      `{Entity: ${str(t.entity.name)}, Matches: ${strings(t.matches.map(f => f.name))}${t.refused.length ? `, Refused: ${strings(t.refused)}` : ''}},`)))],
    ['Tracing', when(m.observability.tracing, 'otlp.New')],
    ['Cache', when(m.cache !== undefined, 'redis.New')],
    ['Storage', when(m.storage !== undefined, 's3.New')],
    ['GraphQL', when(m.graphql, 'questions')],
    ['Ask', when(m.ask !== undefined, 'plainQuestions')],
    ['References', whenAny(referencedServices(m), () => (grpcReferences(m) ? 'rpc.NewReader' : 'reference.OverHTTP'))],
    ['GRPC', when(m.grpc, 'remote')],
  ]));
  return `${GENERATED_GO}

// Package app puts this service together.
package app

${imports(own, [
    ...['contract', 'database/migrations', 'platform/config', 'platform/record', 'platform/service', 'security'].map(name => `${own}/internal/${name}`),
    ...(m.tenancy.mode === 'single' ? [] : [`${own}/internal/platform/database`]),
    ...(hasBroadcast(m) ? [`${own}/internal/platform/broadcast`] : []),
    ...(m.documents ? [`${own}/internal/platform/document`] : []),
    ...documents.map(name => `${own}/internal/modules/${m.domain}/documents/${name}`),
    ...(m.serverless === 'aws-lambda' ? [`${own}/internal/platform/awslambda`] : []),
    ...(m.cache ? [`${own}/internal/platform/cache/redis`] : []),
    ...(m.storage ? [`${own}/internal/platform/storage/s3`] : []),
    ...(broker ? [`${own}/internal/platform/messaging/${broker.name}`] : []),
    ...(m.observability.tracing ? [`${own}/internal/platform/tracing/otlp`] : []),
    ...(referencedServices(m).length ? [`${own}/internal/platform/${grpcReferences(m) ? 'rpc' : 'reference'}`] : []),
    ...packages.map(name => `${own}/internal/modules/${m.domain}/${name}`),
  ])}

// Definition is everything that the service has to know about ${m.name}.
func Definition() service.Definition {
	return ${definition.split('\n').join('\n\t')}
}
`;
}

/** internal/app/grpc.generated.go: only a project with gRPC has its package in the program. */
export function grpcFile(m: ProjectModel): string {
  const own = modulePath(m);
  const routes = grpcContract(m).methods.map((x): Pair => [str(x.name), str(`/${x.entity.resource}${x.kind === 'get' ? '/:id' : ''}`)]);
  return `${GENERATED_GO}

package app

${imports(own, [...['contract', 'platform/rpc', 'platform/server', 'platform/service'].map(name => `${own}/internal/${name}`)])}

// remote is the read-only gRPC API (ADR 0037): every method is a read of the REST API.
func remote(api *server.Server) (service.Remote, error) {
	return rpc.New(rpc.Contract{
		Descriptor: contract.GRPC,
		Routes: ${block('map[string]string{', pairs(routes)).split('\n').join('\n\t\t')},
	}, api)
}
`;
}

/** internal/app/graphql.generated.go: only a project with GraphQL has its package in the program. */
export function graphqlFile(m: ProjectModel): string {
  const own = modulePath(m);
  return `${GENERATED_GO}

package app

${imports(own, ['log/slog', ...['contract', 'platform/config', 'platform/graphql', 'platform/service', 'platform/web'].map(name => `${own}/internal/${name}`)])}

// questions is the read-only GraphQL API (ADR 0036): every root field is a read of the REST API.
func questions(settings config.GraphQL, records service.Reader, logger *slog.Logger) (web.Route, error) {
	return graphql.Route(contract.GraphQL, settings, records, logger)
}
`;
}

/** internal/app/ask.generated.go: only the client of the chosen provider is in the program. */
export function askFile(m: ProjectModel): string {
  const own = modulePath(m);
  const client = m.ask!.provider === 'anthropic' ? 'claude' : 'chat';
  const words = askEntities(m).flatMap((e): Pair[] => {
    const fields = e.fields.filter(f => f.doc).map((f): Pair => [str(f.name), str(f.doc!)]);
    const known = [...(e.doc ? [`About: ${str(e.doc)}`] : []), ...(fields.length ? [`Fields: map[string]string{${fields.map(([name, text]) => `${name}: ${text}`).join(', ')}}`] : [])];
    return known.length ? [[str(e.name), `{${known.join(', ')}}`]] : [];
  });
  return `${GENERATED_GO}

package app

${imports(own, ['log/slog', ...['contract', 'platform/ask', `platform/ask/${client}`, 'platform/config', 'platform/record', 'platform/web'].map(name => `${own}/internal/${name}`)])}

// plainQuestions answers questions in plain language (ADR 0076): the model chooses a read of the REST API, which runs as
// the caller.
func plainQuestions(settings config.Ask, records *record.Records, logger *slog.Logger) web.Route {
	return ask.Route(ask.Parts{
		Settings:     settings,
		Instructions: contract.AskInstructions,
		Words:        words,
		Records:      records,
		Model:        ${client}.New(settings),
		Logger:       logger,
	})
}

// words are what the schema says about the records. The model reads them.
var words = ${block('map[string]ask.Words{', pairs(words))}
`;
}

/** internal/app/extensions.go, yours. */
export function extensionsFile(m: ProjectModel): string {
  const own = modulePath(m);
  return `${SCAFFOLD_GO}

package app

${imports(own, [`${own}/internal/platform/service`, `${own}/internal/platform/web`])}

// Routes adds operations of your own below /api. Each needs a signed-in caller unless it is Open, and one with a
// Permission needs a role that grants it (internal/security/policy-extensions.go).
func Routes(_ service.Tools) []web.Route {
	return nil
}
`;
}

/** internal/app/event-handlers.go, yours. */
export function eventHandlersFile(m: ProjectModel): string {
  const own = modulePath(m);
  return `${SCAFFOLD_GO}

package app

${imports(own, [`${own}/internal/platform/messaging`, `${own}/internal/platform/service`])}

// EventHandlers hear what other services publish (ADR 0039). Each runs in a transaction together with a note of the event,
// so an event that arrives again is not handled again. An error rolls back and tries again after a pause; after
// MESSAGING_CONSUMER_MAX_DELIVER attempts the event is kept in inbox_event with the status failed. An event says which
// record changed and how, not its fields: ask the API of the other service for those. For example:
//
//	{
//		Name:     "product-changes",
//		Subjects: []string{"sf.other-project.product.>"},
//		Handle: func(ctx context.Context, tx pgx.Tx, event *messaging.Event) error {
//			change, err := event.Change()
//			if err != nil {
//				return err
//			}
//			_, err = tx.Exec(ctx, "UPDATE ... WHERE product_id = $1", change.ID)
//			return err
//		},
//	},
//
// To start a saga from a handler, call tools.Sagas.Start with saga.Options{Key: event.ID, Tx: tx}.
func EventHandlers(_ service.Tools) []messaging.Handler {
	return nil
}
`;
}

/** internal/app/sagas.go, yours. */
export function sagasFile(m: ProjectModel): string {
  const own = modulePath(m);
  return `${SCAFFOLD_GO}

package app

${imports(own, [`${own}/internal/platform/saga`, `${own}/internal/platform/service`])}

// Sagas are workflows of several steps across services (ADR 0042). When a step fails for good, those before it are undone,
// newest first. A step can run more than once: pass work.IdempotencyKey on to other services. For example, with a type
// placing that has the fields OrderID and ReservationID:
//
//	saga.Define("place-order",
//		saga.Step[placing]{
//			Name: "reserve-stock",
//			Run: func(ctx context.Context, work *saga.Work[placing]) (err error) {
//				work.Data.ReservationID, err = inventory.Reserve(ctx, work.Data.OrderID, work.IdempotencyKey)
//				return err
//			},
//			Compensate: func(ctx context.Context, work *saga.Work[placing]) error {
//				return inventory.Release(ctx, work.Data.ReservationID)
//			},
//		},
//		saga.Step[placing]{Name: "confirm-order", Run: confirm},
//	),
//
// Start one with tools.Sagas.Start(ctx, "place-order", placing{OrderID: id}, saga.Options{}).
func Sagas(_ service.Tools) []saga.Definition {
	return nil
}
`;
}

/** internal/app/jobs.go, yours. */
export function jobsFile(m: ProjectModel): string {
  const own = modulePath(m);
  const multi = m.tenancy.mode !== 'single';
  return `${SCAFFOLD_GO}

package app

${imports(own, [`${own}/internal/platform/jobs`, `${own}/internal/platform/service`])}

// Jobs run on a schedule (ADR 0071). A time runs once over all replicas, but a run can start again after a crash or an
// error, so doing it twice must do no harm. For example:
//
//	{
${pairs([['Name', str('close-old-orders')], ['Schedule', str('30 2 * * *')], ['TimeZone', str('Asia/Colombo')], ['ForEachTenant', when(multi)]]).map(line => `//		${line}`).join('\n')}
//		Run: func(ctx context.Context, run *jobs.Run) error {
//			return run.InTx(ctx, func(tx pgx.Tx) error {
//				_, err := tx.Exec(ctx, "UPDATE ... WHERE placed_at < $1", run.DueAt)
//				return err
//			})
//		},
//	},
//
// tools.Records reads and changes records with the rules that hold for the Roles of the job.
func Jobs(_ service.Tools) []jobs.Job {
	return nil
}
`;
}

/** Fields and files that not everybody may see or change. */
const policed = (e: EntityModel | DocumentEntityModel) => [...e.fields, ...('files' in e ? e.files ?? [] : [])].filter(f => f.access);

/** internal/security/policies.generated.go: the same policies as security/policies/access-policies.generated.yaml. */
export function policiesFile(m: ProjectModel): string {
  const permission = (open: boolean, roles: readonly string[]) => `{${[open ? 'Public: true' : '', roles.length ? `Roles: ${strings(roles)}` : ''].filter(Boolean).join(', ')}}`;
  const status = systemStatusRoute(m);
  const platform = platformPermissions(m);
  const rules = m.security.accessRules ? accessRulesRoute(m) : undefined;
  const jobs = jobsRoute(m);
  const all = [...m.entities, ...(m.documents?.entities ?? [])];
  const permissions: Pair[] = [
    ...all.flatMap(e => e.actions.map((a): Pair => [str(`${e.kebab}:${a}`), permission(e.publicActions.includes(a), e.policy.roles[a] ?? [])])),
    ...ADMIN_PERMISSIONS.map((name): Pair => [str(name), permission(false, ['ROLE_ADMIN'])]),
    ...(platform.includes('platform:tenants') ? [[str('platform:tenants'), permission(false, [m.tenancy.platformRole])] as const] : []),
    ...(m.messaging ? [[str('events:read'), permission(false, eventReaders(m))] as const] : []),
    ...(m.graphql ? [[str('graphql:query'), permission(false, graphqlReaders(m))] as const] : []),
    ...(m.ask ? [[str(ASK_PERMISSION), permission(false, askRoles(m))] as const] : []),
    ...(m.offline ? [[str(SYNC_PERMISSION), permission(false, syncRoles(m))] as const] : []),
    ...(hasSystemStatus(m) ? [[str(status.permission), permission(false, [status.role])] as const] : []),
    ...(m.jobs ? [[str(jobs.permission), permission(false, [jobs.role])] as const] : []),
    ...['platform:federated', BROADCAST_PERMISSION].filter(name => platform.includes(name)).map((name): Pair => [str(name), permission(false, [m.tenancy.platformRole])]),
    ...(m.observability.metering ? [[str('admin:usage'), permission(false, ['ROLE_ADMIN'])] as const] : []),
    ...(platform.includes('platform:usage') ? [[str('platform:usage'), permission(false, [m.tenancy.platformRole])] as const] : []),
    ...(rules ? [[str(rules.permission), permission(false, [rules.role])] as const] : []),
  ];
  const owned = all.filter(e => e.policy.rows === 'owner').map((e): Pair => [str(e.kebab), `{${e.policy.rowsBypass.length ? `Bypass: ${strings(e.policy.rowsBypass)}` : ''}}`]);
  const guarded = all.filter(e => policed(e).length).map((e): Pair => [str(e.kebab), block('{', pairs(policed(e).flatMap(f => {
    const rule = `{${[f.access!.read ? `Read: ${strings(f.access!.read)}` : '', f.access!.write ? `Write: ${strings(f.access!.write)}` : ''].filter(Boolean).join(', ')}}`;
    // The content type of an image travels with it.
    return [f.name, ...('kind' in f && f.kind === 'imageBlob' ? [`${f.name}ContentType`] : [])].map((name): Pair => [str(name), rule]);
  })))]);
  const set = block('policy.Set{', pairs([
    ['Permissions', block('map[string]policy.Permission{', pairs(permissions))],
    ['Rows', whenAny(owned, all => block('map[string]policy.Rows{', pairs(all)))],
    ['Fields', whenAny(guarded, all => block('map[string]map[string]policy.Field{', pairs(all)))],
    ['Platform', whenAny(platform, all => block('&policy.Platform{', pairs([['Role', str(m.tenancy.platformRole)], ['Permissions', strings(all)]])))],
    ['ManageRules', rules && str(rules.permission)],
  ]));
  return `${GENERATED_GO}

// Package security holds the access policies of this service (ADR 0021).
package security

import "${modulePath(m)}/internal/platform/policy"

// Policies are what the schema and security.policies in stackfoundry.config.yaml say, together with your extensions.
func Policies() *policy.Policies {
	return policy.New(${set.split('\n').join('\n\t')}, extensions())
}
`;
}

/** internal/security/policy-extensions.go, yours. */
export function policyExtensionsFile(m: ProjectModel): string {
  const example = m.entities[0];
  return `${SCAFFOLD_GO}

package security

import "${modulePath(m)}/internal/platform/policy"

// extensions change who holds a permission, or add permissions for your own routes. An entry replaces the generated one, for
// example:
//
//	"${example?.kebab ?? 'product'}:read": {Roles: []string{"ROLE_USER", "ROLE_AUDITOR"}},
//
// They cannot open a permission to callers without a token: only the schema does that.
func extensions() map[string]policy.Permission {
	return map[string]policy.Permission{}
}
`;
}

/** internal/contract/: the OpenAPI document, which the service offers when API_DOCS_ENABLED is on. */
export const contractDocument = (m: ProjectModel): string => `${JSON.stringify(openapiDocument(m), null, 2)}\n`;

export function contractPackage(): string {
  return `${GENERATED_GO}

// Package contract holds the description of the API.
package contract

import _ "embed" // for the directive below

// OpenAPI is the same document as packages/contracts/openapi/openapi.generated.yaml.
//
//go:embed openapi.generated.json
var OpenAPI []byte
`;
}

/** internal/contract/graphql.generated.graphql: the schema of docs/api/graphql.generated.md. */
export const graphqlDocument = (m: ProjectModel): string => `${GENERATED_HASH}\n${graphqlSdl(m)}\n`;

export function graphqlContractFile(): string {
  return `${GENERATED_GO}

package contract

import _ "embed" // for the directive below

// GraphQL is the schema that docs/api/graphql.generated.md shows.
//
//go:embed graphql.generated.graphql
var GraphQL string
`;
}

/** internal/contract/ask.generated.go */
export function askContractFile(): string {
  return `${GENERATED_GO}

package contract

// AskInstructions tell the model what to do with a question. Services in every language send this text.
const AskInstructions = \`${INSTRUCTIONS}\`
`;
}

/** internal/contract/grpc.generated.json: packages/contracts/proto/api.generated.proto as the service loads it. */
export const grpcDocument = (m: ProjectModel): string => `${JSON.stringify(grpcFileDescriptor(m), null, 2)}\n`;

export function grpcContractFile(): string {
  return `${GENERATED_GO}

package contract

import _ "embed" // for the directive below

// GRPC describes the messages and methods of packages/contracts/proto/api.generated.proto.
//
//go:embed grpc.generated.json
var GRPC []byte
`;
}

/** apps/api/Dockerfile.generated: a static program in an image without a shell. */
export function dockerfile(): string {
  return file(`# syntax=docker/dockerfile:1
${GENERATED_HASH}
# Build from the project root: docker build -f apps/api/Dockerfile.generated .
FROM golang:${GO_RELEASE}-alpine AS build
WORKDIR /src
COPY apps/api/go.mod apps/api/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/api ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \\
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
ENV NODE_ENV=production
COPY --from=build --chown=root:root /out/api /app/api
WORKDIR /app
USER 65532:65532
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD ["/app/api", "health"]
CMD ["/app/api"]
`);
}

/** apps/api/Dockerfile.generated.dockerignore */
export function dockerignore(): string {
  return file(`${GENERATED_HASH}
# Applies to docker build -f apps/api/Dockerfile.generated (BuildKit). Only the Go module is needed.
*
!apps/api
apps/api/bin
**/*_test.go
**/testdata
**/.env
**/.env.*
`);
}
