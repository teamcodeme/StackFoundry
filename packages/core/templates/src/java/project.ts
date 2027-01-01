import type { ProjectModel } from '../nest/model.js';
import { INSTRUCTIONS } from '../nest/ask/instructions.js';
import { ASK_PERMISSION, askEntities, askRoles } from '../nest/ask/model.js';
import { BROADCAST_PERMISSION, type BroadcastTarget, broadcastTargets, hasBroadcast } from '../nest/broadcast/model.js';
import { movableTables } from '../nest/disaster-recovery/scripts.js';
import { grpcReferences, referencedServices } from '../nest/federation/references.js';
import { graphqlSdl } from '../nest/graphql/graphql.js';
import { grpcContract, grpcFileDescriptor } from '../nest/grpc/grpc.js';
import { jobsRoute } from '../nest/jobs/model.js';
import { hasSystemStatus, systemStatusRoute } from '../nest/observability/status.js';
import { SYNC_PERMISSION, syncRoles } from '../nest/offline/model.js';
import { accessRulesRoute } from '../nest/security/access-rules.js';
import { ADMIN_PERMISSIONS, eventReaders, graphqlReaders, platformPermissions } from '../nest/security/security.js';
import { GENERATED_HASH, file } from '../nest/shared/code.js';
import { GENERATED_JAVA, JavaFile, SCAFFOLD_JAVA, call, indent, str, strings } from './code.js';
import { documentDescriptions } from './documents.js';
import { entityClasses } from './entity.js';
import { basePackage, entityPackage } from './names.js';
import { RUNTIME_FILES, RUNTIME_PACKAGE } from './runtime/embedded.js';

/** The connection to each broker: a project has only the one that it uses, and only its library. */
const BROKERS = {
  nats: { kind: 'NATS', name: 'NatsBroker', library: 'jnats' },
  mqtt: { kind: 'MQTT', name: 'MqttBroker', library: 'hivemq-mqtt-client' },
} as const;
type BrokerName = keyof typeof BROKERS;

const brokersWithout = (m: ProjectModel): readonly BrokerName[] => (Object.keys(BROKERS) as BrokerName[]).filter(name => name !== m.messaging?.provider);

/** What only gRPC needs (ADR 0105). */
const GRPC_LIBRARIES = ['grpc-netty', 'grpc-protobuf', 'grpc-services', 'protobuf-java-util'];

/** What only a service that sends spans needs (ADR 0108). */
const TRACING_LIBRARIES = ['opentelemetry-sdk-trace', 'opentelemetry-exporter-otlp', 'opentelemetry-exporter-sender-jdk'];

/** What only a service with a cache needs (ADR 0109): Redis and Valkey understand the same commands. */
const CACHE_LIBRARIES = ['jedis'];

/** What only a service with a bucket needs (ADR 0110). `awssdk` is the version that both share. */
const STORAGE_LIBRARIES = ['s3', 'sts', 'awssdk'];

/** What only GraphQL needs (ADR 0112). */
const GRAPHQL_LIBRARIES = ['graphql-java'];

/** What only a service with documents needs (ADR 0116). */
const DOCUMENT_LIBRARIES = ['mongodb-driver-sync'];

/** The clients for the providers of models (ADR 0114). The chat completions API needs no library. */
const ASK_CLIENTS = {
  anthropic: { name: 'claude.Claude', libraries: ['anthropic-java'] },
  'openai-compatible': { name: 'chat.Completions', libraries: [] },
} as const;
const askClient = (m: ProjectModel) => m.ask && ASK_CLIENTS[m.ask.provider];
const askClientsWithout = (m: ProjectModel) => Object.values(ASK_CLIENTS).filter(client => client !== askClient(m));

/** Whether a file of the runtime is of no use to the project. */
function superfluous(m: ProjectModel): (path: string) => boolean {
  const packages = [
    ...brokersWithout(m).map(name => `/platform/messaging/${name}/`),
    ...(m.grpc ? [] : ['/platform/rpc/', '/test/resources/grpc/']),
    ...(referencedServices(m).length ? [] : ['/platform/reference/']),
    ...(grpcReferences(m) ? [] : ['/platform/rpc/OverGrpc']),
    ...(m.observability.tracing ? [] : ['/platform/tracing/otlp/']),
    ...(m.cache ? [] : ['/platform/cache/redis/']),
    ...(m.storage ? [] : ['/platform/storage/s3/']),
    ...(m.graphql ? [] : ['/platform/graphql/']),
    ...(m.documents ? [] : ['/platform/document/', '/test/resources/documents/']),
    ...(m.ask ? askClientsWithout(m).map(client => `/platform/ask/${client.name.split('.')[0]}/`) : ['/platform/ask/']),
  ];
  return path => packages.some(folder => path.includes(folder)) || (!m.messaging && path.endsWith('/platform/messaging/BrokerContract.java'));
}

