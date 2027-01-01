/**
 * Serverless deployment on Google Cloud Run (deployment.serverless: google-cloud-run, ADR 0067): the container image the
 * project already builds, a service, a migration job, a deploy script, a runbook, and a test that runs the same process
 * with the service's own settings. The API has no code for Cloud Run.
 */
import { hasBroadcast } from '../broadcast/model.js';
import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';
import { programCall } from '../tests/service-parts.js';

/** Work between requests: events, the search index, usage counts, scheduled jobs and broadcasts need an instance that is always running. */
const worksBetweenRequests = (m: ProjectModel): boolean => Boolean(m.messaging || m.search || m.observability.metering || m.jobs || hasBroadcast(m));

/** Questions (ADR 0076) through a server that the person who deploys has to name. */
const ownModelServer = (m: ProjectModel): boolean => m.ask?.provider === 'openai-compatible';

/** Settings kept in Secret Manager, one secret for each. */
export function cloudRunSecrets(m: ProjectModel): readonly string[] {
  return [
    'DATABASE_URL',
    ...(m.auth.mode === 'jwt' ? ['JWT_SECRET'] : []),
    ...(m.cache ? ['CACHE_URL', 'CACHE_ENCRYPTION_KEY'] : []),
    ...(m.messaging ? ['MESSAGING_URL'] : []),
    ...(m.search ? ['SEARCH_URL', 'SEARCH_API_KEY'] : []),
    ...(m.documents ? ['MONGO_URL'] : []),
    ...(m.ask ? ['AI_API_KEY'] : []),
    ...(m.storage ? ['STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'] : []),
  ];
}

const secretName = (m: ProjectModel, key: string): string => `${m.name}-${key.toLowerCase().replace(/_/g, '-')}`;
const OWNER_SECRET = 'DATABASE_OWNER_URL';

/** Plain settings; an upper-case word in double underscores is filled in by the deploy script. */
function settings(m: ProjectModel): Readonly<Record<string, string>> {
  return {
    NODE_ENV: 'production',
    APP_ENVIRONMENT: '__ENVIRONMENT__',
    TRUST_PROXY: '__TRUST_PROXY__',
    API_DOCS_ENABLED: 'false',
    CORS_ORIGINS: m.security.corsOrigins.join(','),
    DATABASE_MIGRATIONS_RUN: 'false',
    DATABASE_POOL_SIZE: '5',
    ...(m.auth.mode === 'jwt'
      ? { JWT_ISSUER: m.name, JWT_AUDIENCE: `${m.name}-api` }
      : { OIDC_ISSUER_URL: '__OIDC_ISSUER_URL__', OIDC_AUDIENCE: `${m.name}-api`, ...(m.auth.mode === 'keycloak' ? { KEYCLOAK_CLIENT_ID: `${m.name}-api` } : {}) }),
    // Cloud Run opens one port, so nothing could read the metrics port. Use traces, StatsD or the status API.
    ...(m.observability.metrics ? { METRICS_ENABLED: 'false' } : {}),
    ...(ownModelServer(m) ? { AI_BASE_URL: '__AI_BASE_URL__', AI_MODEL: '__AI_MODEL__' } : {}),
    ...(m.storage ? { STORAGE_ENDPOINT: 'https://storage.googleapis.com', STORAGE_REGION: 'auto', STORAGE_BUCKET: '__STORAGE_BUCKET__' } : {}),
  };
}

const env = (m: ProjectModel, values: Readonly<Record<string, string>>, secrets: readonly (readonly [string, string])[], indent: string): string[] => [
  ...Object.entries(values).flatMap(([k, v]) => [`${indent}- name: ${k}`, `${indent}  value: ${JSON.stringify(v)}`]),
  ...secrets.flatMap(([k, from]) => [`${indent}- name: ${k}`, `${indent}  valueFrom:`, `${indent}    secretKeyRef:`, `${indent}      name: ${secretName(m, from)}`, `${indent}      key: "__VERSION_${from}__"`]),
];

const network = (indent: string): string[] => [
  `${indent}run.googleapis.com/network-interfaces: '[{"network":"__NETWORK__","subnetwork":"__SUBNETWORK__"}]'`,
  `${indent}run.googleapis.com/vpc-access-egress: private-ranges-only`,
];

