/**
 * Everything around the chart (P5, ADR 0029): the namespace with Pod Security labels, a kind cluster for local and
 * CI runs (with throwaway in-cluster databases that are for testing only), the script that brings it all up and
 * checks it, the CI workflow and the operator documentation.
 */
import { GENERATED_HASH, file, lines } from '../nest/shared/code.js';
import type { KubernetesModel } from './model.js';

const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4';
export const KIND_VERSION = 'v0.31.0';
export const KIND_SHA256 = 'eb244cbafcc157dff60cf68693c14c9a75c4e6e6fedaf9cd71c58117cb93e3fa';
export const KUBECONFORM_VERSION = 'v0.7.0';
export const KUBECONFORM_SHA256 = 'c31518ddd122663b3f3aa874cfe8178cb0988de944f29c74a0b9260920d115d3';
const POSTGRES_IMAGE = 'postgres:17-alpine';

/** deploy/kubernetes/namespace.generated.yaml — Pod Security "restricted" is enforced, not just audited. */
export function namespaceYaml(k: KubernetesModel): string {
  return file(lines(
    GENERATED_HASH,
    '# Apply before installing the chart: kubectl apply -f deploy/kubernetes/namespace.generated.yaml',
    'apiVersion: v1',
    'kind: Namespace',
    'metadata:',
    `  name: ${k.name}`,
    '  labels:',
    '    pod-security.kubernetes.io/enforce: restricted',
    '    pod-security.kubernetes.io/enforce-version: latest',
    '    pod-security.kubernetes.io/audit: restricted',
    '    pod-security.kubernetes.io/warn: restricted',
  ));
}

/** deploy/kind/kind-config.generated.yaml */
export function kindConfig(k: KubernetesModel): string {
  return file(lines(
    GENERATED_HASH,
    `# Local and CI cluster for ${k.title}. kind's default CNI enforces NetworkPolicies (kind v0.24 and later).`,
    'kind: Cluster',
    'apiVersion: kind.x-k8s.io/v1alpha4',
    'nodes:',
    '  - role: control-plane',
    '  - role: worker',
  ));
}

/**
 * deploy/kind/databases.generated.yaml — TEST ONLY: one throwaway PostgreSQL per database (emptyDir storage), run
 * under the same Pod Security and NetworkPolicy rules as the application. Production uses a managed or operated
 * PostgreSQL with backups, PITR and TLS (see docs/kubernetes.generated.md).
 */
