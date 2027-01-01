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
const MONGO_IMAGE = 'mongo:8.2';
/** The MongoDB database the API uses (MONGO_DATABASE's default in the generated config). */
const mongoDatabase = (k: KubernetesModel): string => k.name.replace(/[^A-Za-z0-9_-]/g, '_');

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
  const brokers = k.components.filter(c => c.messaging).map(c => {
    const mqtt = c.messaging === 'mqtt';
    const name = `${mqtt ? 'mqtt' : 'nats'}-${c.name}`;
    const port = mqtt ? 1883 : 4222;
    const container = mqtt
      ? lines(
        '        - name: mqtt',
        '          image: eclipse-mosquitto:2.0',
        '          imagePullPolicy: IfNotPresent',
        `          command: [sh, -c, 'umask 077 && mosquitto_passwd -b -c /tmp/passwd api "$MESSAGING_PASSWORD" && printf "listener 1883\\nallow_anonymous false\\npassword_file /tmp/passwd\\n" > /tmp/mosquitto.conf && exec mosquitto -c /tmp/mosquitto.conf']`,
        `          env: [{ name: MESSAGING_PASSWORD, valueFrom: { secretKeyRef: { name: ${name}, key: MESSAGING_PASSWORD } } }]`,
        '          ports: [{ name: mqtt, containerPort: 1883 }]',
        '          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }',
        '          resources: { requests: { cpu: 20m, memory: 32Mi }, limits: { memory: 128Mi } }',
        '          volumeMounts: [{ name: tmp, mountPath: /tmp }]',
        '      volumes: [{ name: tmp, emptyDir: {} }]',
      )
      : lines(
        '        - name: nats',
        '          image: nats:2.15-alpine',
        '          imagePullPolicy: IfNotPresent',
        `          command: [sh, -c, 'exec nats-server -js -sd /data --user api --pass "$MESSAGING_PASSWORD"']`,
        `          env: [{ name: MESSAGING_PASSWORD, valueFrom: { secretKeyRef: { name: ${name}, key: MESSAGING_PASSWORD } } }]`,
        '          ports: [{ name: nats, containerPort: 4222 }]',
        '          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }',
        '          resources: { requests: { cpu: 20m, memory: 64Mi }, limits: { memory: 256Mi } }',
        '          volumeMounts: [{ name: data, mountPath: /data }]',
        '      volumes: [{ name: data, emptyDir: {} }]',
      );
    const uid = mqtt ? 1883 : 1000;
    return lines(
      '---',
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      `  name: ${name}`,
      `  labels: { stackfoundry.io/messaging: ${c.name}, stackfoundry.io/test-only: "true" }`,
      'spec:',
      '  replicas: 1',
      `  selector: { matchLabels: { stackfoundry.io/messaging: ${c.name} } }`,
      '  template:',
      `    metadata: { labels: { stackfoundry.io/messaging: ${c.name}, stackfoundry.io/test-only: "true" } }`,
      '    spec:',
      '      automountServiceAccountToken: false',
      '      enableServiceLinks: false',
      `      securityContext: { runAsNonRoot: true, runAsUser: ${uid}, runAsGroup: ${uid}, fsGroup: ${uid}, seccompProfile: { type: RuntimeDefault } }`,
      '      containers:',
      container,
      '---',
      'apiVersion: v1',
      'kind: Service',
      'metadata:',
      `  name: ${name}`,
      'spec:',
      `  selector: { stackfoundry.io/messaging: ${c.name} }`,
      `  ports: [{ name: ${mqtt ? 'mqtt' : 'nats'}, port: ${port}, targetPort: ${mqtt ? 'mqtt' : 'nats'} }]`,
      '---',
      'apiVersion: networking.k8s.io/v1',
      'kind: NetworkPolicy',
      'metadata:',
      `  name: ${name}`,
      'spec:',
      `  podSelector: { matchLabels: { stackfoundry.io/messaging: ${c.name} } }`,
      '  policyTypes: [Ingress, Egress]',
      '  ingress:',
      `    - from: [{ podSelector: { matchLabels: { stackfoundry.io/messaging-client: ${c.name} } } }]`,
      `      ports: [{ protocol: TCP, port: ${port} }]`,
    );
  });
  const documentStores = k.components.filter(c => c.documents).map(c => lines(
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: documents-${c.name}`,
    `  labels: { stackfoundry.io/documents: ${c.name}, stackfoundry.io/test-only: "true" }`,
    'spec:',
    '  replicas: 1',
    `  selector: { matchLabels: { stackfoundry.io/documents: ${c.name} } }`,
    '  template:',
    `    metadata: { labels: { stackfoundry.io/documents: ${c.name}, stackfoundry.io/test-only: "true" } }`,
    '    spec:',
    '      automountServiceAccountToken: false',
    '      enableServiceLinks: false',
    '      securityContext: { runAsNonRoot: true, runAsUser: 999, runAsGroup: 999, fsGroup: 999, seccompProfile: { type: RuntimeDefault } }',
    '      containers:',
    '        - name: mongo',
    `          image: ${MONGO_IMAGE}`,
    '          imagePullPolicy: IfNotPresent',
    // The same init script as Compose: the API gets its own readWrite user on its database, root stays for operators.
    `          envFrom: [{ secretRef: { name: documents-${c.name} } }]`,
    `          env: [{ name: MONGO_DATABASE, value: ${mongoDatabase(k)} }]`,
    '          ports: [{ name: mongo, containerPort: 27017 }]',
    '          readinessProbe: { exec: { command: [mongosh, --quiet, --norc, --eval, "db.adminCommand({ ping: 1 }).ok"] }, periodSeconds: 5, timeoutSeconds: 5 }',
    '          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }',
    '          resources: { requests: { cpu: 50m, memory: 256Mi }, limits: { memory: 1Gi } }',
    '          volumeMounts:',
    '            - { name: data, mountPath: /data/db }',
    '            - { name: config, mountPath: /data/configdb }',
    '            - { name: tmp, mountPath: /tmp }',
    '            - { name: init, mountPath: /docker-entrypoint-initdb.d, readOnly: true }',
    '      volumes:',
    '        - { name: data, emptyDir: {} }',
    '        - { name: config, emptyDir: {} }',
    '        - { name: tmp, emptyDir: {} }',
    `        - { name: init, configMap: { name: documents-${c.name}-init, defaultMode: 0444 } }`,
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: documents-${c.name}`,
    'spec:',
    `  selector: { stackfoundry.io/documents: ${c.name} }`,
    '  ports: [{ name: mongo, port: 27017, targetPort: mongo }]',
    '---',
    'apiVersion: networking.k8s.io/v1',
    'kind: NetworkPolicy',
    'metadata:',
    `  name: documents-${c.name}`,
    'spec:',
    `  podSelector: { matchLabels: { stackfoundry.io/documents: ${c.name} } }`,
    '  policyTypes: [Ingress, Egress]',
    '  ingress:',
    `    - from: [{ podSelector: { matchLabels: { stackfoundry.io/documents-client: ${c.name} } } }]`,
    '      ports: [{ protocol: TCP, port: 27017 }]',
  ));
  return file(lines(
    GENERATED_HASH,
    '# TEST ONLY (kind): throwaway stores with no persistence or backups. Never use these in a real environment.',
    ...docs,
    ...caches,
    ...brokers,
    ...documentStores,
  ));
}