/** pom.xml with the group of the project, and without the libraries that it does not use. */
function pom(m: ProjectModel, text: string, group: string): string {
  const own = text.replace('<groupId>stackfoundry</groupId>', `<groupId>${group}</groupId>`);
  const unused = [
    ...brokersWithout(m).map(name => BROKERS[name].library),
    ...(m.grpc ? [] : GRPC_LIBRARIES),
    ...(m.observability.tracing ? [] : TRACING_LIBRARIES),
    ...(m.cache ? [] : CACHE_LIBRARIES),
    ...(m.storage ? [] : STORAGE_LIBRARIES),
    ...(m.graphql ? [] : GRAPHQL_LIBRARIES),
    ...(m.documents ? [] : DOCUMENT_LIBRARIES),
    ...askClientsWithout(m).flatMap(client => client.libraries),
  ];
  return unused.reduce((left, library) => left
    .replace(new RegExp(` *<${library}\\.version>.*\\n`), '')
    .replace(new RegExp(` *<dependency>\\n *<groupId>[^<]*</groupId>\\n *<artifactId>${library}</artifactId>[^]*?</dependency>\\n`), ''), own);
}

/** pom.xml and the platform package with its tests: the runtime that packages/generators/java/runtime develops and tests. */
export function runtimeFiles(m: ProjectModel): Readonly<Record<string, string>> {
  const own = basePackage(m);
  const group = own.slice(0, own.lastIndexOf('.'));
  const folder = (name: string) => name.replaceAll('.', '/');
  const left = superfluous(m);
  return Object.fromEntries(Object.entries(RUNTIME_FILES).filter(([path]) => !left(path)).map(([path, text]) => [
    path.replace(folder(RUNTIME_PACKAGE), folder(own)),
    (path === 'pom.xml' ? pom(m, text, group) : text).replaceAll(RUNTIME_PACKAGE, own),
  ]));
}

/** <package>/Application.java, yours. */
export function applicationFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(own, ['Application']);
  const [service, definition, spring] = [java.use(`${own}.platform.service.Service`), java.use(`${own}.app.ServiceDefinition`), java.use('org.springframework.boot.autoconfigure.SpringBootApplication')];
  return java.text(SCAFFOLD_JAVA, `/** Serves the API of ${m.name}, and changes its database. Spring finds the components in this package and below it. */
@${spring}
public class Application {
    public static void main(String[] args) {
        ${service}.main(Application.class, ${definition}.create(), args);
    }
}`);
}

const TENANCY = { shared: 'SHARED_TABLES', schema: 'OWN_SCHEMAS', database: 'OWN_DATABASES', hybrid: 'SOME_OWN_DATABASES' } as const;

