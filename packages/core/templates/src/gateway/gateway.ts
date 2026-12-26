/**
 * Gateway topology (P5, ADR 0028): an nginx-unprivileged edge in front of the microservices of a JDL gateway
 * topology. Routing comes from the IR (each entity's owning service), so the gateway never guesses: an unknown path
 * is 404 at the edge. Every service verifies the caller's token itself (the gateway is not a trust boundary for
 * authorization); the gateway adds rate limiting, body limits, request ids and security headers.
 */
import { realmDoc, type RealmModel } from './keycloak.js';
import { GENERATED_HASH, file, lines } from '../nest/shared/code.js';

export interface GatewayServiceModel {
  /** Service name (JDL baseName): the folder `services/<name>/` and the edge alias `<name>-api`. */
  readonly name: string;
  /** Local port (JDL serverPort), used by the topology script for runs outside containers. */
  readonly port: number;
  /** REST resource segments the service serves under /api (e.g. `products`). */
  readonly resources: readonly string[];
}

export interface GatewayModel {
  /** Project (and gateway) name. */
  readonly name: string;
  readonly title: string;
  readonly edgeNetwork: string;
  readonly authMode: string;
  readonly rateLimitPerMinute: number;
  readonly bodyLimitBytes: number;
  readonly services: readonly GatewayServiceModel[];
  /** auth.mode keycloak: the realm import (ADR 0046). */
  readonly realm?: RealmModel | undefined;
}

const envName = (service: string) => `${service.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_UPSTREAM`;
const varName = (service: string) => `$up_${service.replace(/[^A-Za-z0-9]/g, '_').toLowerCase()}`;
/** `set` + variable proxy_pass: names are resolved per request, so the gateway starts before the services. */
const upstream = (service: string, path = '') => lines(
  `    set ${varName(service)} \${${envName(service)}};`,
  `    proxy_pass ${varName(service)}${path};`,
  '    include /etc/nginx/stackfoundry/proxy.conf;',
);
export const upstreamVariable = envName;

/** apps/gateway/Dockerfile.generated — context: the project root. */
export function gatewayDockerfile(g: GatewayModel): string {
  return file(lines(
    '# syntax=docker/dockerfile:1',
    GENERATED_HASH,
    '# Build from the project root: docker build -f apps/gateway/Dockerfile.generated .',
    'FROM nginxinc/nginx-unprivileged:1.29-alpine',
    '# The entrypoint renders the template into /tmp/nginx; envsubst replaces only the upstream variables below.',
    'ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp/nginx \\',
    `    NGINX_ENVSUBST_FILTER='_UPSTREAM$|^GATEWAY_RESOLVER$' \\`,
    '    GATEWAY_RESOLVER=127.0.0.11 \\',
    ...g.services.map((s, i) => `    ${envName(s.name)}=http://${s.name}-api:3000${i < g.services.length - 1 ? ' \\' : ''}`),
    'USER root',
    'RUN rm -f /etc/nginx/conf.d/*.conf \\',
    " && printf 'include /tmp/nginx/*.conf;\\n' > /etc/nginx/conf.d/stackfoundry.conf \\",
    ' && mkdir -p /etc/nginx/templates /etc/nginx/stackfoundry \\',
    "  # /tmp is a fresh tmpfs (read-only root): create the render directory before the template step runs.",
    " && printf '#!/bin/sh\\nmkdir -p /tmp/nginx\\n' > /docker-entrypoint.d/05-stackfoundry-dirs.sh \\",
    ' && chmod 0755 /docker-entrypoint.d/05-stackfoundry-dirs.sh',
    'COPY apps/gateway/nginx/gateway.generated.conf.template /etc/nginx/templates/gateway.conf.template',
    'COPY apps/gateway/nginx/security-headers.generated.conf /etc/nginx/stackfoundry/security-headers.conf',
    'COPY apps/gateway/nginx/proxy.generated.conf /etc/nginx/stackfoundry/proxy.conf',
    'RUN chown -R root:root /etc/nginx',
    'USER 101',
    'EXPOSE 8080',
    'HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1',
  ));
}

