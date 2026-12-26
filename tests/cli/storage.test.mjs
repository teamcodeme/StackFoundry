// Object storage (P5, ADR 0050): binary fields go to an S3-compatible bucket; the row keeps a reference, uploads are
// checked raw bodies, downloads are presigned redirects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-storage-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');
const migrations = dir => readdirSync(at(dir, 'apps/api/src/database/migrations')).filter(f => /^\d{4}-.*\.generated\.ts$/.test(f)).map(f => read(dir, `apps/api/src/database/migrations/${f}`)).join('\n');

test('storage: image fields become bucket references with checked uploads and presigned downloads', () => {
  const dir = project('tenant-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(migrations(dir), /"image" jsonb/, 'the column keeps a reference, not the bytes');
    assert.doesNotMatch(migrations(dir), /"image" bytea/);
    const base = 'apps/api/src/modules/core/entities/product/';
    const controller = read(dir, base + 'controllers/product.controller.generated.ts');
    assert.match(controller, /@Put\(':id\/image'\)\n {2}@RequirePermission\(PRODUCT_PERMISSIONS\.update\)/);
    assert.match(controller, /@Get\(':id\/image'\)\n {2}@RequirePermission\(PRODUCT_PERMISSIONS\.read\)\n {2}@Redirect\(\)/);
    assert.match(controller, /@Delete\(':id\/image'\)/);
    const service = read(dir, base + 'services/product.service.generated.ts');
    assert.match(service, /sniffImage\(body\)/, 'images are checked by their bytes');
    assert.match(service, /PayloadTooLargeException/);
    assert.match(read(dir, base + 'constants/product.constants.generated.ts'), /image: \{ kebab: 'image', image: true, maxBytes: 500000/);
    const dto = read(dir, base + 'dto/create-product.dto.generated.ts');
    assert.doesNotMatch(dto, /\bimage\b/, 'files are not part of the JSON body');
    const storage = read(dir, 'apps/api/src/storage/object-storage.generated.ts');
    assert.match(storage, /ChecksumSHA256/);
    assert.match(storage, /t\/\$\{tenant\}\//, 'keys carry the tenant');
    assert.match(storage, /expiresIn: this\.config\.urlTtlSeconds/);
    assert.match(read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts'), /FILE_ROUTE = \/\^\\\/api\\\/\(\?:products\)/, 'raw bodies only on upload routes');
    const cfg = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(cfg, /must use https in production \(or set STORAGE_TLS_EXEMPT_PRIVATE_NETWORK=true/);
    assert.match(cfg, /'STORAGE_URL_TTL_SECONDS', 60, 1, 900/);
    assert.match(read(dir, 'apps/api/package.json'), /"@aws-sdk\/client-s3": "3\.1197\.0"/);
    assert.match(read(dir, 'infrastructure/docker/compose.generated.yaml'), /storage-bucket:/);
    assert.ok(existsSync(at(dir, 'disaster-recovery/storage/check-objects.generated.mjs')));
    assert.ok(existsSync(at(dir, 'disaster-recovery/runbooks/object-storage-recovery.md')));
    assert.ok(existsSync(at(dir, 'tests/generated/storage/object-storage.test.ts')));
    // The contract and the typed SDK know the file routes.
    const openapi = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
    assert.match(openapi, /"\/api\/products\/\{id\}\/image":/);
    assert.match(openapi, /"\/api\/products\/\{id\}\/image\/url":/);
    assert.match(openapi, /\n {4}StoredFile:/);
    assert.match(read(dir, 'packages/contracts/src/index.generated.ts'), /export interface StoredFile \{/);
    const sdk = read(dir, 'packages/contracts/src/sdk/core/product.client.generated.ts');
    assert.match(sdk, /putImage\(id: string, data: Blob \| ArrayBuffer, contentType: string\): Promise<Product>/);
    assert.match(sdk, /imageUrl\(id: string/);
    assert.match(sdk, /removeImage\(id: string\): Promise<void>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('storage: refused for full-stack apps and per-schema or per-database tenancy, for now', () => {
  for (const [name, edit, message] of [
    ['fullstack-store', s => s.replace(/integrations:\n/, 'integrations:\n  storage: s3\n'), /supports mode: api for now/],
    ['schema-store', s => s.replace(/integrations:\n/, 'integrations:\n  storage: s3\n'), /supports tenancy single and shared for now/],
  ]) {
    const dir = project(name, d => {
      let s = readFileSync(config(d), 'utf8');
      if (!/^integrations:/m.test(s)) s += '\nintegrations:\n';
      writeFileSync(config(d), edit(s));
    });
    try {
      const out = cli(dir, 'generate');
      assert.notEqual(out.exitCode, 0, name);
      assert.match(out.stderr, message, name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