/** Secret entries the kind script creates for each component with a database, as shell lines. */
function kindSecrets(k: KubernetesModel): string {
  return k.components.filter(c => c.database).map(c => {
    const db = c.database!;
    const dbName = db.replace(/-/g, '_');
    const pairs = [
      `DATABASE_URL="postgres://app:$app_pw@postgres-${db}:5432/${dbName}"`,
      ...c.secretKeys.filter(key => key !== 'DATABASE_URL').map(key => {
        if (key === 'JWT_SECRET') return 'JWT_SECRET="$(rand 48)"';
        if (key === 'CACHE_URL') return `CACHE_URL="redis://:$cache_pw@cache-${c.name}:6379"`;
        if (key === 'CACHE_ENCRYPTION_KEY') return 'CACHE_ENCRYPTION_KEY="$(openssl rand -base64 32)"';
        if (key === 'MESSAGING_URL') return c.messaging === 'mqtt' ? `MESSAGING_URL="mqtt://api:$broker_pw@mqtt-${c.name}:1883"` : `MESSAGING_URL="nats://api:$broker_pw@nats-${c.name}:4222"`;
        if (key === 'MONGO_URL') return `MONGO_URL="mongodb://api:$mongo_pw@documents-${c.name}:27017/${mongoDatabase(k)}?authSource=${mongoDatabase(k)}"`;
        if (key === 'OIDC_ISSUER_URL') return `OIDC_ISSUER_URL="\${OIDC_ISSUER_URL:-https://idp.example.invalid/realms/${k.name}}"`;
        if (key.startsWith('COMPOSER_')) return `${key}="$(rand 24)"`;
        return `${key}="\${${key}:-}"`;
      }),
    ];
    return lines(
      `  # ${c.name}`,
      '  owner_pw="$(rand 24)"; app_pw="$(rand 24)"',
      c.cache ? '  cache_pw="$(rand 24)"' : undefined,
      c.messaging ? '  broker_pw="$(rand 24)"' : undefined,
      c.documents ? '  mongo_pw="$(rand 24)"' : undefined,
      `  kubectl -n "$NS" create configmap postgres-${db}-init --from-file=10-app-role.sh=${k.databases.find(d => d.name === db)!.initScript} --dry-run=client -o yaml | kubectl apply -f -`,
      `  secret postgres-${db} POSTGRES_USER=postgres POSTGRES_PASSWORD="$owner_pw" APP_DB_PASSWORD="$app_pw"`,
      `  secret ${c.name}-migrate-secrets DATABASE_URL="postgres://postgres:$owner_pw@postgres-${db}:5432/${dbName}"`,
      c.cache ? `  secret cache-${c.name} CACHE_PASSWORD="$cache_pw"` : undefined,
      c.messaging ? `  secret ${c.messaging}-${c.name} MESSAGING_PASSWORD="$broker_pw"` : undefined,
      c.documents ? lines(
        `  kubectl -n "$NS" create configmap documents-${c.name}-init --from-file=10-app-user.js=infrastructure/docker/mongo-init.generated.js --dry-run=client -o yaml | kubectl apply -f -`,
        `  secret documents-${c.name} MONGO_INITDB_ROOT_USERNAME=root MONGO_INITDB_ROOT_PASSWORD="$(rand 24)" MONGO_APP_PASSWORD="$mongo_pw" MONGO_BACKUP_PASSWORD="$(rand 24)"`,
      ) : undefined,
      `  secret ${c.name}-secrets ${pairs.join(' ')}`,
    );
  }).concat(k.components.filter(c => c.role === 'composer' && !c.database).map(c => lines(
    `  # ${c.name}: no identity provider in the test cluster, so only routing and token checks run against it.`,
    `  secret ${c.name}-secrets OIDC_ISSUER_URL="\${OIDC_ISSUER_URL:-https://idp.example.invalid/realms/${k.name}}" COMPOSER_CLIENT_SECRET="$(rand 24)"`,
  ))).join('\n');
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
${k.components.filter(c => c.database).map(c => `    --set components.${c.name}.env.DATABASE_SSL=false --set components.${c.name}.env.DATABASE_SSL_EXEMPT_PRIVATE_NETWORK=true${c.cache ? ` --set components.${c.name}.env.CACHE_TLS_EXEMPT_PRIVATE_NETWORK=true` : ''}${c.messaging ? ` --set components.${c.name}.env.MESSAGING_TLS_EXEMPT_PRIVATE_NETWORK=true` : ''}${c.documents ? ` --set components.${c.name}.env.MONGO_TLS_EXEMPT_PRIVATE_NETWORK=true` : ''} \\`).join('\n')}
    --timeout 6m
  # Not "helm --wait": Helm 4 can stop waiting while a pod is still starting, and then reports the release as failed.
  kubectl -n "$NS" rollout status deploy -l "app.kubernetes.io/instance=$RELEASE" --timeout=6m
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
${k.gatewayAccess?.includes(k.name) && k.components.some(c => c.discover?.includes(k.name)) ? `  # Discovery (ADR 0068): the composer lists the Services of this namespace with its own token.
  local found=''
  for _ in $(seq 1 30); do found="$(kubectl -n "$NS" logs deploy/composer --tail=-1 | grep 'services found in the cluster' || true)"; [ -n "$found" ] && break; sleep 2; done
  if [[ "$found" == *${firstApi.name}* ]]; then echo 'ok - the composer finds the services of the cluster'; else echo 'not ok - the composer found no service'; kubectl -n "$NS" logs deploy/composer --tail=20; fail=1; fi
` : ''}${entry.database === undefined ? `  # ${entry.name} has no database: it must not reach one.
  local rc=0
  kubectl -n "$NS" exec deploy/${entry.name} -- sh -c 'command -v nc >/dev/null || exit 3; nc -z -w 3 postgres-${firstApi.database} 5432' >/dev/null 2>&1 || rc=$?
  case $rc in
    0) echo "not ok - ${entry.name} reached a database"; fail=1 ;;
    3) echo "ok - # SKIP ${entry.name} has no nc to probe with" ;;
    *) echo "ok - ${entry.name} cannot reach the database" ;;
  esac
` : ''}${firstApi.tenantMoves ? `  # Hybrid tenancy (ADR 0058): a tenant moves to its own database and back, with the release's image and owner role.
  local tenant; tenant="$(cat /proc/sys/kernel/random/uuid)"
  local db='${firstApi.database!.replace(/-/g, '_')}'
  kubectl -n "$NS" exec -i deploy/postgres-${firstApi.database} -- psql -U postgres -d "$db" -qAtX -v ON_ERROR_STOP=1 -c "INSERT INTO tenant (id, slug, name) VALUES ('$tenant', 'kind-check-${'${tenant%%-*}'}', 'Kind check')"
  for to in dedicated shared; do
    if NAMESPACE="$NS" MOVE_WAIT_SECONDS=180 bash deploy/kubernetes/move-tenant.generated.sh "$tenant" "$to" >/dev/null; then echo "ok - a tenant moves to its $to placement"; else echo "not ok - moving a tenant to its $to placement"; fail=1; fi
  done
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
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          helm lint deploy/helm/${k.name} --set global.imageTag=ci
          helm template ${k.name} deploy/helm/${k.name} -n ${k.name} --kube-version 1.33.0 --set global.imageTag=ci > /tmp/rendered.yaml
          # Schemas for the rendered kinds, fetched once with retries (curl honours Retry-After on rate limits).
          schemas="\${RUNNER_TEMP}/k8s-schemas"
          mkdir -p "$schemas"
          awk '/^apiVersion:/ { av = $2 } /^kind:/ { print $2, av }' /tmp/rendered.yaml deploy/kubernetes/namespace.generated.yaml | sort -u | while read -r kind av; do
            [ "$kind" = ExternalSecret ] && continue
            case "$av" in
              */*) group="\${av%%/*}"; suffix="-\${group%%.*}-\${av#*/}" ;;
              *) suffix="-$av" ;;
            esac
            name="$(printf '%s' "$kind" | tr '[:upper:]' '[:lower:]')\${suffix}.json"
            # raw.githubusercontent.com answers 503 to busy runners at times; the REST API (with the job token) serves the same file.
            curl -fsSL --retry 3 --retry-all-errors --retry-delay 5 -o "$schemas/$name" \\
              "https://raw.githubusercontent.com/yannh/kubernetes-json-schema/master/v1.33.0-standalone-strict/$name" ||
              curl -fsSL --retry 5 --retry-all-errors --retry-delay 10 -o "$schemas/$name" \\
                -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github.raw" \\
                "https://api.github.com/repos/yannh/kubernetes-json-schema/contents/v1.33.0-standalone-strict/$name"
          done
          /tmp/kubeconform -strict -summary -schema-location "$schemas/{{ .ResourceKind }}{{ .KindSuffix }}.json" -skip ExternalSecret /tmp/rendered.yaml deploy/kubernetes/namespace.generated.yaml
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
      - name: age
        run: sudo apt-get update -qq && sudo apt-get install -y -qq age
      - name: Cluster-loss drill (delete the cluster, rebuild, restore, check)
        run: bash deploy/kind/cluster-loss-drill.generated.sh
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
    ...k.components.map(c => `| ${c.name} | ${c.role} | ${c.port} | ${[c.exposed && c.name === k.entry ? 'ingress' : undefined, ...c.callers].filter(Boolean).join(', ') || '-'} | ${[...c.upstreams.map(u => u.component), c.database ? `database ${c.database}` : undefined, c.cache ? 'cache' : undefined, c.documents ? 'MongoDB (27017)' : undefined, c.identityProvider ? 'identity provider (443)' : undefined].filter(Boolean).join(', ') || '-'} |`),
    '',
    '## Install',
    '',
    '```sh',
    'kubectl apply -f deploy/kubernetes/namespace.generated.yaml   # Pod Security "restricted", enforced',
    external
      ? `# Secrets come from ${k.secretsProvider} through the External Secrets Operator: set secrets.externalSecrets.storeName.`
      : '# Create the Secrets listed at the top of values.yaml (kubectl create secret generic ...).',
    `helm upgrade --install ${k.name} deploy/helm/${k.name} -n ${k.name} -f my-values.yaml --set global.imageTag=<tag> --timeout 6m`,
    `kubectl -n ${k.name} rollout status deploy -l app.kubernetes.io/instance=${k.name} --timeout=6m   # fails when a pod does not become ready`,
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
    k.components.some(c => c.discover)
      ? '- No service account tokens are mounted, except one in the composer: it lasts an hour and may only list Services in'
      : '- No service account tokens are mounted. Secrets are never in values or ConfigMaps; the migration role is only in',
    ...(k.components.some(c => c.discover) ? [
      '  the namespaces of `components.composer.discovery` whose chart allows it (ADR 0068). Narrow',
      '  `networkPolicy.kubernetesApi` to the address of your API server.',
      '- Secrets are never in values or ConfigMaps; the migration role is only in',
    ] : []),
    '  the migration Job, never in the API pods.',
    '- Image tags are required and `latest` is refused. Set `global.imageRegistry` to your registry.',
    '',
    '## Databases',
    '',
    'Use a managed or operated PostgreSQL with TLS, backups and point-in-time recovery, reachable from the namespace.',
    'Point `components.<api>.databasePeers` at it (for example an `ipBlock`). The kind setup in `deploy/kind/` starts',
    'throwaway databases for tests only.',
    '',
    ...(k.components.some(c => c.tenantMoves) ? [
      '### Tenants with their own database',
      '',
      'New tenants share the pool. To give one its own database, or to bring it back:',
      '',
      '```sh',
      'bash deploy/kubernetes/move-tenant.generated.sh <tenant-id> dedicated   # or: shared',
      '```',
      '',
      'It makes a Job of the suspended CronJob `<api>-tenant-move`, with the owner role that otherwise only the migration',
      'Job has, waits for it and prints the row counts. The API answers 503 for that tenant while it moves. The runbook',
      '`disaster-recovery/runbooks/tenant-move.md` says what to check before and after, and what to do when it is interrupted.',
      '',
    ] : []),
    '## Disaster recovery',
    '',
    `Tier ${k.tier} (RPO ${k.rpo}, RTO ${k.rto}). Database backups and restores work as in \`disaster-recovery/\`: run the`,
    'backup and restore scripts as Jobs or from a bastion with the same credentials. Recreating the cluster needs only',
    'the namespace manifest, the chart, your values file and the Secrets (or the secret store).',
    '',
    '### Cluster loss',
    '',
    'The cluster holds no data of its own, so losing it is recovered by: a new cluster, the namespace manifest and the',
    'chart from Git, the Secrets from the secret store, and the databases (untouched when they live outside the cluster,',
    'otherwise restored from the encrypted backups). `deploy/kind/cluster-loss-drill.generated.sh` rehearses exactly',
    'that on kind: marker rows, encrypted dumps, `kind delete cluster`, rebuild, restore, checks, and the achieved RTO',
    'against the tier. CI runs it after the kind deploy.',
    '',
    '`backup.velero.enabled=true` adds a Velero Schedule for the namespace objects (on the backup cron, kept for the',
    'retention period), for clusters that are not rebuilt from Git alone.',
    '',
    '### Multiple zones and regions',
    '',
    'Workloads spread across zones (`topologySpreadConstraints` on `topology.kubernetes.io/zone`) and keep a',
    'PodDisruptionBudget, so a zone loss leaves the service up. For a region loss, install the same chart in a second',
    'cluster in another region, point it at the promoted standby database (`disaster-recovery/runbooks/failover.md`),',
    'and move traffic with DNS or a global load balancer (`disaster-recovery/runbooks/region-loss.md`).',
    '',
    '## Local cluster',
    '',
    '```sh',
    'bash deploy/kind/up.generated.sh up     # kind cluster, images, test databases, chart, checks',
    'bash deploy/kind/cluster-loss-drill.generated.sh   # lose the cluster, rebuild, restore, measure the RTO',
    'bash deploy/kind/up.generated.sh down',
    '```',
  ));
}