/** apps/gateway/nginx/security-headers.generated.conf — API responses only (no HTML is served). */
export function gatewaySecurityHeaders(): string {
  return file(`${GENERATED_HASH}
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "no-referrer" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Content-Security-Policy "default-src 'none'; frame-ancestors 'none'" always;
add_header X-Request-Id $request_id always;
# Ignored by clients over plain HTTP; effective once a TLS proxy or ingress serves this origin.
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
`);
}

/** apps/gateway/nginx/gateway.generated.conf.template — one location per resource, from the IR. */
export function gatewayNginxTemplate(g: GatewayModel): string {
  const routes = g.services.flatMap(s => s.resources.map(r => lines(
    `  # ${r}: owned by ${s.name}`,
    `  location ~ ^/api/${r}(/|$) {`,
    '    limit_req zone=api burst=20 nodelay;',
    '    include /etc/nginx/stackfoundry/security-headers.conf;',
    upstream(s.name),
    '  }',
  )));
  const health = g.services.map(s => lines(
    ...(['live', 'ready'] as const).map(kind => lines(
      `  location = /api/services/${s.name}/health/${kind} {`,
      '    include /etc/nginx/stackfoundry/security-headers.conf;',
      upstream(s.name, `/api/health/${kind}`),
      '  }',
    )),
    `  # ${s.name}'s admin API (policies, simulation, audit history); the service checks the admin role.`,
    `  location /api/services/${s.name}/admin/ {`,
    '    limit_req zone=api burst=10 nodelay;',
    '    include /etc/nginx/stackfoundry/security-headers.conf;',
    `    rewrite ^/api/services/${s.name}/admin/(.*)$ /api/admin/$1 break;`,
    upstream(s.name),
    '  }',
  ));
  return file(lines(
    GENERATED_HASH,
    `# ${g.title} gateway. Rendered at container start by envsubst (only *_UPSTREAM and GATEWAY_RESOLVER are replaced).`,
    '# Routes come from the schema: each entity is served by the service that owns it (ADR 0027).',
    `limit_req_zone $binary_remote_addr zone=api:10m rate=${Math.max(1, Math.round(g.rateLimitPerMinute))}r/m;`,
    'limit_req_status 429;',
    '',
    'server {',
    '  listen 8080;',
    '  server_name _;',
    '  server_tokens off;',
    '  # Container DNS (Docker: 127.0.0.11; Kubernetes: the cluster DNS service, via GATEWAY_RESOLVER).',
    '  resolver ${GATEWAY_RESOLVER} valid=10s ipv6=off;',
    `  client_max_body_size ${g.bodyLimitBytes};`,
    '  proxy_intercept_errors off;',
    '  # A service that cannot be reached (down, restarting, not resolvable) answers 503 problem+json with Retry-After;',
    '  # the other services keep working. Errors a service returns itself pass through unchanged.',
    '  error_page 502 504 = @service_unavailable;',
    '',
    '  location @service_unavailable {',
    '    default_type application/problem+json;',
    '    include /etc/nginx/stackfoundry/security-headers.conf;',
    '    add_header Retry-After 5 always;',
    `    return 503 '{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"The service behind this route is unavailable. Try again later."}';`,
    '  }',
    '',
    '  location = /healthz {',
    '    access_log off;',
    '    default_type text/plain;',
    '    include /etc/nginx/stackfoundry/security-headers.conf;',
    '    return 200 "ok\\n";',
    '  }',
    '',
    ...routes,
    '',
    ...health,
    '',
    '  # Anything else (including /api/docs of the services and unknown resources) is not exposed.',
    '  location / {',
    '    default_type application/problem+json;',
    '    include /etc/nginx/stackfoundry/security-headers.conf;',
    `    return 404 '{"type":"about:blank","title":"Not Found","status":404}';`,
    '  }',
    '}',
  ));
}