/** <package>/app/ServiceDefinition.java */
export function definitionFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['ServiceDefinition', 'OwnRoutes', 'RemoteMethods', 'PlainQuestions']);
  const [definition, defaults, auth, policies] = ['platform.service.Definition', 'platform.config.Defaults', 'platform.config.AuthMode', 'security.AccessPolicies'].map(name => java.use(`${own}.${name}`));
  const { security } = m;
  const { mode } = m.tenancy;
  const broker = m.messaging && BROKERS[m.messaging.provider];
  const settings = [
    `generator(${str(`${m.generator.name} ${m.generator.version}`)})`,
    `signIn(${auth}.${m.auth.mode.toUpperCase()})`,
    ...(security.corsOrigins.length ? [`corsOrigins(${strings(security.corsOrigins)})`] : []),
    `bodyLimit(${m.bodyLimitBytes})`,
    ...(security.rateLimiting ? [`rateLimit(${security.rateLimitPerMinute}, ${security.level === 'high'})`] : []),
    `auditLog(${security.auditLog})`,
    `metrics(${m.observability.metrics})`,
    ...(hasBroadcast(m) ? ['broadcast(true)'] : []),
    ...(broker ? [`messaging(${java.use(`${own}.platform.config.BrokerKind`)}.${broker.kind})`] : []),
    ...(m.grpc ? ['grpc(true)'] : []),
    ...(m.messagePack ? ['messagePack(true)'] : []),
    ...(m.security.accessRules ? ['accessRules(true)'] : []),
    ...(m.serverless === 'google-cloud-run' ? ['cloudLogging(true)'] : []),
    ...(m.jobs ? ['jobs(true)'] : []),
    ...(m.observability.metering ? ['metering(true)'] : []),
    ...(m.observability.tracing ? ['tracing(true)'] : []),
    ...(m.cache ? [`cache(${java.use(`${own}.platform.config.CacheKind`)}.${m.cache.provider.toUpperCase()}, ${security.encryptionAtRest})`] : []),
    ...(m.storage ? ['storage(true)'] : []),
    ...(m.search ? ['search(true)'] : []),
    ...(m.graphql ? ['graphql(true)'] : []),
    ...(m.ask ? [`ask(${java.use(`${own}.platform.config.AskProvider`)}.${m.ask.provider.toUpperCase().replace('-', '_')})`] : []),
    ...(m.offline ? ['offline(true)'] : []),
    ...(m.documents ? ['documents(true)'] : []),
    ...(referencedServices(m).length ? [`references(${grpcReferences(m)}, ${strings(referencedServices(m))})`] : []),
  ];
  const entities = m.entities.map(e => `${java.use(`${entityPackage(m, e.kebab)}.${entityClasses(e).description}`)}.entity()`);
  const list = (names: readonly string[]) => `${java.use('java.util.List')}.of(${strings(names)})`;
  const target = (t: BroadcastTarget) =>
    `new ${java.use(`${own}.platform.broadcast.Target`)}(${java.use(`${entityPackage(m, t.entity.kebab)}.${entityClasses(t.entity).record}`)}.class, ${list(t.matches.map(f => f.name))}, ${list(t.refused)})`;
  const movable = mode === 'hybrid' ? movableTables(m) : [];
  const parts = [
    ...(mode === 'single' ? [] : [`.tenancy(${java.use(`${own}.platform.database.Tenancy`)}.${TENANCY[mode]})`]),
    ...(movable.length ? [`.${call('tenantTables', movable.map(str))}`] : []),
    `.policies(${policies}.all())`,
    `.${call('entities', entities)}`,
    ...(m.documents ? [`.documents(${call(`new ${java.use(`${own}.platform.document.DocumentDefinition`)}`, documentDescriptions(m, java))})`] : []),
    ...(hasBroadcast(m) ? [`.${call('broadcasts', broadcastTargets(m).map(target))}`] : []),
    ...(broker ? [`.messaging(${java.use(`${own}.platform.messaging.${m.messaging!.provider}.${broker.name}`)}::new)`] : []),
    ...(m.grpc ? [`.grpc(api -> new ${java.use(`${own}.platform.rpc.Rpc`)}(${java.use(`${own}.platform.rpc.Contract`)}.ofProgram(RemoteMethods.routes()), api))`] : []),
    ...(m.observability.tracing ? [`.tracing(${java.use(`${own}.platform.tracing.otlp.Collector`)}::new)`] : []),
    ...(m.cache ? [`.cache(${java.use(`${own}.platform.cache.redis.Redis`)}::new)`] : []),
    ...(m.storage ? [`.storage(${java.use(`${own}.platform.storage.s3.S3`)}::new)`] : []),
    ...(m.graphql ? [`.graphql(${java.use(`${own}.platform.graphql.Graphql`)}::route)`] : []),
    ...(m.ask ? ['.ask(PlainQuestions::route)'] : []),
    ...(referencedServices(m).length ? [`.references(settings -> new ${java.use(`${own}.platform.reference.Checker`)}(settings, new ${java.use(`${own}.platform.${grpcReferences(m) ? 'rpc.OverGrpc' : 'reference.OverHttp'}`)}(settings)))`] : []),
  ];
  return java.text(GENERATED_JAVA, `/** Puts this service together. */
public final class ServiceDefinition {
    private ServiceDefinition() {
    }

    /** Everything that the service has to know about ${m.name}. */
    public static ${definition} create() {
        ${defaults} defaults = new ${defaults}(${str(m.name)})
${settings.map(x => `            .${x}`).join('\n')};
        return new ${definition}(defaults)
${indent(parts.join('\n'), 12)};
    }
}`);
}