/**
 * deploy/kind/cluster-loss-drill.generated.sh — loses the whole cluster and rebuilds it from Git plus an encrypted
 * database backup, then measures the achieved RTO and RPO against the tier (ADR 0030).
 */
export function clusterLossDrill(k: KubernetesModel): string {
  const dbs = k.databases.map(db => `${db.name}:${db.name.replace(/-/g, '_')}:${db.tenancy}`).join(' ');
  const mongo = k.components.filter(c => c.documents).map(c => c.name);
  const mongoDb = mongoDatabase(k);
  const mongoHelpers = mongo.length ? `
mongo_in() { # component script -- runs mongosh as root inside the test MongoDB pod
  kubectl -n "$NS" exec -i "deploy/documents-$1" -- sh -c 'mongosh --quiet --norc -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin "$0" --eval "$1"' ${mongoDb} "$2"
}
DOCUMENT_STORES="${mongo.join(' ')}"
` : '';
  const mongoDump = mongo.length ? `for name in $DOCUMENT_STORES; do
  # MongoDB (ADR 0044): a marker document, then an encrypted archive of the API's database (users are recreated by the init script).
  mongo_in "$name" "db.stackfoundry_drill.insertOne({ _id: '$MARKER', writtenAt: new Date() })" >/dev/null
  kubectl -n "$NS" exec "deploy/documents-$name" -- sh -c 'mongodump --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db ${mongoDb} --archive --gzip' | age -r "$BACKUP_AGE_RECIPIENT" > "$WORK/documents-$name.archive.age"
  [ -s "$WORK/documents-$name.archive.age" ] || { echo "not ok - backup of documents-$name is empty" >&2; exit 1; }
  echo "ok - documents-$name: marker written, encrypted backup $(wc -c < "$WORK/documents-$name.archive.age") bytes"
done
` : '';
  const mongoRestore = mongo.length ? `for name in $DOCUMENT_STORES; do
  age -d -i "$BACKUP_AGE_IDENTITY" "$WORK/documents-$name.archive.age" | kubectl -n "$NS" exec -i "deploy/documents-$name" -- sh -c 'mongorestore --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive --gzip --drop --nsInclude "${mongoDb}.*"'
  if [ "$(mongo_in "$name" "db.stackfoundry_drill.countDocuments({ _id: '$MARKER' })")" = 1 ]; then
    echo "ok - documents-$name restored with the marker document"
  else
    echo "not ok - documents-$name lost the marker document"; fail=1
  fi
done
` : '';
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Cluster-loss drill for ${k.title} (tier ${k.tier}: RPO ${k.rpo}, RTO ${k.rto}) on kind:
#   1. writes a marker row to every database (tenant databases included${mongo.length ? ' and MongoDB' : ''}), then takes an age-encrypted dump of
#      each to the host (the backup);
#   2. deletes the whole cluster (the disaster);
#   3. rebuilds it with deploy/kind/up.generated.sh (images, chart, secrets: everything comes from Git);
#   4. restores every database from the encrypted backup and checks the marker rows and the smoke checks.
# It prints the achieved RTO (cluster deleted -> checks pass) and fails when it is above the tier's RTO.
# Run after "bash deploy/kind/up.generated.sh up". Needs kind, kubectl, helm, docker, openssl and age.
# BACKUP_AGE_RECIPIENT/BACKUP_AGE_IDENTITY: use your own key pair; without them a throwaway pair is made for the drill.
set -euo pipefail
cd "$(dirname "$0")/../.."
CLUSTER="\${KIND_CLUSTER:-${k.name}}"
NS=${k.name}
RTO_SECONDS=${k.rtoMinutes * 60}
DATABASES="${dbs}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
umask 077

if [ -z "\${BACKUP_AGE_RECIPIENT:-}" ]; then
  age-keygen -o "$WORK/drill.key" 2>/dev/null
  BACKUP_AGE_IDENTITY="$WORK/drill.key"
  BACKUP_AGE_RECIPIENT="$(age-keygen -y "$WORK/drill.key")"
fi
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY is required with BACKUP_AGE_RECIPIENT}"
kubectl config use-context "kind-$CLUSTER" >/dev/null
psql_in() { # database-name db -- runs psql as the superuser inside the database pod (local socket)
  kubectl -n "$NS" exec -i "deploy/postgres-$1" -- psql -U postgres -d "$2" -v ON_ERROR_STOP=1 -AtqX "\${@:3}"
}
${mongoHelpers}
MARKER="drill-$(openssl rand -hex 8)"
mark_and_dump() { # database-name db [--create]
  psql_in "$1" "$2" -c "CREATE TABLE IF NOT EXISTS stackfoundry_drill (marker text PRIMARY KEY, written_at timestamptz NOT NULL DEFAULT now()); INSERT INTO stackfoundry_drill (marker) VALUES ('$MARKER')"
  kubectl -n "$NS" exec "deploy/postgres-$1" -- pg_dump -U postgres -d "$2" -Fc "\${@:3}" | age -r "$BACKUP_AGE_RECIPIENT" > "$WORK/$1.$2.dump.age"
  [ -s "$WORK/$1.$2.dump.age" ] || { echo "not ok - backup of $1/$2 is empty" >&2; exit 1; }
  echo "ok - $1/$2: marker written, encrypted backup $(wc -c < "$WORK/$1.$2.dump.age") bytes"
}
for entry in $DATABASES; do
  IFS=: read -r name db tenancy <<<"$entry"
  mark_and_dump "$name" "$db"
  : > "$WORK/$name.tenants"
  if [ "$tenancy" = database ] || [ "$tenancy" = hybrid ]; then
    # Tenants with their own database (all, or the dedicated ones in hybrid tenancy): dumped with --create so it is recreated with its grants.
    for tenant in $(psql_in "$name" "$db" -c "SELECT datname FROM pg_database WHERE datname ~ '^t_[0-9a-f]{32}$'"); do
      mark_and_dump "$name" "$tenant" --create
      echo "$tenant" >> "$WORK/$name.tenants"
    done
  fi
