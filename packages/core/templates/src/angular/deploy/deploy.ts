/**
 * Serving the web app (ADR 0018): a static build behind nginx-unprivileged, on the same origin as the API.
 * - /api/ is reverse-proxied to the API, so tokens never cross origins and cookies stay SameSite=Strict.
 * - A strict Content-Security-Policy with a per-request nonce (nginx $request_id substituted into index.html for
 *   Angular's ngCspNonce and Vite's script tags), Trusted Types (Angular's policies; none at all for React), no inline
 *   scripts, no third-party origins except the OIDC issuer.
 * - /runtime-config.json is written at container start from environment variables (no secrets: it is public).
 * - The container runs as uid 101 with a read-only root filesystem; only /tmp is writable.
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_HASH, file } from '../../nest/shared/code.js';
import { stackOf } from '../../nest/shared/stack.js';

/** apps/web/Dockerfile.generated — build with node, serve with nginx-unprivileged. Context: the project root. */
export function webDockerfile(m: ProjectModel): string {
  return file(`# syntax=docker/dockerfile:1
${GENERATED_HASH}
# Build from the project root: docker build -f apps/web/Dockerfile.generated .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
${stackOf(m).language === 'nodejs' ? 'COPY apps/api/package.json apps/api/\n' : ''}COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
# Templates are rendered by the image's entrypoint into /tmp/nginx (envsubst replaces only \${API_UPSTREAM}).
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp/nginx \\
    API_UPSTREAM=http://api:3000
USER root
RUN rm -f /etc/nginx/conf.d/*.conf \\
 && printf 'include /tmp/nginx/*.conf;\\n' > /etc/nginx/conf.d/stackfoundry.conf \\
 && mkdir -p /etc/nginx/templates /etc/nginx/stackfoundry
COPY apps/web/nginx/default.generated.conf.template /etc/nginx/templates/default.conf.template
COPY apps/web/nginx/security-headers.generated.conf /etc/nginx/stackfoundry/security-headers.conf
COPY --chmod=0755 apps/web/nginx/runtime-config.generated.sh /docker-entrypoint.d/15-stackfoundry-runtime-config.sh
COPY --from=build /app/apps/web/${m.frontend?.framework === 'react' ? 'dist' : 'dist/web/browser'} /usr/share/nginx/html
RUN rm -f /usr/share/nginx/html/runtime-config.json && chown -R root:root /usr/share/nginx/html /etc/nginx
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
# ${m.title}: see apps/web/nginx/ for the headers and the proxy.
`);
}

/** apps/web/Dockerfile.generated.dockerignore */
export function webDockerignore(): string {
  return file(`${GENERATED_HASH}
# Applies to docker build -f apps/web/Dockerfile.generated (BuildKit).
**/node_modules
**/dist
**/dist-test
**/.angular
**/.env
**/.env.*
!**/.env.example
.git
.stackfoundry
disaster-recovery/backups
tests/generated/e2e/results
`);
}

/** apps/web/nginx/default.generated.conf.template */
export function nginxTemplate(): string {
  return file(`${GENERATED_HASH}
# Rendered at container start by envsubst (only \${API_UPSTREAM} is replaced; $nginx_variables stay as they are).
server {
  # IPv4 only: an IPv6 socket fails to start where the host has IPv6 disabled. Add "listen [::]:8080;" if you need it.
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  server_tokens off;
  charset utf-8;
  client_max_body_size 16m;

  gzip on;
  gzip_types text/css application/javascript application/json image/svg+xml;

  # Health of the web container itself (the API has /api/health/*).
  location = /healthz {
    access_log off;
    default_type text/plain;
    include /etc/nginx/stackfoundry/security-headers.conf;
    include /tmp/stackfoundry/csp.conf;
    return 200 "ok\\n";
  }

  # Live events over WebSocket (ADR 0041): the upgrade is passed through; the API pings every 25 s.
  location = /api/events/ws {
    proxy_pass \${API_UPSTREAM};
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Request-Id $request_id;
    proxy_read_timeout 60s;
    proxy_buffering off;
  }

  # Same-origin API: the browser never talks to another origin for data.
  location /api/ {
    proxy_pass \${API_UPSTREAM};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Request-Id $request_id;
    proxy_read_timeout 60s;
    proxy_buffering on;
  }

  location = /runtime-config.json {
    alias /tmp/stackfoundry/runtime-config.json;
    default_type application/json;
    include /etc/nginx/stackfoundry/security-headers.conf;
    include /tmp/stackfoundry/csp.conf;
    add_header Cache-Control "no-store" always;
  }

  # Hashed build output: cache for a year.
  location ~* "^/(assets/)?[^/]+-[A-Za-z0-9_-]{8}\\.(js|css)$" {
    include /etc/nginx/stackfoundry/security-headers.conf;
    include /tmp/stackfoundry/csp.conf;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    try_files $uri =404;
  }

  location ~* \\.(js|css|svg|png|jpg|jpeg|gif|webp|ico|woff2?|txt|json|webmanifest)$ {
    include /etc/nginx/stackfoundry/security-headers.conf;
    include /tmp/stackfoundry/csp.conf;
    add_header Cache-Control "public, max-age=3600" always;
    try_files $uri =404;
  }

  # Everything else is the single-page app. index.html gets this request's CSP nonce.
  location / {
    include /etc/nginx/stackfoundry/security-headers.conf;
    include /tmp/stackfoundry/csp.conf;
    add_header Cache-Control "no-store" always;
    sub_filter_once off;
    sub_filter "__CSP_NONCE__" "$request_id";
    try_files $uri /index.html;
  }
}
`);
}