export function kindDatabases(k: KubernetesModel): string {
  const docs = k.databases.map(db => lines(
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: postgres-${db.name}`,
    `  labels: { stackfoundry.io/database: ${db.name}, stackfoundry.io/test-only: "true" }`,
    'spec:',
    '  replicas: 1',
    '  strategy: { type: Recreate }',
    `  selector: { matchLabels: { stackfoundry.io/database: ${db.name} } }`,
    '  template:',
    `    metadata: { labels: { stackfoundry.io/database: ${db.name}, stackfoundry.io/test-only: "true" } }`,
    '    spec:',
    '      automountServiceAccountToken: false',
    '      enableServiceLinks: false',
    '      securityContext: { runAsNonRoot: true, runAsUser: 70, runAsGroup: 70, fsGroup: 70, seccompProfile: { type: RuntimeDefault } }',
    '      containers:',
    '        - name: postgres',
    `          image: ${POSTGRES_IMAGE}`,
    '          imagePullPolicy: IfNotPresent',
    '          args: [-c, password_encryption=scram-sha-256]',
    '          env:',
    '            - { name: PGDATA, value: /var/lib/postgresql/data/pgdata }',
    '            - { name: POSTGRES_INITDB_ARGS, value: --auth-host=scram-sha-256 --data-checksums }',
    `            - { name: POSTGRES_DB, value: ${db.name.replace(/-/g, '_')} }`,
    `            - { name: APP_DB_NAME, value: ${db.name.replace(/-/g, '_')} }`,
    `          envFrom: [{ secretRef: { name: postgres-${db.name} } }]`,
    '          ports: [{ name: postgres, containerPort: 5432 }]',
    '          readinessProbe:',
    '            exec: { command: [sh, -c, pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" -h 127.0.0.1] }',
    '            periodSeconds: 3',
    '          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }',
    '          resources: { requests: { cpu: 50m, memory: 128Mi }, limits: { memory: 512Mi } }',
    '          volumeMounts:',
    '            - { name: data, mountPath: /var/lib/postgresql/data }',
    '            - { name: run, mountPath: /var/run/postgresql }',
    '            - { name: tmp, mountPath: /tmp }',
    '            - { name: init, mountPath: /docker-entrypoint-initdb.d, readOnly: true }',
    '      volumes:',
    '        - { name: data, emptyDir: {} }',
    '        - { name: run, emptyDir: {} }',
    '        - { name: tmp, emptyDir: {} }',
    `        - { name: init, configMap: { name: postgres-${db.name}-init, defaultMode: 0555 } }`,
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: postgres-${db.name}`,
    'spec:',
    `  selector: { stackfoundry.io/database: ${db.name} }`,
    '  ports: [{ name: postgres, port: 5432, targetPort: postgres }]',
    '---',
    '# Only the API, its migration Job and its tenant provisioner (label stackfoundry.io/database-client) reach it.',
    'apiVersion: networking.k8s.io/v1',
    'kind: NetworkPolicy',
    'metadata:',
    `  name: postgres-${db.name}`,
    'spec:',
    `  podSelector: { matchLabels: { stackfoundry.io/database: ${db.name} } }`,
    '  policyTypes: [Ingress, Egress]',
    '  ingress:',
    `    - from: [{ podSelector: { matchLabels: { stackfoundry.io/database-client: ${db.name} } } }]`,
    '      ports: [{ protocol: TCP, port: 5432 }]',
  ));
  const caches = k.components.filter(c => c.cache).map(c => lines(
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: cache-${c.name}`,
    `  labels: { stackfoundry.io/cache: ${c.name}, stackfoundry.io/test-only: "true" }`,
    'spec:',
    '  replicas: 1',
    `  selector: { matchLabels: { stackfoundry.io/cache: ${c.name} } }`,
    '  template:',
    `    metadata: { labels: { stackfoundry.io/cache: ${c.name}, stackfoundry.io/test-only: "true" } }`,
    '    spec:',
    '      automountServiceAccountToken: false',
    '      enableServiceLinks: false',
    '      securityContext: { runAsNonRoot: true, runAsUser: 999, runAsGroup: 999, seccompProfile: { type: RuntimeDefault } }',
    '      containers:',
    '        - name: cache',
    `          image: ${c.cache === 'valkey' ? 'valkey/valkey:8.1-alpine' : 'redis:8.2-alpine'}`,
    '          imagePullPolicy: IfNotPresent',
    `          command: [sh, -c, 'exec ${c.cache === 'valkey' ? 'valkey-server' : 'redis-server'} --requirepass "$CACHE_PASSWORD" --save "" --appendonly no --maxmemory 128mb --maxmemory-policy allkeys-lru']`,
    `          env: [{ name: CACHE_PASSWORD, valueFrom: { secretKeyRef: { name: cache-${c.name}, key: CACHE_PASSWORD } } }]`,
    '          ports: [{ name: redis, containerPort: 6379 }]',
    '          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }',
    '          resources: { requests: { cpu: 20m, memory: 64Mi }, limits: { memory: 192Mi } }',
    '          volumeMounts: [{ name: data, mountPath: /data }]',
    '      volumes: [{ name: data, emptyDir: {} }]',
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: cache-${c.name}`,
    'spec:',
    `  selector: { stackfoundry.io/cache: ${c.name} }`,
    '  ports: [{ name: redis, port: 6379, targetPort: redis }]',
    '---',
    'apiVersion: networking.k8s.io/v1',
    'kind: NetworkPolicy',
    'metadata:',
    `  name: cache-${c.name}`,
    'spec:',
    `  podSelector: { matchLabels: { stackfoundry.io/cache: ${c.name} } }`,
    '  policyTypes: [Ingress, Egress]',
    '  ingress:',
    `    - from: [{ podSelector: { matchLabels: { stackfoundry.io/cache-client: ${c.name} } } }]`,
    '      ports: [{ protocol: TCP, port: 6379 }]',
  ));
  return file(lines(
    GENERATED_HASH,
    '# TEST ONLY (kind): throwaway stores with no persistence or backups. Never use these in a real environment.',
    ...docs,
    ...caches,
  ));
}