done
${mongoDump}backup_at=$(date +%s)

echo "# losing the cluster"
lost_at=$(date +%s)
kind delete cluster --name "$CLUSTER"

bash deploy/kind/up.generated.sh up >"$WORK/up.log" 2>&1 || { cat "$WORK/up.log"; echo "not ok - rebuilding the cluster failed" >&2; exit 1; }
echo "ok - cluster rebuilt from Git in $(( $(date +%s) - lost_at ))s"

fail=0
restored() { # database-name db
  if [ "$(psql_in "$1" "$2" -c "SELECT count(*) FROM stackfoundry_drill WHERE marker = '$MARKER'")" = 1 ]; then
    echo "ok - $1/$2 restored with the marker row"
  else
    echo "not ok - $1/$2 lost the marker row"; fail=1
  fi
}
for entry in $DATABASES; do
  IFS=: read -r name db tenancy <<<"$entry"
  age -d -i "$BACKUP_AGE_IDENTITY" "$WORK/$name.$db.dump.age" | kubectl -n "$NS" exec -i "deploy/postgres-$name" -- pg_restore -U postgres -d "$db" --clean --if-exists --exit-on-error
  restored "$name" "$db"
  while read -r tenant; do
    psql_in "$name" postgres -c "DROP DATABASE IF EXISTS $tenant WITH (FORCE)"
    age -d -i "$BACKUP_AGE_IDENTITY" "$WORK/$name.$tenant.dump.age" | kubectl -n "$NS" exec -i "deploy/postgres-$name" -- pg_restore -U postgres -d postgres --create --exit-on-error
    restored "$name" "$tenant"
  done < "$WORK/$name.tenants"
