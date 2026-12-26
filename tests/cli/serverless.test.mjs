// Serverless on AWS Lambda (P5, ADR 0054): the same hardened app behind API Gateway, secrets from Secrets Manager.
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
