// Questions in plain language (P5, ADR 0076): the option, the settings of each provider, the network rule and the SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');

function generated(name, check, edit = text => text, exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-ask-'));
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    const config = join(dir, 'config/stackfoundry.config.yaml');
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
    const result = run(['generate'], '0.0.0', { cwd: dir });
    assert.equal(result.exitCode, exitCode, result.stderr);
    check(dir, result);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('ask: off by default, and then nothing of it is generated', () => generated('doc-store', dir => {
  assert.equal(existsSync(join(dir, 'apps/api/src/ask')), false);
  assert.equal('@anthropic-ai/sdk' in JSON.parse(read(dir, 'apps/api/package.json')).dependencies, false);
  for (const path of ['.env.example', 'packages/contracts/openapi/openapi.generated.yaml', 'packages/contracts/src/sdk/client.generated.ts', 'apps/api/src/security/policies/policies.generated.ts']) {
    assert.doesNotMatch(read(dir, path), /\bAI_|\/api\/ask|ask:query|AskAnswer/, path);
  }
}, text => text.replace('ai:\n  provider: anthropic\n', '')));

test('ask: the Claude API through its SDK, with the limit per caller and the contract', () => generated('demo-store', dir => {
  assert.equal(JSON.parse(read(dir, 'apps/api/package.json')).dependencies['@anthropic-ai/sdk'], '1.25.0');
  assert.match(read(dir, 'apps/api/src/config/configuration.generated.ts'), /env\['AI_MODEL'\] \|\| 'claude-opus-5-6'/);
  assert.match(read(dir, 'apps/api/src/ask/ask.controller.generated.ts'), /@Throttle\(\{ default: \{ limit: ASK_LIMIT, ttl: 60_000 \} \}\)/);
  assert.match(read(dir, '.env.example'), /^AI_API_KEY=$/m);
  const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
  assert.match(contract, /\/api\/ask/);
  assert.match(read(dir, 'packages/contracts/src/sdk/client.generated.ts'), /ask\(question: string, options:/);
}));

test('ask: a server of your own needs no SDK, and Cloud Run gets its address', () => generated('tenant-store', dir => {
  assert.equal('@anthropic-ai/sdk' in JSON.parse(read(dir, 'apps/api/package.json')).dependencies, false);
  assert.match(read(dir, '.env.example'), /^AI_BASE_URL=\nAI_API_KEY=\nAI_MODEL=$/m);
  const service = read(dir, 'infrastructure/serverless/service.generated.yaml');
  assert.match(service, /name: AI_BASE_URL\n +value: "__AI_BASE_URL__"/);
  assert.match(service, /name: AI_API_KEY\n +valueFrom:/);
}));

test('ask: only the API of a Kubernetes deployment may reach the provider', () => generated('doc-store', dir => {
  const files = readdirSync(join(dir, 'deploy'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  const text = files.map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n');
  assert.match(text, /modelProvider: true/);
  assert.match(text, /if \$c\.modelProvider/);
  assert.match(text, /AI_API_KEY/);
}));

test('ask: an unknown provider is refused', () => generated('demo-store', (dir, result) => {
  assert.match(result.stderr, /provider/);
}, text => text.replace('provider: anthropic', 'provider: other'), 1));