/** apps/gateway/nginx/proxy.generated.conf — shared proxy settings. */
export function gatewayProxyConf(): string {
  return file(`${GENERATED_HASH}
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host $host;
proxy_set_header X-Request-Id $request_id;
proxy_set_header Connection "";
proxy_connect_timeout 5s;
proxy_read_timeout 60s;
proxy_buffering on;
`);
}

/** infrastructure/docker/compose.generated.yaml — the gateway and the shared edge network. */
export function gatewayCompose(g: GatewayModel): string {
  return file(lines(
    GENERATED_HASH,
    '# The gateway and the edge network. Each service runs from its own compose file (services/<service>/infrastructure/',
    '# docker/compose.generated.yaml) and joins the edge network with its API only; databases stay private to each service.',
    '# Start everything in order with infrastructure/docker/topology.generated.sh up.',
    `name: ${g.name}`,
    'services:',
    '  gateway:',
    '    build:',
    '      context: ../..',
    '      dockerfile: apps/gateway/Dockerfile.generated',
    '    restart: unless-stopped',
    '    ports:',
    '      - 127.0.0.1:8080:8080',
    '    networks: [edge]',
    '    read_only: true',
    '    tmpfs:',
    '      - /tmp',
    '    cap_drop:',
    '      - ALL',
    '    security_opt:',
    '      - no-new-privileges:true',
    '    deploy:',
    '      resources:',
    '        limits:',
    '          memory: 128m',
    '',
    'networks:',
    '  edge:',
    `    name: ${g.edgeNetwork}`,
  ));
}

/** infrastructure/docker/topology.generated.sh — start or stop the whole topology in a safe order. */
export function topologyScript(g: GatewayModel): string {
  const names = g.services.map(s => s.name).join(' ');
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Usage: topology.generated.sh up|down|ps
# up: the edge network and gateway first, then every service (each with its own .env in services/<service>/).
set -euo pipefail
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/../.." && pwd)"
SERVICES=(${names})
cmd="\${1:-}"
# Compose reads .env only from the current directory, so each call names its own file when it exists.
env_args() { [ -f "$1" ] && printf '%s\\n' --env-file "$1" || true; }
compose_root() { local a; mapfile -t a < <(env_args "$ROOT/.env"); docker compose \${a[@]+"\${a[@]}"} -f "$ROOT/infrastructure/docker/compose.generated.yaml" "$@"; }
compose_service() { local s="$1" a; shift; mapfile -t a < <(env_args "$ROOT/services/$s/.env"); docker compose \${a[@]+"\${a[@]}"} -f "$ROOT/services/$s/infrastructure/docker/compose.generated.yaml" "$@"; }
case "$cmd" in
  up)
    for s in "\${SERVICES[@]}"; do
      [ -f "$ROOT/services/$s/.env" ] || { echo "services/$s/.env is missing: copy services/$s/.env.example and fill in the secrets" >&2; exit 1; }
    done
    compose_root up -d --build
    for s in "\${SERVICES[@]}"; do compose_service "$s" up -d --build; done
    ;;
  down)
    for s in "\${SERVICES[@]}"; do compose_service "$s" down; done
    compose_root down
    ;;
  ps)
    compose_root ps
    for s in "\${SERVICES[@]}"; do compose_service "$s" ps; done
    ;;
  *) echo "usage: $0 up|down|ps" >&2; exit 2 ;;