/** <package>/app/RemoteMethods.java */
export function remoteMethodsFile(m: ProjectModel): string {
  const java = new JavaFile(`${basePackage(m)}.app`, ['RemoteMethods']);
  const map = java.use('java.util.Map');
  const routes = grpcContract(m).methods.map(x => `${map}.entry(${strings([x.name, `/${x.entity.resource}${x.kind === 'get' ? '/:id' : ''}`])})`);
  return java.text(GENERATED_JAVA, `/** The methods of packages/contracts/proto/api.generated.proto (ADR 0037), and which read of the REST API each of them is. */
final class RemoteMethods {
    private RemoteMethods() {
    }

    static ${map}<String, String> routes() {
        return ${map}.ofEntries(
${indent(routes.join(',\n'), 12)});
    }
}`);
}

/** <package>/app/PlainQuestions.java: only the client of the chosen provider is in the program. */
export function plainQuestionsFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['PlainQuestions']);
  const [ask, words, config, catalogue, route, client] = ['ask.Ask', 'ask.Words', 'config.Config', 'record.Catalogue', 'web.Route', `ask.${askClient(m)!.name}`].map(name => java.use(`${own}.platform.${name}`));
  const about = askEntities(m).flatMap(e => {
    const { record } = entityClasses(e);
    return [...(e.doc ? [[record, e.doc]] : []), ...e.fields.filter(f => f.doc).map(f => [record, f.name, f.doc!])];
  });
  return java.text(GENERATED_JAVA, `/** Answers questions in plain language (ADR 0076): the model chooses a read of the REST API, which runs as the caller. */
final class PlainQuestions {
    /** Tells the model what to do with a question. Services in every language send this text. */
    private static final String INSTRUCTIONS = """
${indent(INSTRUCTIONS, 8)}""";

    private PlainQuestions() {
    }

    static ${route} route(${config}.Ask settings, ${catalogue} records) {
        // What the schema says about the records. The model reads it.
        ${words} words = new ${words}(INSTRUCTIONS)${about.map(texts => `\n            .about(${strings(texts)})`).join('')};
        return ${ask}.route(settings, words, records, settings.ready() ? new ${client}(settings) : null);
    }
}`);
}

/** The schema of docs/api/graphql.generated.md: src/main/resources/contract/graphql.generated.graphql. */
export const graphqlDocument = (m: ProjectModel): string => `${GENERATED_HASH}\n${graphqlSdl(m)}\n`;

/** The .proto file as the service loads it: src/main/resources/contract/grpc.generated.json. */
export const grpcDocument = (m: ProjectModel): string => `${JSON.stringify(grpcFileDescriptor(m), null, 2)}\n`;

/** <package>/app/OwnRoutes.java, yours. */
export function routesFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['ServiceDefinition', 'OwnRoutes']);
  const [list, component, route, routes] = ['java.util.List', 'org.springframework.stereotype.Component', `${own}.platform.web.Route`, `${own}.platform.web.Routes`].map(name => java.use(name));
  return java.text(SCAFFOLD_JAVA, `/**
 * Operations of your own below /api. Each needs a signed-in caller unless it is open, and one with a permission needs a role
 * that grants it (OwnPolicies), for example:
 *
 * <pre>
 * Route.post("/orders/:id/approve").permission("order:approve").handle(call -&gt; Answer.ok(approve(call.segment("id"))))
 * </pre>
 */
@${component}
class OwnRoutes implements ${routes} {
    @Override
    public ${list}<${route}> routes() {
        return ${list}.of();
    }
}`);
}

/** <package>/app/OwnEventHandlers.java, yours. */
export function eventHandlersFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['OwnEventHandlers']);
  const configuration = java.use('org.springframework.context.annotation.Configuration');
  const prefix = m.messaging?.provider === 'mqtt' ? 'sf/other-project/product/#' : 'sf.other-project.product.>';
  return java.text(SCAFFOLD_JAVA, `/**
 * What this service does about the events of others (ADR 0039). Each handler runs in a transaction together with a note of the
 * event, so an event that arrives again is not handled again. An exception takes everything back, and the event comes again
 * after a pause; after MESSAGING_CONSUMER_MAX_DELIVER attempts it is kept in inbox_event with the status failed. An event says
 * which record changed and how, not its fields: ask the API of the other service for those. For example:
 *
 * <pre>
 * &#64;Component
 * class ProductChanges implements EventHandler {
 *     public String name() { return "product-changes"; }
 *
 *     public List&lt;String&gt; subjects() { return List.of("${prefix}"); }
 *
 *     public void handle(Tx tx, CloudEvent event) {
 *         tx.update(new Sql("UPDATE ... WHERE product_id = ?::uuid", event.change().id()));
 *     }
 * }
 * </pre>
 *
 * Every component of the type EventHandler takes part, also those in other packages. To start a saga from a handler, ask for
 * Sagas in the constructor and call start(tx, "name", event.id(), data).
 */
@${configuration}(proxyBeanMethods = false)
class OwnEventHandlers {
}`);
}