/** Secret entries the kind script creates for one API component, as shell lines. */
function kindSecrets(k: KubernetesModel): string {
  return k.components.filter(c => c.role === 'api').map(c => {
    const db = c.database!;
    const dbName = db.replace(/-/g, '_');
    const pairs = [
      `DATABASE_URL="postgres://app:$app_pw@postgres-${db}:5432/${dbName}"`,
      ...c.secretKeys.filter(key => key !== 'DATABASE_URL').map(key => {
        if (key === 'JWT_SECRET') return 'JWT_SECRET="$(rand 48)"';
        if (key === 'CACHE_URL') return `CACHE_URL="redis://:$cache_pw@cache-${c.name}:6379"`;
        if (key === 'CACHE_ENCRYPTION_KEY') return 'CACHE_ENCRYPTION_KEY="$(openssl rand -base64 32)"';
        if (key === 'OIDC_ISSUER_URL') return `OIDC_ISSUER_URL="\${OIDC_ISSUER_URL:-https://idp.example.invalid/realms/${k.name}}"`;
        return `${key}="\${${key}:-}"`;
      }),
    ];
    return lines(
      `  # ${c.name}`,
      '  owner_pw="$(rand 24)"; app_pw="$(rand 24)"',
      c.cache ? '  cache_pw="$(rand 24)"' : undefined,
      `  kubectl -n "$NS" create configmap postgres-${db}-init --from-file=10-app-role.sh=${k.databases.find(d => d.name === db)!.initScript} --dry-run=client -o yaml | kubectl apply -f -`,
      `  secret postgres-${db} POSTGRES_USER=postgres POSTGRES_PASSWORD="$owner_pw" APP_DB_PASSWORD="$app_pw"`,
      `  secret ${c.name}-migrate-secrets DATABASE_URL="postgres://postgres:$owner_pw@postgres-${db}:5432/${dbName}"`,
      c.cache ? `  secret cache-${c.name} CACHE_PASSWORD="$cache_pw"` : undefined,
      `  secret ${c.name}-secrets ${pairs.join(' ')}`,
    );
  }).join('\n');
}

/** deploy/kind/up.generated.sh — create a kind cluster, deploy the chart with test databases, check it, tear down. */
export function kindScript(k: KubernetesModel): string {
  const images = k.components.map(c => `  build ${c.name} ${c.image} ${c.dockerfile} ${c.context}`).join('\n');
  const apis = k.components.filter(c => c.role === 'api');
  const firstApi = apis[0]!;
  const entry = k.components.find(c => c.name === k.entry)!;
  const singleChecks = k.smoke ? '' : lines(
    `  expect 'health' 200 "$URL/api/health/live"`,
    k.sampleResource ? `  expect '/api/${k.sampleResource} needs a token' 401 "$URL/api/${k.sampleResource}"` : undefined,
    "  expect 'unknown paths' 404 \"$URL/api/not-a-resource\"",
  );
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Deploys ${k.title} to a local kind cluster with throwaway databases and checks it: health, routing, auth at the
# API, and that NetworkPolicies block everything not explicitly allowed.
#   bash deploy/kind/up.generated.sh up       # create cluster, build images, install, check
#   bash deploy/kind/up.generated.sh check    # re-run the checks
#   bash deploy/kind/up.generated.sh down     # delete the cluster
# Needs docker, kind, kubectl, helm and openssl. Secrets are random per run and exist only in the cluster.
set -euo pipefail
cd "$(dirname "$0")/../.."
CLUSTER="\${KIND_CLUSTER:-${k.name}}"
NS=${k.name}
RELEASE=${k.name}
TAG="\${IMAGE_TAG:-dev}"
PORT="\${LOCAL_PORT:-18080}"

rand() { openssl rand -hex "$1"; }
secret() { # name key=value...
  local name="$1"; shift
  local args=(); for kv in "$@"; do args+=(--from-literal="$kv"); done
  kubectl -n "$NS" create secret generic "$name" "\${args[@]}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}
build() { # component image dockerfile context
  docker build -q -f "$3" -t "$2:$TAG" "$4" >/dev/null
  kind load docker-image "$2:$TAG" --name "$CLUSTER" >/dev/null
  echo "image $2:$TAG"
}

up() {
  kind get clusters | grep -qx "$CLUSTER" || kind create cluster --name "$CLUSTER" --config deploy/kind/kind-config.generated.yaml --wait 120s
  kubectl config use-context "kind-$CLUSTER" >/dev/null
${images}
  kubectl apply -f deploy/kubernetes/namespace.generated.yaml
  if ! kubectl -n "$NS" get secret ${firstApi.name}-secrets >/dev/null 2>&1; then
${kindSecrets(k)}
  fi
  kubectl -n "$NS" apply -f deploy/kind/databases.generated.yaml
  kubectl -n "$NS" wait --for=condition=available deploy -l stackfoundry.io/test-only=true --timeout=180s
  helm upgrade --install "$RELEASE" deploy/helm/${k.name} -n "$NS" \\
    --set global.imageTag="$TAG" --set global.singleReplica=true \\
${apis.map(c => `    --set components.${c.name}.env.DATABASE_SSL=false --set components.${c.name}.env.DATABASE_SSL_EXEMPT_PRIVATE_NETWORK=true${c.cache ? ` --set components.${c.name}.env.CACHE_TLS_EXEMPT_PRIVATE_NETWORK=true` : ''} \\`).join('\n')}
    --wait --timeout 6m
  check
}

check() {
  kubectl -n "$NS" port-forward svc/${k.entry} "$PORT:${entry.port}" >/tmp/${k.name}-port-forward.log 2>&1 &
  # Global, not local: the EXIT trap runs after check() has returned (a RETURN trap would fire for every function).
  PORT_FORWARD_PID=$!; trap 'kill "$PORT_FORWARD_PID" 2>/dev/null || true' EXIT
  for _ in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 1; done
  local URL="http://127.0.0.1:$PORT" fail=0
  expect() { local name="$1" want="$2"; shift 2; local got; got="$(curl -s -o /dev/null -w '%{http_code}' "$@" || true)"
    if [ "$got" = "$want" ]; then echo "ok - $name"; else echo "not ok - $name (got $got, want $want)"; fail=1; fi; }
${k.smoke ? `  ${k.smoke.env}="$URL" bash ${k.smoke.script} || fail=1` : singleChecks}
  # NetworkPolicies: a pod that is not part of the release reaches nothing.
  if kubectl -n "$NS" run sf-netpol-probe --rm -i --restart=Never --quiet --image=${POSTGRES_IMAGE} --image-pull-policy=IfNotPresent \\
    --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":70,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"probe","image":"${POSTGRES_IMAGE}","command":["sh","-c","wget -q -T 3 -O- http://${firstApi.name}:3000/api/health/live"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' >/dev/null 2>&1
  then echo "not ok - a pod outside the release reached ${firstApi.name}"; fail=1; else echo "ok - pods outside the release are denied"; fi
${entry.database === undefined ? `  # ${entry.name} has no database: it must not reach one.
  local rc=0
  kubectl -n "$NS" exec deploy/${entry.name} -- sh -c 'command -v nc >/dev/null || exit 3; nc -z -w 3 postgres-${firstApi.database} 5432' >/dev/null 2>&1 || rc=$?
  case $rc in
    0) echo "not ok - ${entry.name} reached a database"; fail=1 ;;
    3) echo "ok - # SKIP ${entry.name} has no nc to probe with" ;;
    *) echo "ok - ${entry.name} cannot reach the database" ;;
  esac
` : ''}  kill "$PORT_FORWARD_PID" 2>/dev/null || true
  return $fail
}

down() { kind delete cluster --name "$CLUSTER"; }

case "\${1:-up}" in
  up) up ;;
  check) kubectl config use-context "kind-$CLUSTER" >/dev/null; check ;;
  down) down ;;
  *) echo "usage: $0 up|check|down" >&2; exit 2 ;;