/** infrastructure/serverless/service.generated.yaml */
export function cloudRunService(m: ProjectModel): string {
  const steady = worksBetweenRequests(m);
  return file(lines(
    GENERATED_HASH,
    `# ${m.title} on Google Cloud Run (ADR 0067). deploy.generated.sh fills in the words between underscores and applies it.`,
    'apiVersion: serving.knative.dev/v1',
    'kind: Service',
    'metadata:',
    `  name: ${m.name}-api`,
    '  annotations:',
    '    run.googleapis.com/ingress: __INGRESS__',
    '    # Callers have a token of the API, not a Google identity: the API authenticates every request itself.',
    "    run.googleapis.com/invoker-iam-disabled: 'true'",
    'spec:',
    '  template:',
    '    metadata:',
    '      annotations:',
    steady ? '        # Events, the search index, usage counts, jobs or broadcasts are handled between requests: one instance always runs, with its processor.' : '        # Nothing runs between requests, so there may be no instance and nothing to pay.',
    `        autoscaling.knative.dev/minScale: '${steady ? 1 : 0}'`,
    '        # Instances times DATABASE_POOL_SIZE has to stay below the connection limit of the database.',
    "        autoscaling.knative.dev/maxScale: '__MAX_INSTANCES__'",
    `        run.googleapis.com/cpu-throttling: '${steady ? 'false' : 'true'}'`,
    "        run.googleapis.com/startup-cpu-boost: 'true'",
    '        run.googleapis.com/execution-environment: gen2',
    ...network('        '),
    '    spec:',
    '      serviceAccountName: __SERVICE_ACCOUNT__',
    '      containerConcurrency: 80',
    '      # Longer than the longest event stream (15 minutes).',
    '      timeoutSeconds: 960',
    '      containers:',
    '        - image: __IMAGE__',
    '          ports:',
    '            - name: http1',
    '              containerPort: 3000',
    '          resources:',
    '            limits:',
    "              cpu: '1'",
    `              memory: ${stackOf(m).containerMemory}`,
    '          startupProbe:',
    '            httpGet:',
    '              path: /api/health/ready',
    '              port: 3000',
    '            periodSeconds: 3',
    '            timeoutSeconds: 2',
    '            failureThreshold: 40',
    '          livenessProbe:',
    '            httpGet:',
    '              path: /api/health/live',
    '              port: 3000',
    '            periodSeconds: 20',
    '            timeoutSeconds: 3',
    '          env:',
    ...env(m, settings(m), cloudRunSecrets(m).map(k => [k, k] as const), '            '),
  ));
}

/** infrastructure/serverless/migrate-job.generated.yaml */
export function cloudRunMigrateJob(m: ProjectModel): string {
  return file(lines(
    GENERATED_HASH,
    '# Applies the migrations as the owner of the schema, once for each deploy. The service never has that right.',
    'apiVersion: run.googleapis.com/v1',
    'kind: Job',
    'metadata:',
    `  name: ${m.name}-migrate`,
    'spec:',
    '  template:',
    '    metadata:',
    '      annotations:',
    '        run.googleapis.com/execution-environment: gen2',
    ...network('        '),
    '    spec:',
    '      taskCount: 1',
    '      template:',
    '        spec:',
    '          maxRetries: 0',
    '          timeoutSeconds: 1800',
    '          serviceAccountName: __MIGRATE_SERVICE_ACCOUNT__',
    '          containers:',
    '            - image: __IMAGE__',
    `              command: [${stackOf(m).migrateInImage.join(', ')}]`,
    '              resources:',
    '                limits:',
    "                  cpu: '1'",
    `                  memory: ${stackOf(m).containerMemory}`,
    '              env:',
    ...env(m, { NODE_ENV: 'production', APP_ENVIRONMENT: '__ENVIRONMENT__' }, [['DATABASE_URL', OWNER_SECRET]], '                '),
  ));
}