esac
`);
}

/** tests/generated/gateway/smoke.generated.sh — checks a running gateway: routing, auth at the service, limits. */
export function gatewaySmokeTest(g: GatewayModel): string {
  const first = g.services.find(s => s.resources.length) ?? g.services[0]!;
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Usage: GATEWAY_URL=http://127.0.0.1:8080 bash tests/generated/gateway/smoke.generated.sh
set -euo pipefail
URL="\${GATEWAY_URL:-http://127.0.0.1:8080}"
fail=0
check() { # name expected-status curl-args...
  local name="$1" want="$2"; shift 2
  local got; got="$(curl -s -o /dev/null -w '%{http_code}' "$@" || true)"
  if [ "$got" = "$want" ]; then echo "ok - $name"; else echo "not ok - $name (got $got, want $want)"; fail=1; fi
}
check 'gateway health' 200 "$URL/healthz"
${g.services.map(s => `check '${s.name} is reachable through the gateway' 200 "$URL/api/services/${s.name}/health/live"`).join('\n')}
${g.services.flatMap(s => s.resources.map(r => `check '${r} is routed to ${s.name}, which requires a token' 401 "$URL/api/${r}"`)).join('\n')}
check 'unknown paths stop at the gateway' 404 "$URL/api/not-a-resource"
check 'service API docs are not exposed' 404 "$URL/api/docs"
check 'oversized bodies are refused' 413 -X POST -H 'Content-Type: application/json' --data-binary @<(head -c $((${g.bodyLimitBytes} + 1024)) /dev/zero | tr '\\0' 'a') "$URL/api/${first.resources[0] ?? 'x'}"
headers="$(curl -s -D - -o /dev/null "$URL/healthz")"
for h in X-Content-Type-Options X-Frame-Options Content-Security-Policy X-Request-Id; do
  if grep -qi "^$h:" <<<"$headers"; then echo "ok - header $h"; else echo "not ok - header $h"; fail=1; fi
done
exit $fail
`);
}

/** tests/generated/gateway/partial-failure.generated.sh — run while one service is down. */
export function gatewayPartialFailureTest(g: GatewayModel): string {
  const cases = g.services.map(s => {
    const own = s.resources.map(r => `      check '${r} answers 503 quickly while ${s.name} is down' 503 "$URL/api/${r}"`);
    const others = g.services.filter(o => o.name !== s.name).flatMap(o => [
      `      check '${o.name} stays healthy through the gateway' 200 "$URL/api/services/${o.name}/health/live"`,
      ...o.resources.map(r => `      check '${r} is still routed to ${o.name}' 401 "$URL/api/${r}"`),
    ]);
    return [`    ${s.name})`, `      check '${s.name} health reports it down' 503 "$URL/api/services/${s.name}/health/live"`, ...own, ...others, '      ;;'].join('\n');
  }).join('\n');
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Partial failure through the gateway (ADR 0043). Stop one service, then run:
#   GATEWAY_URL=http://127.0.0.1:8080 bash tests/generated/gateway/partial-failure.generated.sh <service>
# The stopped service's routes must fail fast with 503 problem+json and Retry-After; every other service must keep
# answering. Start the service again and run smoke.generated.sh to check recovery.
set -euo pipefail
URL="\${GATEWAY_URL:-http://127.0.0.1:8080}"
DOWN="\${1:?usage: partial-failure.generated.sh <${g.services.map(s => s.name).join('|')}>}"
fail=0
check() { # name expected-status url
  local name="$1" want="$2" url="$3"
  local out got took
  out="$(curl -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 15 "$url" || true)"
  got="\${out%% *}"; took="\${out##* }"
  # Fast means well under the 60 s read timeout: the gateway gives up on connecting after 5 s.
  if [ "$got" = "$want" ] && awk -v t="$took" 'BEGIN { exit !(t < 7) }'; then echo "ok - $name ($took s)"; else echo "not ok - $name (got $got in $took s, want $want)"; fail=1; fi
}
case "$DOWN" in
${cases}
    *) echo "unknown service $DOWN" >&2; exit 64 ;;