done
${mongoRestore}kubectl -n "$NS" rollout restart deploy -l app.kubernetes.io/instance=${k.name} >/dev/null
kubectl -n "$NS" rollout status deploy -l app.kubernetes.io/instance=${k.name} --timeout=5m >/dev/null
bash deploy/kind/up.generated.sh check || fail=1
recovered_at=$(date +%s)

rto=$(( recovered_at - lost_at ))
rpo=$(( lost_at - backup_at ))
printf '{"drill":"cluster-loss","tier":"${k.tier}","rtoSeconds":%s,"rtoTargetSeconds":%s,"dataLossWindowSeconds":%s,"rpoTargetSeconds":%s}\\n' "$rto" "$RTO_SECONDS" "$rpo" "${k.rpoMinutes * 60}"
if [ "$rto" -gt "$RTO_SECONDS" ]; then echo "not ok - recovery took \${rto}s, above the RTO (${k.rto})"; fail=1; else echo "ok - recovered within the RTO (${k.rto})"; fi
exit $fail
`);
}

/**
 * deploy/kubernetes/move-tenant.generated.sh (hybrid tenancy) — runs the move tool in the cluster: a Job made of the
 * chart's suspended CronJob, so image, role, secrets and network rules are those of the release.
 */
export function moveTenantScript(k: KubernetesModel): string {
  const api = k.components.find(c => c.tenantMoves)!.name;
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Moves one tenant of ${k.title} between the pool and its own database, inside the cluster (ADR 0058).
# Usage: move-tenant.generated.sh <tenant-id> dedicated|shared
# Env:   NAMESPACE (default ${k.name}), MOVE_WAIT_SECONDS (default 1800; the Job goes on when the wait ends)
# Needs kubectl with the right to create Jobs in the namespace. Read disaster-recovery/runbooks/tenant-move.md first.
set -euo pipefail
NAMESPACE="\${NAMESPACE:-${k.name}}"
[ $# -eq 2 ] || { echo "usage: $0 <tenant-id> dedicated|shared" >&2; exit 2; }
[[ "$1" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "tenant id must be a lowercase uuid" >&2; exit 2; }
case "$2" in dedicated|shared) ;; *) echo "the target must be dedicated or shared" >&2; exit 2 ;; esac
job="${api}-tenant-move-$(date -u +%Y%m%d%H%M%S)"
kubectl -n "$NAMESPACE" create job "$job" --from=cronjob/${api}-tenant-move --dry-run=client -o yaml \\
  | kubectl set env --local -f - "MOVE_TENANT=$1" "MOVE_TO=$2" -o yaml \\
  | kubectl -n "$NAMESPACE" apply -f - >/dev/null
echo "job/$job started"
deadline=$(( $(date +%s) + \${MOVE_WAIT_SECONDS:-1800} ))
while :; do
  state="$(kubectl -n "$NAMESPACE" get job "$job" -o jsonpath='{.status.succeeded}/{.status.failed}')"
  case "$state" in
    1/*) kubectl -n "$NAMESPACE" logs "job/$job"; exit 0 ;;
    */1) kubectl -n "$NAMESPACE" logs "job/$job" >&2; echo "the move failed; the tenant is served from where it was" >&2; exit 1 ;;
  esac
  [ "$(date +%s)" -lt "$deadline" ] || { echo "still running: kubectl -n $NAMESPACE logs -f job/$job" >&2; exit 3; }
  sleep 2
done
`);
}