/** infrastructure/serverless/deploy.generated.sh */
export function cloudRunDeployScript(m: ProjectModel): string {
  const keycloak = m.auth.mode !== 'jwt';
  const needed = ['IMAGE', 'SERVICE_ACCOUNT', 'MIGRATE_SERVICE_ACCOUNT', 'NETWORK', 'SUBNETWORK', ...(keycloak ? ['OIDC_ISSUER_URL'] : []), ...(m.storage ? ['STORAGE_BUCKET'] : []), ...(ownModelServer(m) ? ['AI_BASE_URL', 'AI_MODEL'] : [])];
  return `#!/usr/bin/env bash
# Generated by StackFoundry. Do not edit: this file is rewritten on every generation.
# Deploys ${m.title} to Google Cloud Run (ADR 0067): back up, migrate, then replace the service.
#   PROJECT=my-project REGION=europe-west1 CLOUD_SQL_INSTANCE=main ${needed.slice(0, 2).map(n => `${n}=...`).join(' ')} ... bash infrastructure/serverless/deploy.generated.sh
# --render only prints the filled-in files and changes nothing.
set -euo pipefail
here="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
fail() { echo "$1" >&2; exit 2; }

: "\${PROJECT:?the Google Cloud project}"
: "\${REGION:?the region, such as europe-west1}"
${needed.map(n => `: "\${${n}:?see disaster-recovery/runbooks/serverless-recovery.md}"`).join('\n')}
export ENVIRONMENT="\${ENVIRONMENT:-production}"
# Proxies that add to X-Forwarded-For: 1 for the run.app address. Behind a load balancer check the count first (runbook).
export TRUST_PROXY="\${TRUST_PROXY:-1}"
export INGRESS="\${INGRESS:-all}"
export MAX_INSTANCES="\${MAX_INSTANCES:-10}"
export IMAGE SERVICE_ACCOUNT MIGRATE_SERVICE_ACCOUNT NETWORK SUBNETWORK${keycloak ? ' OIDC_ISSUER_URL' : ''}${m.storage ? ' STORAGE_BUCKET' : ''}${ownModelServer(m) ? ' AI_BASE_URL AI_MODEL' : ''}

[[ "$IMAGE" =~ ^[a-z0-9.-]+(/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$ ]] || fail 'IMAGE must name a digest (registry/path@sha256:...), so that what was tested is what runs'
[[ "$TRUST_PROXY" =~ ^[0-5]$ ]] || fail 'TRUST_PROXY must be a number from 0 to 5'
[[ "$MAX_INSTANCES" =~ ^[1-9][0-9]{0,3}$ ]] || fail 'MAX_INSTANCES must be a number'
[[ "$INGRESS" =~ ^(all|internal|internal-and-cloud-load-balancing)$ ]] || fail 'INGRESS must be all, internal or internal-and-cloud-load-balancing'
for name in PROJECT REGION ENVIRONMENT NETWORK SUBNETWORK SERVICE_ACCOUNT MIGRATE_SERVICE_ACCOUNT${m.storage ? ' STORAGE_BUCKET' : ''}; do
  [[ "\${!name}" =~ ^[A-Za-z0-9@._/-]+$ ]] || fail "$name has characters that do not belong there"
done
${keycloak ? '[[ "$OIDC_ISSUER_URL" =~ ^https://[A-Za-z0-9._/:-]+$ ]] || fail \'OIDC_ISSUER_URL must be an https address\'\n' : ''}${ownModelServer(m) ? '[[ "$AI_BASE_URL" =~ ^https://[A-Za-z0-9._/:-]+$ ]] || fail \'AI_BASE_URL must be an https address\'\n[[ "$AI_MODEL" =~ ^[A-Za-z0-9._/:-]+$ ]] || fail \'AI_MODEL has characters that do not belong there\'\n' : ''}
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# A secret is pinned to the newest version now: a new instance next week reads the same one, and a change is a deploy.
version_of() {
  if [ "$render" = true ]; then echo 1; return; fi
  gcloud secrets versions list "$1" --project "$PROJECT" --filter 'state=ENABLED' --sort-by '~createTime' --limit 1 --format 'value(name.basename())'
}

fill() {
  local text name secret version
  text="$(cat "$1")"
  while [[ "$text" =~ __VERSION_([A-Z_]*[A-Z])__ ]]; do
    name="\${BASH_REMATCH[1]}"
    secret="${m.name}-$(printf '%s' "$name" | tr 'A-Z_' 'a-z-')"
    version="$(version_of "$secret")"
    [[ "$version" =~ ^[0-9]+$ ]] || fail "the secret $secret has no enabled version in $PROJECT"
    text="\${text//__VERSION_\${name}__/$version}"
  done
  while [[ "$text" =~ __([A-Z_]*[A-Z])__ ]]; do
    name="\${BASH_REMATCH[1]}"
    [ -n "\${!name:-}" ] || fail "$name is not set"
    text="\${text//__\${name}__/\${!name}}"
  done
  printf '%s\\n' "$text"
}

render=false
[ "\${1:-}" = --render ] && render=true
fill "$here/migrate-job.generated.yaml" > "$work/job.yaml"
fill "$here/service.generated.yaml" > "$work/service.yaml"
if [ "$render" = true ]; then cat "$work/job.yaml"; echo '---'; cat "$work/service.yaml"; exit 0; fi

if [ -n "\${CLOUD_SQL_INSTANCE:-}" ]; then
  gcloud sql backups create --project "$PROJECT" --instance "$CLOUD_SQL_INSTANCE" --description "before \${IMAGE##*@}"
elif [ "\${BACKUP_DONE:-}" != yes ]; then
  fail 'set CLOUD_SQL_INSTANCE for a backup before the migration, or BACKUP_DONE=yes after you made one yourself'
fi
gcloud run jobs replace "$work/job.yaml" --project "$PROJECT" --region "$REGION"
gcloud run jobs execute '${m.name}-migrate' --project "$PROJECT" --region "$REGION" --wait
gcloud run services replace "$work/service.yaml" --project "$PROJECT" --region "$REGION"
gcloud run services describe '${m.name}-api' --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
`;
}