esac
`);
}

/** .github/workflows/kubernetes.generated.yml — chart checks on every change, kind deploy with smoke tests. */
export function kubernetesWorkflow(k: KubernetesModel): string {
  return file(`${GENERATED_HASH}
name: kubernetes
on:
  push:
    branches: [main, development]
  pull_request:
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: kubernetes-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  chart:
    name: Helm chart (lint, render, schema check)
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: ${CHECKOUT}
      - name: kubeconform ${KUBECONFORM_VERSION}
        run: |
          curl -fsSLo /tmp/kubeconform.tgz https://github.com/yannh/kubeconform/releases/download/${KUBECONFORM_VERSION}/kubeconform-linux-amd64.tar.gz
          echo "${KUBECONFORM_SHA256}  /tmp/kubeconform.tgz" | sha256sum -c -
          tar -xzf /tmp/kubeconform.tgz -C /tmp kubeconform
      - name: Lint and render
        run: |
          helm lint deploy/helm/${k.name} --set global.imageTag=ci
          helm template ${k.name} deploy/helm/${k.name} -n ${k.name} --kube-version 1.33.0 --set global.imageTag=ci > /tmp/rendered.yaml
          /tmp/kubeconform -strict -summary -skip ExternalSecret /tmp/rendered.yaml deploy/kubernetes/namespace.generated.yaml
      - name: The chart refuses unsafe settings
        run: |
          if helm template x deploy/helm/${k.name} --kube-version 1.33.0 --set global.imageTag=latest >/dev/null 2>&1; then echo "the chart accepted an unsafe setting: --set global.imageTag=latest"; exit 1; fi
          if helm template x deploy/helm/${k.name} --kube-version 1.33.0 --set global.imageTag=ci --set ingress.enabled=true --set ingress.host=app.example.com >/dev/null 2>&1; then echo "the chart accepted an unsafe setting: --set global.imageTag=ci --set ingress.enabled=true --set ingress.host=app.example.com"; exit 1; fi
  kind:
    name: Deploy to kind and check
    needs: chart
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
      - name: kind ${KIND_VERSION}
        run: |
          curl -fsSLo /tmp/kind https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-amd64
          echo "${KIND_SHA256}  /tmp/kind" | sha256sum -c -
          sudo install -m 0755 /tmp/kind /usr/local/bin/kind
      - name: Deploy and check
        run: bash deploy/kind/up.generated.sh up
      - name: Diagnostics
        if: failure()
        run: |
          kubectl -n ${k.name} get all,networkpolicy,events -o wide || true
          kubectl -n ${k.name} logs -l app.kubernetes.io/instance=${k.name} --all-containers --tail=200 || true
