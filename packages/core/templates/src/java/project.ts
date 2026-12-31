import type { ProjectModel } from '../nest/model.js';
import { BROADCAST_PERMISSION, type BroadcastTarget, broadcastTargets, hasBroadcast } from '../nest/broadcast/model.js';
import { movableTables } from '../nest/disaster-recovery/scripts.js';
import { hasSystemStatus, systemStatusRoute } from '../nest/observability/status.js';
import { ADMIN_PERMISSIONS, platformPermissions } from '../nest/security/security.js';
import { GENERATED_HASH, file } from '../nest/shared/code.js';
import { GENERATED_JAVA, JavaFile, SCAFFOLD_JAVA, call, indent, str, strings } from './code.js';
import { entityClasses } from './entity.js';
import { basePackage, entityPackage } from './names.js';
import { RUNTIME_FILES, RUNTIME_PACKAGE } from './runtime/embedded.js';

/** pom.xml and the platform package with its tests: the runtime that packages/generators/java/runtime develops and tests. */
export function runtimeFiles(m: ProjectModel): Readonly<Record<string, string>> {
  const own = basePackage(m);
  const group = own.slice(0, own.lastIndexOf('.'));
  const folder = (name: string) => name.replaceAll('.', '/');
  return Object.fromEntries(Object.entries(RUNTIME_FILES).map(([path, text]) => [
    path.replace(folder(RUNTIME_PACKAGE), folder(own)),
    (path === 'pom.xml' ? text.replace('<groupId>stackfoundry</groupId>', `<groupId>${group}</groupId>`) : text).replaceAll(RUNTIME_PACKAGE, own),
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
  const java = new JavaFile(`${own}.app`, ['ServiceDefinition', 'OwnRoutes']);
  const [definition, defaults, auth, policies] = ['platform.service.Definition', 'platform.config.Defaults', 'platform.config.AuthMode', 'security.AccessPolicies'].map(name => java.use(`${own}.${name}`));
  const { security } = m;
  const { mode } = m.tenancy;
  const settings = [
    `generator(${str(`${m.generator.name} ${m.generator.version}`)})`,
    `signIn(${auth}.${m.auth.mode.toUpperCase()})`,
    ...(security.corsOrigins.length ? [`corsOrigins(${strings(security.corsOrigins)})`] : []),
    `bodyLimit(${m.bodyLimitBytes})`,
    ...(security.rateLimiting ? [`rateLimit(${security.rateLimitPerMinute}, ${security.level === 'high'})`] : []),
    `auditLog(${security.auditLog})`,
    `metrics(${m.observability.metrics})`,
    ...(hasBroadcast(m) ? ['broadcast(true)'] : []),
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
    ...(hasBroadcast(m) ? [`.${call('broadcasts', broadcastTargets(m).map(target))}`] : []),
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

/** <package>/security/AccessPolicies.java: the same policies as security/policies/access-policies.generated.yaml. */
export function policiesFile(m: ProjectModel): string {
  const own = basePackage(m);
  const java = new JavaFile(`${own}.security`, ['AccessPolicies', 'OwnPolicies']);
  const set = java.use(`${own}.platform.policy.PolicySet`);
  const permission = (name: string, open: boolean, roles: readonly string[]) => `.${open ? 'publicPermission' : 'permission'}(${strings([name, ...roles])})`;
  const status = systemStatusRoute(m);
  const platform = platformPermissions(m);
  const lines = [
    ...m.entities.flatMap(e => e.actions.map(a => permission(`${e.kebab}:${a}`, e.publicActions.includes(a), e.policy.roles[a] ?? []))),
    ...ADMIN_PERMISSIONS.map(name => permission(name, false, ['ROLE_ADMIN'])),
    ...(platform.includes('platform:tenants') ? [permission('platform:tenants', false, [m.tenancy.platformRole])] : []),
    ...['platform:federated', BROADCAST_PERMISSION].filter(name => platform.includes(name)).map(name => permission(name, false, [m.tenancy.platformRole])),
    ...(hasSystemStatus(m) ? [permission(status.permission, false, [status.role])] : []),
    ...(platform.length ? [`.platform(${strings([m.tenancy.platformRole, ...platform])})`] : []),
    ...m.entities.filter(e => e.policy.rows === 'owner').map(e => `.ownRows(${strings([e.kebab, ...e.policy.rowsBypass])})`),
    ...m.entities.flatMap(e => e.fields.filter(f => f.access).flatMap(f =>
      // The content type of an image travels with it.
      [f.name, ...(f.kind === 'imageBlob' ? [`${f.name}ContentType`] : [])].flatMap(name => [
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
CMD ["java", "-XX:MaxRAMPercentage=75", "-XX:+ExitOnOutOfMemoryError", "-jar", "/app/api.jar"]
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