/** disaster-recovery/runbooks/serverless-recovery.md */
export function cloudRunRunbook(m: ProjectModel): string {
  const secrets = [...cloudRunSecrets(m), OWNER_SECRET];
  return `# Serverless recovery (${m.title}, Google Cloud Run)

The API runs on Cloud Run from the same container image as everywhere else (ADR 0067). The service keeps no state: the
database is the system of record, so the database runbooks still decide the RPO and RTO. This runbook covers what is
specific to Cloud Run.

## Set up once

1. **Database**: Cloud SQL for PostgreSQL with a private address, point-in-time recovery and a certificate that names the
   host you connect to. The API checks that name and refuses a certificate that does not match. If your certificate
   authority ${stackOf(m).ownAuthority}.
2. **Two service accounts**: one for the service, one for the migration job. Give each the role *Secret Manager Secret
   Accessor* on its own secrets only. The service must not read \`${secretName(m, OWNER_SECRET)}\`.
3. **Secrets** (Secret Manager, one value each):
${secrets.map(s => `   - \`${secretName(m, s)}\`${s === OWNER_SECRET ? ': DATABASE_URL of the owner of the schema, only for the migration job' : ''}`).join('\n')}
${m.storage ? '4. **Files**: a Cloud Storage bucket with public access prevention, and an HMAC key of a service account that may only read,\n   write and delete objects in it. The API talks to the S3-compatible interface of Cloud Storage.\n' : ''}
## Deploy

\`\`\`bash
PROJECT=... REGION=... CLOUD_SQL_INSTANCE=... IMAGE=...@sha256:... SERVICE_ACCOUNT=... MIGRATE_SERVICE_ACCOUNT=... \\
NETWORK=... SUBNETWORK=...${m.auth.mode !== 'jwt' ? ' OIDC_ISSUER_URL=https://...' : ''}${m.storage ? ' STORAGE_BUCKET=...' : ''}${ownModelServer(m) ? ' AI_BASE_URL=https://... AI_MODEL=...' : ''} bash infrastructure/serverless/deploy.generated.sh
\`\`\`

It makes a backup, runs the migration job, and replaces the service only when the job succeeded. Add \`--render\` to see
the files without changing anything.

**Behind a load balancer**, set \`INGRESS=internal-and-cloud-load-balancing\` and find the right \`TRUST_PROXY\`: call the
API from an address you know and look at \`ip\` in the audit entry of a refused sign-in. With a number that is too low all
callers share one rate limit; with one that is too high a caller can make up an address.

## Bad deploy

1. Send all traffic to the last good revision:
   \`gcloud run services update-traffic ${m.name}-api --region <region> --to-revisions <revision>=100\`.
2. If the deploy ran a migration, follow \`migration-rollback.md\` first when the old version cannot work with the new
   schema.

## Region loss

1. Restore or promote the database in the recovery region (database runbooks).
2. Create the secrets there if they are not replicated, and run the deploy script with that \`REGION\`, \`NETWORK\` and
   \`SUBNETWORK\`.
3. Move the domain, then check \`curl -fsS https://<api>/api/health/ready\`.

## Leaked secret

1. Change the value where it is used (database password, signing key), add it as a new version of the secret, and deploy.
   Versions are pinned, so running instances change only with a deploy.
2. Disable the old version: \`gcloud secrets versions disable <n> --secret <name>\`.
`;
}