`);
}

/** docs/kubernetes.generated.md */
export function kubernetesDoc(k: KubernetesModel): string {
  const external = k.secretsProvider !== 'kubernetes' && k.secretsProvider !== 'env';
  return file(lines(
    `# ${k.title} on Kubernetes`,
    '',
    `The Helm chart is in \`deploy/helm/${k.name}/\`. Its templates are the same for every StackFoundry project; what is`,
    'specific to this project is in `values.yaml`. Keep your environment settings in your own values file, outside',
    '`deploy/helm/` (for example `deploy/values/production.yaml`), and install with `-f`. Never edit generated files.',
    '',
    '## Components',
    '',
    '| Component | Role | Port | Reached by | Reaches |',
    '| --- | --- | --- | --- | --- |',
    ...k.components.map(c => `| ${c.name} | ${c.role} | ${c.port} | ${[c.exposed && c.name === k.entry ? 'ingress' : undefined, ...c.callers].filter(Boolean).join(', ') || '-'} | ${[...c.upstreams.map(u => u.component), c.database ? `database ${c.database}` : undefined, c.cache ? 'cache' : undefined, c.identityProvider ? 'identity provider (443)' : undefined].filter(Boolean).join(', ') || '-'} |`),
    '',
    '## Install',
    '',
    '```sh',
    'kubectl apply -f deploy/kubernetes/namespace.generated.yaml   # Pod Security "restricted", enforced',
    external
      ? `# Secrets come from ${k.secretsProvider} through the External Secrets Operator: set secrets.externalSecrets.storeName.`
      : '# Create the Secrets listed at the top of values.yaml (kubectl create secret generic ...).',
    `helm upgrade --install ${k.name} deploy/helm/${k.name} -n ${k.name} -f my-values.yaml --set global.imageTag=<tag> --wait`,
    '```',
    '',
    'Migrations run in a `pre-install`/`pre-upgrade` hook Job with the schema owner role. A failed migration fails the',
    'release and the running version keeps serving; roll back with `disaster-recovery/migrations/rollback-migration.generated.sh`.',
    '',
    '## Security',
    '',
    '- Pod Security `restricted` on the namespace; every pod runs as a numeric non-root user with a read-only root',
    '  filesystem, no capabilities, no privilege escalation and the RuntimeDefault seccomp profile.',
    '- NetworkPolicies deny all traffic by default. Allowed: DNS; the ingress controller to the entry component; each',
    '  component to the components it calls; each API to its own database and cache; APIs that verify tokens to the',
    '  identity provider on 443 (private ranges and cloud metadata excluded unless you add a peer).',
    '- No service account tokens are mounted. Secrets are never in values or ConfigMaps; the migration role is only in',
    '  the migration Job, never in the API pods.',
    '- Image tags are required and `latest` is refused. Set `global.imageRegistry` to your registry.',
    '',
    '## Databases',
    '',
    'Use a managed or operated PostgreSQL with TLS, backups and point-in-time recovery, reachable from the namespace.',
    'Point `components.<api>.databasePeers` at it (for example an `ipBlock`). The kind setup in `deploy/kind/` starts',
    'throwaway databases for tests only.',
    '',
    '## Disaster recovery',
    '',
    `Tier ${k.tier} (RPO ${k.rpo}, RTO ${k.rto}). Database backups and restores work as in \`disaster-recovery/\`: run the`,
    'backup and restore scripts as Jobs or from a bastion with the same credentials. Recreating the cluster needs only',
    'the namespace manifest, the chart, your values file and the Secrets (or the secret store).',
    '',
    '## Local cluster',
    '',
    '```sh',
    'bash deploy/kind/up.generated.sh up     # kind cluster, images, test databases, chart, checks',
    'bash deploy/kind/up.generated.sh down',
    '```',
  ));
}