/** <package>/app/OwnSagas.java, yours. */
export function sagasFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['OwnSagas']);
  const configuration = java.use('org.springframework.context.annotation.Configuration');
  return java.text(SCAFFOLD_JAVA, `/**
 * Workflows of several steps across services (ADR 0042). When a step fails for good, those before it are undone, newest first.
 * A step can run more than once: pass work.idempotencyKey() on to other services. For example, with a record Placing(String
 * orderId, String reservationId):
 *
 * <pre>
 * &#64;Bean
 * Saga&lt;Placing&gt; placeOrder(Inventory inventory) {
 *     return new Saga&lt;&gt;("place-order", Placing.class)
 *         .step("reserve-stock",
 *             work -&gt; work.keep(new Placing(work.data().orderId(), inventory.reserve(work.data().orderId(), work.idempotencyKey()))),
 *             work -&gt; inventory.release(work.data().reservationId()))
 *         .step("confirm-order", work -&gt; confirm(work.data().orderId()));
 * }
 * </pre>
 *
 * To start one, ask for Sagas in the constructor of a component and call start("place-order", new Placing(id, null)).
 */
@${configuration}(proxyBeanMethods = false)
class OwnSagas {
}`);
}

/** <package>/app/OwnJobs.java, yours. */
export function jobsFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.app`, ['OwnJobs']);
  const configuration = java.use('org.springframework.context.annotation.Configuration');
  const each = m.tenancy.mode === 'single' ? '' : ` *     public boolean forEachTenant() { return true; }
 *
`;
  return java.text(SCAFFOLD_JAVA, `/**
 * Work on a schedule (ADR 0071). A time runs once over all replicas, but a run can start again after a crash or an error, so
 * doing it twice must do no harm. For example:
 *
 * <pre>
 * &#64;Component
 * class CloseOldOrders implements Job {
 *     public String name() { return "close-old-orders"; }
 *
 *     public String schedule() { return "30 2 * * *"; }
 *
 *     public String timeZone() { return "Asia/Colombo"; }
 *
${each} *     public void run(JobRun run) {
 *         run.inTx(tx -&gt; tx.update(new Sql("UPDATE ... WHERE placed_at &lt; ?", run.dueAt())));
 *     }
 * }
 * </pre>
 *
 * Every component of the type Job takes part, also those in other packages. To read and change records with the rules that hold
 * for the roles() of the job, ask for Records in the constructor.
 */
