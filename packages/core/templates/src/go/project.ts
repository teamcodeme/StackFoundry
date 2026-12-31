import type { ProjectModel } from '../nest/model.js';
import { openapiDocument } from '../nest/contracts/contracts.js';
import { hasSystemStatus, systemStatusRoute } from '../nest/observability/status.js';
import { ADMIN_PERMISSIONS, platformPermissions } from '../nest/security/security.js';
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

/** internal/app/app.generated.go */
export function appFile(m: ProjectModel): string {
  const own = modulePath(m);
  const packages = m.entities.map(e => goPackage(e.kebab));
  const definition = block('service.Definition{', pairs([
    ['Defaults', block('config.Defaults{', pairs([
      ['Project', str(m.name)],
      ['Generator', str(`${m.generator.name} ${m.generator.version}`)],
      ['AuthMode', `config.${{ jwt: 'AuthJWT', oidc: 'AuthOIDC', keycloak: 'AuthKeycloak' }[m.auth.mode]}`],
      ['CORSOrigins', whenAny(m.security.corsOrigins, strings)],
      ['BodyLimitBytes', String(m.bodyLimitBytes)],
      ['RateLimit', m.security.rateLimiting ? `config.RateLimitDefaults{Offered: true, Required: ${m.security.level === 'high'}, PerMinute: ${m.security.rateLimitPerMinute}}` : undefined],
      ['AuditLog', when(m.security.auditLog)],
      ['Metrics', when(m.observability.metrics)],
    ]))],
    ['MultiTenant', when(m.tenancy.mode !== 'single')],
    ['Policies', 'security.Policies()'],
    ['Entities', block('[]*record.Entity{', packages.map(name => `${name}.Descriptor(),`))],
    ['Migrations', 'migrations.Files'],
    ['Contract', 'contract.OpenAPI'],
    ['Routes', 'Routes'],
  ]));
  return `${GENERATED_GO}

// Package app puts this service together.
package app

${imports(own, [
    ...['contract', 'database/migrations', 'platform/config', 'platform/record', 'platform/service', 'security'].map(name => `${own}/internal/${name}`),
    ...packages.map(name => `${own}/internal/modules/${m.domain}/${name}`),
  ])}

// Definition is everything that the service has to know about ${m.name}.
func Definition() service.Definition {
	return ${definition.split('\n').join('\n\t')}
}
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

/** internal/security/policies.generated.go: the same policies as security/policies/access-policies.generated.yaml. */
export function policiesFile(m: ProjectModel): string {
  const permission = (open: boolean, roles: readonly string[]) => `{${[open ? 'Public: true' : '', roles.length ? `Roles: ${strings(roles)}` : ''].filter(Boolean).join(', ')}}`;
  const status = systemStatusRoute(m);
  const platform = platformPermissions(m);
  const permissions: Pair[] = [
    ...m.entities.flatMap(e => e.actions.map((a): Pair => [str(`${e.kebab}:${a}`), permission(e.publicActions.includes(a), e.policy.roles[a] ?? [])])),
    ...ADMIN_PERMISSIONS.map((name): Pair => [str(name), permission(false, ['ROLE_ADMIN'])]),
    ...(platform.includes('platform:tenants') ? [[str('platform:tenants'), permission(false, [m.tenancy.platformRole])] as const] : []),
    ...(hasSystemStatus(m) ? [[str(status.permission), permission(false, [status.role])] as const] : []),
  ];
  const owned = m.entities.filter(e => e.policy.rows === 'owner').map((e): Pair => [str(e.kebab), `{${e.policy.rowsBypass.length ? `Bypass: ${strings(e.policy.rowsBypass)}` : ''}}`]);
  const guarded = m.entities.filter(e => e.fields.some(f => f.access)).map((e): Pair => [str(e.kebab), block('{', pairs(e.fields.filter(f => f.access).flatMap(f => {
    const rule = `{${[f.access!.read ? `Read: ${strings(f.access!.read)}` : '', f.access!.write ? `Write: ${strings(f.access!.write)}` : ''].filter(Boolean).join(', ')}}`;
    // The content type of an image travels with it.
    return [f.name, ...(f.kind === 'imageBlob' ? [`${f.name}ContentType`] : [])].map((name): Pair => [str(name), rule]);
  })))]);
  const set = block('policy.Set{', pairs([
    ['Permissions', block('map[string]policy.Permission{', pairs(permissions))],
    ['Rows', whenAny(owned, all => block('map[string]policy.Rows{', pairs(all)))],
    ['Fields', whenAny(guarded, all => block('map[string]map[string]policy.Field{', pairs(all)))],
    ['Platform', whenAny(platform, all => block('&policy.Platform{', pairs([['Role', str(m.tenancy.platformRole)], ['Permissions', strings(all)]])))],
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