/** apps/web/nginx/security-headers.generated.conf — included in every location (add_header is not inherited). */
export function securityHeaders(): string {
  return file(`${GENERATED_HASH}
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "no-referrer" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" always;
# Ignored by browsers over plain HTTP; effective once a TLS proxy serves this origin.
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
`);
}

/**
 * apps/web/nginx/runtime-config.generated.sh — runs from /docker-entrypoint.d before nginx starts. Writes the
 * public runtime config and the CSP (which needs the OIDC issuer's origin) under /tmp/stackfoundry.
 */
export function runtimeConfigScript(m: ProjectModel): string {
  const oidc = m.auth.mode !== 'jwt';
  return file(`#!/bin/sh
${GENERATED_HASH}
set -eu
out=/tmp/stackfoundry
mkdir -p "$out" /tmp/nginx

json_string() {
  # Values are validated below, so only plain characters reach the JSON.
  printf '"%s"' "$1"
}
${oidc ? `
issuer="\${WEB_OIDC_ISSUER_URL:?WEB_OIDC_ISSUER_URL must be set (e.g. https://sso.example.com/realms/${m.name})}"
client_id="\${WEB_OIDC_CLIENT_ID:-${m.name}-web}"
scope="\${WEB_OIDC_SCOPE:-openid profile email}"
case "$issuer" in
  https://*|http://localhost*|http://127.0.0.1*|http://keycloak*) ;;
  *) echo "WEB_OIDC_ISSUER_URL must use https" >&2; exit 1 ;;
esac
printf '%s' "$issuer" | grep -Eq '^https?://[A-Za-z0-9._:/@%-]+$' || { echo "WEB_OIDC_ISSUER_URL has unexpected characters" >&2; exit 1; }
printf '%s' "$client_id" | grep -Eq '^[A-Za-z0-9._:-]{1,128}$' || { echo "WEB_OIDC_CLIENT_ID has unexpected characters" >&2; exit 1; }
printf '%s' "$scope" | grep -Eq '^[A-Za-z0-9_ :.-]{1,256}$' || { echo "WEB_OIDC_SCOPE has unexpected characters" >&2; exit 1; }
issuer_origin=$(printf '%s' "$issuer" | sed -E 's#^(https?://[^/]+).*#\\1#')
{
  printf '{"authMode":"${m.auth.mode}","oidcIssuer":%s,"oidcClientId":%s,"oidcScope":%s}\\n' \\
    "$(json_string "$issuer")" "$(json_string "$client_id")" "$(json_string "$scope")"
} > "$out/runtime-config.json"
extra_connect=" $issuer_origin"
extra_form=" $issuer_origin"
` : `
printf '{"authMode":"jwt"}\\n' > "$out/runtime-config.json"
extra_connect=""
extra_form=""
`}
# Strict CSP: scripts and styles only from this origin or with this request's nonce; no plugins, no framing.
# $request_id is left for nginx: it is the per-request nonce also written into index.html.
csp="default-src 'self'; script-src 'self' 'nonce-\\$request_id'; style-src 'self' 'nonce-\\$request_id'; img-src 'self' data:; font-src 'self'; connect-src 'self'$extra_connect; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'$extra_form; manifest-src 'self'; worker-src 'self'; require-trusted-types-for 'script'; trusted-types ${m.frontend?.framework === 'react' ? "'none'" : 'angular angular#bundler'}"
printf 'add_header Content-Security-Policy "%s" always;\\n' "$csp" > "$out/csp.conf"
`);
}

/** apps/web/public/runtime-config.json — used by \`ng serve\`; the container writes its own at start. */
export function runtimeConfigJson(m: ProjectModel): string {
  const oidc = m.auth.mode !== 'jwt';
  return file(JSON.stringify(oidc
    ? { authMode: m.auth.mode, oidcIssuer: m.auth.mode === 'keycloak' ? `http://localhost:8080/realms/${m.name}` : 'https://issuer.example.com', oidcClientId: `${m.name}-web`, oidcScope: 'openid profile email' }
    : { authMode: 'jwt' }, null, 2));
}