@${configuration}(proxyBeanMethods = false)
class OwnJobs {
}`);
}

/** <package>/security/AccessPolicies.java: the same policies as security/policies/access-policies.generated.yaml. */
export function policiesFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.security`, ['AccessPolicies', 'OwnPolicies']);
  const set = java.use(`${own}.platform.policy.PolicySet`);
  const permission = (name: string, open: boolean, roles: readonly string[]) => `.${open ? 'publicPermission' : 'permission'}(${strings([name, ...roles])})`;
  const status = systemStatusRoute(m);
  const platform = platformPermissions(m);
  const rules = m.security.accessRules ? accessRulesRoute(m) : undefined;
  const jobs = jobsRoute(m);
  const all = [...m.entities, ...(m.documents?.entities ?? [])];
  const lines = [
    ...all.flatMap(e => e.actions.map(a => permission(`${e.kebab}:${a}`, e.publicActions.includes(a), e.policy.roles[a] ?? []))),
    ...ADMIN_PERMISSIONS.map(name => permission(name, false, ['ROLE_ADMIN'])),
    ...(m.observability.metering ? [permission('admin:usage', false, ['ROLE_ADMIN'])] : []),
    ...(m.messaging ? [permission('events:read', false, eventReaders(m))] : []),
    ...(m.graphql ? [permission('graphql:query', false, graphqlReaders(m))] : []),
    ...(m.ask ? [permission(ASK_PERMISSION, false, askRoles(m))] : []),
    ...(m.offline ? [permission(SYNC_PERMISSION, false, syncRoles(m))] : []),
    ...(platform.includes('platform:tenants') ? [permission('platform:tenants', false, [m.tenancy.platformRole])] : []),
    ...['platform:usage', 'platform:federated', BROADCAST_PERMISSION].filter(name => platform.includes(name)).map(name => permission(name, false, [m.tenancy.platformRole])),
    ...(hasSystemStatus(m) ? [permission(status.permission, false, [status.role])] : []),
    ...(rules ? [permission(rules.permission, false, [rules.role])] : []),
    ...(m.jobs ? [permission(jobs.permission, false, [jobs.role])] : []),
    ...(platform.length ? [`.platform(${strings([m.tenancy.platformRole, ...platform])})`] : []),
    ...(rules ? [`.manageRules(${str(rules.permission)})`] : []),
    ...all.filter(e => e.policy.rows === 'owner').map(e => `.ownRows(${strings([e.kebab, ...e.policy.rowsBypass])})`),
    ...all.flatMap(e => [...e.fields, ...('files' in e ? e.files ?? [] : [])].filter(f => f.access).flatMap(f =>
      // The content type of an image in a column travels with it.
      [f.name, ...('kind' in f && f.kind === 'imageBlob' ? [`${f.name}ContentType`] : [])].flatMap(name => [
        ...(f.access!.read ? [`.readField(${strings([e.kebab, name, ...f.access!.read])})`] : []),
        ...(f.access!.write ? [`.writeField(${strings([e.kebab, name, ...f.access!.write])})`] : []),
      ]))),
  ];
  return java.text(GENERATED_JAVA, `/** The access policies of this service (ADR 0021): what the schema and security.policies in stackfoundry.config.yaml say. */
public final class AccessPolicies {
    private AccessPolicies() {
    }

    /** The policies. OwnPolicies can change them. */
    public static ${set} all() {
        return new ${set}()
${lines.map(line => `            ${line}`).join('\n')};
    }
}`);
}

/** <package>/security/OwnPolicies.java, yours. */
export function ownPoliciesFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.security`, ['AccessPolicies', 'OwnPolicies']);
  const [map, component, permission, extensions] = ['java.util.Map', 'org.springframework.stereotype.Component', `${own}.platform.policy.Permission`, `${own}.platform.policy.PolicyExtensions`].map(name => java.use(name));
  return java.text(SCAFFOLD_JAVA, `/**
 * Changes who holds a permission, or adds permissions for your own routes. An entry replaces the generated one, for example:
 *
 * <pre>
 * Map.of("${m.entities[0]?.kebab ?? 'product'}:read", Permission.of("ROLE_USER", "ROLE_AUDITOR"))
 * </pre>
 *
 * It cannot open a permission to callers without a token: only the schema does that.
 */
@${component}
class OwnPolicies implements ${extensions} {
    @Override
    public ${map}<String, ${permission}> permissions() {
        return ${map}.of();
    }
}`);
}

/** apps/api/Dockerfile.generated: the service and its libraries on a Java runtime, in an image without a shell. */
export function dockerfile(): string {
  return file(`# syntax=docker/dockerfile:1
${GENERATED_HASH}
# Build from the project root: docker build -f apps/api/Dockerfile.generated .
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY apps/api/pom.xml ./
COPY apps/api/src/main ./src/main
RUN --mount=type=cache,target=/root/.m2 mvn -q -B -Dmaven.test.skip=true package
# The libraries apart from the program: they start faster, and a new version of the program does not send them again.
RUN java -Djarmode=tools -jar target/api.jar extract --destination /out

FROM gcr.io/distroless/java21-debian12:nonroot
ENV NODE_ENV=production
COPY --from=build --chown=root:root /out/lib /app/lib
COPY --from=build --chown=root:root /out/api.jar /app/api.jar
WORKDIR /app
USER 65532:65532
EXPOSE 3000
# Commands name the program themselves, such as: java -jar /app/api.jar migrate
ENTRYPOINT []
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["java", "-XX:TieredStopAtLevel=1", "-jar", "/app/api.jar", "health"]
# The heap gets 60% of the memory of the container; the rest is for classes, compiled code, threads and network buffers.
CMD ["java", "-XX:MaxRAMPercentage=60", "-XX:+ExitOnOutOfMemoryError", "-jar", "/app/api.jar"]
`);
}

/** apps/api/Dockerfile.generated.dockerignore */
export function dockerignore(): string {
  return file(`${GENERATED_HASH}
# Applies to docker build -f apps/api/Dockerfile.generated (BuildKit). Only the Maven project is needed.
*
!apps/api
apps/api/target
apps/api/src/test
**/.env
**/.env.*
`);
}
