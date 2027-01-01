// Serverless: AWS Lambda (ADR 0054, a handler behind API Gateway) and Google Cloud Run (ADR 0067, the container image).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-serverless-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');
const edit = (dir, fn) => writeFileSync(config(dir), fn(readFileSync(config(dir), 'utf8')));

test('serverless: handler, SAM template, packaging script, runbook and test', () => {
  const dir = project('schema-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const handler = read(dir, 'apps/api/src/serverless/lambda.generated.ts');
    assert.match(handler, /import awsLambdaFastify from '@fastify\/aws-lambda';/);
    assert.match(handler, /const app = await createApp\(AppModule\);/, 'the same hardened app as the HTTP server');
    assert.match(handler, /process\.env\[key\] \?\?= value;/, 'a secret never overrides a deployment setting');
    assert.match(handler, /\^\[A-Z\]\[A-Z0-9_\]\*\$/, 'secret keys are checked');
    assert.match(handler, /started = undefined; throw error;/, 'a failed cold start is retried');
    const sam = read(dir, 'infrastructure/serverless/template.generated.yaml');
    assert.match(sam, /^Transform: AWS::Serverless-2016-10-31$/m);
    assert.match(sam, /Runtime: nodejs22\.x/);
    assert.match(sam, /Handler: dist\/serverless\/lambda\.generated\.handler/);
    assert.match(sam, /ReservedConcurrentExecutions: !Ref ReservedConcurrency/);
    assert.match(sam, /AWSSecretsManagerGetSecretValuePolicy:\n {12}SecretArn: !Ref AppSecretsArn/);
    assert.match(sam, /TRUST_PROXY: '1'/);
    assert.match(sam, /ThrottlingRateLimit: 100/);
    assert.match(sam, /Default: 'https:\/\/shop\.example\.com'/);
    assert.doesNotMatch(sam, /DATABASE_URL:|JWT_SECRET:/, 'no secret in the function configuration');
    assert.match(sam, /NODE_EXTRA_CA_CERTS: !If \[HasOwnAuthority, /, 'the authority of Amazon RDS is not in Node.js');
    const pkg = 'infrastructure/serverless/package.generated.sh';
    assert.match(read(dir, pkg), /npm install --omit=dev --ignore-scripts/);
    assert.ok(statSync(at(dir, pkg)).mode & 0o100, 'packaging script is executable');
    assert.match(read(dir, 'disaster-recovery/runbooks/serverless-recovery.md'), /## Region loss/);
    assert.match(read(dir, 'tests/generated/serverless/lambda.test.ts'), /secretsmanager\\\.GetSecretValue/);
    assert.match(read(dir, 'apps/api/package.json'), /"@fastify\/aws-lambda": "6\.4\.2"/);
    assert.match(read(dir, 'apps/api/package.json'), /"@aws-sdk\/client-secrets-manager": "3\.1197\.0"/);
    assert.match(read(dir, 'apps/api/package.json'), /dist-test\/tests\/generated\/serverless\/\*\*\/\*\.test\.js/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const off = project('demo-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'apps/api/src/serverless')), false);
    assert.equal(existsSync(at(off, 'infrastructure/serverless')), false);
  } finally { rmSync(off, { recursive: true, force: true }); }
});

test('serverless: refused where Lambda does not fit, and high security needs Secrets Manager', () => {
  const cases = [
    ['demo-store', s => s + 'deployment:\n  serverless: aws-lambda\n', /serverless \(ADR 0054\): the outbox relay and event consumers need a long-running process/],
    ['schema-store', s => s.replace('provider: aws-secrets-manager', 'provider: env'), /high security on Lambda needs security\.secrets\.provider: aws-secrets-manager/],
    ['schema-store', s => s.replace('serverless: aws-lambda', 'serverless: aws-lambda\n  kubernetes: true'), /choose either deployment\.kubernetes or deployment\.serverless/],
    ['schema-store', s => s.replace('tenancy:\n  mode: schema', 'tenancy:\n  mode: database'), /does not fit short-lived instances/],
    ['schema-store', s => s.replace('serverless: aws-lambda', 'serverless: gcp-functions'), /serverless/],
  ];
  for (const [name, change, why] of cases) {
    const dir = project(name, d => edit(d, change));
    try {
      const r = cli(dir, 'generate');
      assert.notEqual(r.exitCode, 0, String(why));
      assert.match(r.stderr, why);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('serverless: Google Cloud Run runs the container image, with pinned versions and a separate migration job', () => {
  const dir = project('tenant-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const service = read(dir, 'infrastructure/serverless/service.generated.yaml');
    assert.match(service, /image: __IMAGE__/);
    assert.match(service, /minScale: '1'/, 'the outbox relay works between requests');
    assert.match(service, /cpu-throttling: 'false'/);
    assert.doesNotMatch(service, /owner/i, 'the service does not know the owner of the schema');
    assert.match(read(dir, 'infrastructure/serverless/migrate-job.generated.yaml'), /tenant-store-database-owner-url/);
    assert.ok(statSync(at(dir, 'infrastructure/serverless/deploy.generated.sh')).mode & 0o100, 'the deploy script is executable');
    assert.match(read(dir, 'disaster-recovery/runbooks/serverless-recovery.md'), /## Region loss/);
    assert.ok(existsSync(at(dir, 'tests/generated/serverless/cloud-run.test.ts')));
    assert.equal(existsSync(at(dir, 'apps/api/src/serverless')), false, 'no handler');
    assert.doesNotMatch(read(dir, 'apps/api/package.json'), /aws-lambda|client-secrets-manager/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [language, name, memory, migrate, definition, severity, authority] of [
  ['Go', 'go-run-store', '512Mi', '/app/api, migrate', 'apps/api/internal/app/app.generated.go', /CloudLogging: +true/, /SSL_CERT_FILE/],
  ['Java', 'java-run-store', '768Mi', 'java, -jar, /app/api.jar, migrate', 'apps/api/src/main/java/javarunstore/api/app/ServiceDefinition.java', /\.cloudLogging\(true\)/, /javax\.net\.ssl\.trustStore/],
]) test(`serverless: a ${language} service runs on Google Cloud Run with the same files, and commands of its own`, () => {
  const dir = project(name);
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(read(dir, 'infrastructure/serverless/service.generated.yaml'), /minScale: '1'/);
    for (const f of ['service', 'migrate-job']) assert.ok(read(dir, `infrastructure/serverless/${f}.generated.yaml`).includes(`memory: ${memory}\n`), f);
    assert.ok(read(dir, 'infrastructure/serverless/migrate-job.generated.yaml').includes(`command: [${migrate}]`));
    assert.ok(statSync(at(dir, 'infrastructure/serverless/deploy.generated.sh')).mode & 0o100, 'the deploy script is executable');
    assert.match(read(dir, definition), severity);
    const runbook = read(dir, 'disaster-recovery/runbooks/serverless-recovery.md');
    assert.match(runbook, authority);
    assert.doesNotMatch(runbook, /Node\.js|NODE_EXTRA/);
    assert.match(read(dir, 'package.json'), /"test": ".*test:serverless/);
    assert.match(cli(dir, 'generate').stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('serverless: a Go service runs on AWS Lambda as one program, with the template of every language', () => {
  const dir = project('go-lambda-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const sam = read(dir, 'infrastructure/serverless/template.generated.yaml');
    assert.match(sam, /Runtime: provided\.al2023\n {4}Architectures: \[arm64\]/);
    assert.match(sam, /Handler: bootstrap/);
    assert.match(sam, /METRICS_ENABLED: 'false'/, 'nothing can read a second port');
    assert.match(sam, /S3CrudPolicy:\n {12}BucketName: !Ref StorageBucket/, 'the role of the function may use the bucket');
    assert.match(sam, /SSL_CERT_DIR: !If \[HasOwnAuthority, \/var\/task\/certificates, !Ref AWS::NoValue\]/);
    assert.doesNotMatch(sam, /DATABASE_URL:|JWT_SECRET:/, 'no secret in the function configuration');
    const pkg = 'infrastructure/serverless/package.generated.sh';
    assert.match(read(dir, pkg), /GOOS=linux GOARCH=arm64 go build .* -o "\$out\/bootstrap" \.\/cmd\/api/);
    assert.doesNotMatch(read(dir, pkg), /npm/);
    assert.ok(statSync(at(dir, pkg)).mode & 0o100, 'packaging script is executable');
    assert.match(read(dir, 'disaster-recovery/runbooks/serverless-recovery.md'), /## Region loss/);
    assert.match(read(dir, '.gitignore'), /^infrastructure\/serverless\/\.build\/$/m);
    assert.match(read(dir, 'package.json'), /"test": ".*test:serverless/);
    assert.match(cli(dir, 'generate').stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('serverless: Google Cloud Run goes down to zero when nothing works between requests', () => {
  const dir = project('schema-store', d => edit(d, s => s.replace('serverless: aws-lambda', 'serverless: google-cloud-run').replace('provider: aws-secrets-manager', 'provider: gcp-secret-manager')));
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const service = read(dir, 'infrastructure/serverless/service.generated.yaml');
    assert.match(service, /minScale: '0'/);
    assert.match(service, /cpu-throttling: 'true'/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('serverless: refused where Google Cloud Run does not fit', () => {
  const cases = [
    [s => s.replace('serverless: google-cloud-run', 'serverless: google-cloud-run\n  kubernetes: true'), /choose either deployment\.kubernetes or deployment\.serverless/],
    [s => s.replace('provider: gcp-secret-manager', 'provider: env'), /reads its secrets from Google Secret Manager/],
  ];
  for (const [change, why] of cases) {
    const dir = project('tenant-store', d => edit(d, change));
    try {
      const r = cli(dir, 'generate');
      assert.notEqual(r.exitCode, 0, String(why));
      assert.match(r.stderr, why);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const grpc = project('demo-store', d => edit(d, s => s + 'deployment:\n  serverless: google-cloud-run\n'));
  try { assert.match(cli(grpc, 'generate').stderr, /Cloud Run opens one port/); } finally { rmSync(grpc, { recursive: true, force: true }); }
});