interface TestParts {
  readonly imports: string;
  readonly root: string;
  readonly suite: string;
  readonly fields: string;
  readonly before: string;
  readonly close: string;
  readonly databaseUrl: string;
  readonly start: string;
}

/** The test app migrates its database; the compiled service then runs on the same one. */
const NODE_TEST: TestParts = {
  imports: "import { fileURLToPath } from 'node:url';\nimport { after, before, describe, it } from 'node:test';\nimport { startTestApp, type TestApp } from '../support/test-app.js';\n\nconst ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));",
  root: 'ROOT',
  suite: '',
  fields: '  let t: TestApp;\n',
  before: '  before(async () => { t = await startTestApp(); });\n',
  close: ' await t?.close();',
  databaseUrl: "process.env['DATABASE_URL']!",
  start: "process.execPath, ['dist-test/apps/api/src/main.js'], { cwd: ROOT + 'apps/api', ",
};

/** A service that is one program gets a database and a role of its own. */
const PROGRAM_TEST: Omit<TestParts, 'start'> = {
  imports: "import { after, before, describe, it } from 'node:test';\nimport { capable, createServiceDatabase, program, root, type ServiceDatabase } from '../support/service-database.ts';\n",
  root: 'root',
  suite: "{ skip: capable() ? false : 'needs DATABASE_URL (CREATEDB, CREATEROLE), psql and a built API (npm run build)' }, ",
  fields: '  let database: ServiceDatabase;\n',
  before: '  before(() => { database = createServiceDatabase(); });\n',
  close: ' database?.remove();',
  databaseUrl: 'database.serviceUrl',
};