esac
body="$(curl -s -D /tmp/partial-failure.headers "$URL/api/services/$DOWN/health/live" || true)"
if grep -q '"status":503' <<<"$body" && grep -qi '^Retry-After: 5' /tmp/partial-failure.headers && grep -qi '^Content-Type: application/problem+json' /tmp/partial-failure.headers; then
  echo "ok - the 503 is problem+json with Retry-After"
else
  echo "not ok - the 503 is problem+json with Retry-After"; fail=1
fi
exit $fail
`);
}

/** docs/topology.generated.md */
export function topologyDoc(g: GatewayModel): string {
  return file(lines(
    `# ${g.title}: services and routes`,
    '',
    'Generated by StackFoundry from the JDL application blocks (ADR 0027, ADR 0028). Do not edit: rewritten on every generation.',
    '',
    '| Service | Folder | Local port | Resources under /api |',
    '|---|---|---|---|',
    ...g.services.map(s => `| ${s.name} | \`services/${s.name}/\` | ${s.port} | ${s.resources.map(r => `\`${r}\``).join(', ') || '(none)'} |`),
    '',
    '## How it fits together',
    '',
    `- \`apps/gateway/\`: nginx edge on port 8080. It routes each resource to its owning service, limits requests (${g.rateLimitPerMinute}/min per client) and bodies, and adds security headers. Unknown paths are 404 at the edge.`,
    `- Every service is a complete StackFoundry project: its own PostgreSQL database, migrations, security baseline, disaster recovery plan, backups, restore scripts and tests. Run \`stackfoundry plan\` at the project root to regenerate all of them together.`,
    `- Auth (\`${g.authMode}\`): every service verifies the caller's token itself; the gateway does not make authorization decisions.`,
    '- Service health: `/api/services/<service>/health/live|ready`. Service admin APIs: `/api/services/<service>/admin/`.',
    '- Relationships never cross services (NK3019); reference another service\'s records by id.',
    '',
    '## Run it',
    '',
    '1. For each service: `cp services/<service>/.env.example services/<service>/.env` and fill in its secrets.',
    '2. `bash infrastructure/docker/topology.generated.sh up` (the gateway and edge network first, then every service).',
    '3. `GATEWAY_URL=http://127.0.0.1:8080 bash tests/generated/gateway/smoke.generated.sh`.',
    '4. Partial failure: stop one service, run `bash tests/generated/gateway/partial-failure.generated.sh <service>` (its',
    '   routes answer 503 with Retry-After, the others keep working), start it again and rerun the smoke test.',
    ...(g.realm ? ['', ...realmDoc(g.realm)] : []),
  ));
}

/**
 * GitHub only runs workflows from the repository root, so each service's generated workflows are moved to
 * `.github/workflows/<service>-<file>` and run inside `services/<service>/` (top-level `defaults.run`).
 */
export function serviceWorkflow(text: string, service: string): string {
  let out = text.replace(/^name: (.+)$/m, `name: ${service} $1`);
  out = out.replace(/group: ([a-z-]+)-\$\{\{/g, `group: ${service}-$1-\${{`);
  const defaults = `defaults:\n  run:\n    working-directory: services/${service}\n`;
  out = out.includes('\njobs:\n') ? out.replace('\njobs:\n', `\n${defaults}jobs:\n`) : out + defaults;
  return out;
}

/** .github/workflows/gateway.generated.yml — the gateway configuration must load in nginx. */
export function gatewayWorkflow(g: GatewayModel): string {
  return file(`${GENERATED_HASH}
name: ${g.name} gateway
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  gateway-config:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          persist-credentials: false
      - name: Build the gateway image and check its nginx configuration
        run: |
          docker build -f apps/gateway/Dockerfile.generated -t ${g.name}-gateway:ci .
          docker run --rm ${g.name}-gateway:ci sh -c '/docker-entrypoint.sh nginx -t'
      - name: Shell scripts
        run: shellcheck -S warning infrastructure/docker/topology.generated.sh tests/generated/gateway/smoke.generated.sh tests/generated/gateway/partial-failure.generated.sh
`);
}