/** tests/generated/serverless/cloud-run.test.ts */
export function cloudRunTest(m: ProjectModel): string {
  const parts = stackOf(m).language === 'nodejs' ? NODE_TEST : { ...PROGRAM_TEST, start: `${programCall(m)}, { ` };
  const secured = m.tenancy.mode !== 'single' ? '/api/platform/tenants' : '/api/admin/policies';
  return file(`${GENERATED_TS}
// Google Cloud Run (ADR 0067) for ${m.title}, without Google: the files the deploy script fills in, and the API as its own
// process with exactly the settings of the service.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
${parts.imports}
const SCRIPT = 'infrastructure/serverless/deploy.generated.sh';
const VALUES = {
  PROJECT: 'demo-project', REGION: 'europe-west1', IMAGE: 'europe-west1-docker.pkg.dev/demo-project/api/api@sha256:' + 'a'.repeat(64),
  SERVICE_ACCOUNT: 'api@demo-project.iam.gserviceaccount.com', MIGRATE_SERVICE_ACCOUNT: 'migrate@demo-project.iam.gserviceaccount.com',
  NETWORK: 'default', SUBNETWORK: 'default', OIDC_ISSUER_URL: 'https://id.example.com/realms/demo', STORAGE_BUCKET: 'demo-files',${ownModelServer(m) ? "\n  AI_BASE_URL: 'https://models.example.com/v1', AI_MODEL: 'example-model'," : ''}
};
const render = (over: Record<string, string> = {}): string => execFileSync('bash', [SCRIPT, '--render'], { cwd: ${parts.root}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'], ...VALUES, ...over } });

describe('serverless (Google Cloud Run)', ${parts.suite}() => {
${parts.fields}  let api: ChildProcess | undefined;
  let base: string;
  let log = '';
${parts.before}  after(async () => { api?.kill('SIGKILL');${parts.close} });

  it('fills in every value, and keeps secrets out of the files', () => {
    const text = render();
    assert.doesNotMatch(text, /__[A-Z_]+__/);
    assert.match(text, /name: DATABASE_URL\\n +valueFrom:\\n +secretKeyRef:\\n +name: ${m.name}-database-url\\n +key: "1"/);
    assert.doesNotMatch(text.split('---')[1]!, /owner-url/, 'the service cannot read the owner\\'s password');
  });

  it('refuses a movable image tag and values with odd characters', () => {
    const bad: Record<string, string>[] = [
      { IMAGE: 'europe-west1-docker.pkg.dev/demo-project/api/api:latest' },
      { NETWORK: 'x"}] evil' },
      { TRUST_PROXY: 'true' },${m.auth.mode === 'jwt' ? '' : "\n      { OIDC_ISSUER_URL: 'http://id.example.com' },"}
    ];
    for (const over of bad) assert.throws(() => render(over), JSON.stringify(over));
  });

  it('starts with the settings of the service, on the port it is given', async () => {
    const service = render().split('---')[1]!;
    const settings = Object.fromEntries([...service.matchAll(/- name: ([A-Z_]+)\\n +value: (".*")/g)].map(x => [x[1]!, JSON.parse(x[2]!) as string]));
    const port = await new Promise<number>(resolve => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: free } = s.address() as { port: number }; s.close(() => { resolve(free); }); }); });
    base = \`http://127.0.0.1:\${port}\`;
    // Only what needs a real cloud differs: the test database has no TLS, and no broker, cache or engine answers.
    const secrets = { DATABASE_URL: ${parts.databaseUrl}, DATABASE_SSL: 'false', DATABASE_SSL_EXEMPT_PRIVATE_NETWORK: 'true'${m.messaging ? `, MESSAGING_URL: '${m.messaging.provider === 'mqtt' ? 'mqtts' : 'tls'}://api:unused@127.0.0.1:1'` : ''}${m.auth.mode === 'jwt' ? ", JWT_SECRET: randomBytes(48).toString('base64url')" : ''}${m.documents ? ", MONGO_URL: process.env['MONGO_URL']!, MONGO_TLS_EXEMPT_PRIVATE_NETWORK: 'true'" : ''}${m.storage ? ", STORAGE_ACCESS_KEY_ID: 'test', STORAGE_SECRET_ACCESS_KEY: randomBytes(20).toString('hex')" : ''} };
    api = spawn(${parts.start}env: { PATH: process.env['PATH'], ...settings, ...secrets, PORT: String(port), K_SERVICE: '${m.name}-api' }, stdio: ['ignore', 'pipe', 'pipe'] });
    api.stdout!.on('data', (d: Buffer) => { log += d.toString(); });
    api.stderr!.on('data', (d: Buffer) => { log += d.toString(); });
    let ready = false;
    for (let i = 0; i < 150 && !ready && api.exitCode === null; i++) {
      ready = await fetch(base + '/api/health/ready').then(r => r.ok, () => false);
      if (!ready) await new Promise(r => { setTimeout(r, 200); });
    }
    assert.ok(ready, log);
    assert.equal((await fetch(base + '${secured}')).status, 401);
    assert.equal((await fetch(base + '/api/docs')).status, 404, 'no API documentation in production');
    const line = JSON.parse(log.split('\\n').find(l => l.includes('"logger":"request"')) ?? '{}') as Record<string, unknown>;
    assert.deepEqual([line['environment'], line['service'], line['severity']], ['production', '${m.name}-api', 'INFO'], 'JSON logs, which Cloud Logging reads');
  });

  it('stops within the 10 seconds Cloud Run gives it', async () => {
    const started = Date.now();
    const code = await new Promise<number | null>(resolve => { api!.once('exit', resolve); api!.kill('SIGTERM'); });
    assert.ok(Date.now() - started < 10_000);
    assert.ok(code === 0 || code === null || code === 143, String(code));
  });
});
`);
}
