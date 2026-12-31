/**
 * Object storage (P5, ADR 0050): `integrations.storage: s3`. Binary fields (Blob, ImageBlob, AnyBlob) are kept in an
 * S3-compatible bucket (AWS S3, MinIO, Ceph, GCS XML API); the row keeps `{ key, contentType, size, sha256 }`.
 * Uploads are raw request bodies checked here (size, image magic bytes, SHA-256); downloads are short presigned URLs,
 * so the API never streams file bytes back and the bucket stays private.
 */
import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { stackOf } from '../shared/stack.js';

/** Entities with file fields. */
export const fileEntities = (m: ProjectModel): EntityModel[] => m.entities.filter(e => e.files?.length);

/** `^/api/(<resource>|...)/<uuid>/(<field>|...)$`: the only routes that take a raw (non-JSON) body. */
export function fileRoutePattern(m: ProjectModel): string {
  const alt = (xs: readonly string[]) => [...new Set(xs)].sort().map(x => x.replace(/[^A-Za-z0-9-]/g, '')).join('|');
  const es = fileEntities(m);
  return `^\\/api\\/(?:${alt(es.map(e => e.resource))})\\/[0-9a-fA-F-]{36}\\/(?:${alt(es.flatMap(e => e.files!.map(f => f.kebab)))})$`;
}

/** apps/api/src/storage/object-storage.generated.ts */
export function objectStorage(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Object storage (ADR 0050). The bucket is private: nothing is public-read, every download is a presigned GET that',
    '// expires after STORAGE_URL_TTL_SECONDS. Keys are made here (never from a request) and carry the tenant.',
    "import { createHash, randomUUID } from 'node:crypto';",
    "import { Injectable, Logger, ServiceUnavailableException, type OnApplicationShutdown } from '@nestjs/common';",
    "import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';",
    "import { getSignedUrl } from '@aws-sdk/s3-request-presigner';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    multi ? "import { currentContext } from '../common/request-context/request-context.generated.js';" : undefined,
    '',
    '/** What a row keeps about its file. */',
    'export interface StoredFile {',
    '  readonly key: string;',
    '  readonly contentType: string;',
    '  readonly size: number;',
    '  readonly sha256: string;',
    '}',
    '',
    '/** A media type without parameters, as RFC 6838 allows it (lower case). */',
    "export const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;",
    '',
    '/** The image type the bytes really are (PNG, JPEG, GIF or WebP), by their magic numbers; undefined for anything else. SVG is never an image here: it can carry script. */',
    'export function sniffImage(bytes: Buffer): string | undefined {',
    "  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';",
    "  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';",
    "  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'image/gif';",
    "  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';",
    '  return undefined;',
    '}',
    '',
    "const CACHE_CONTROL = 'private, no-store';",
    '',
    '/** Images open in the browser; anything else is saved, so a browser never renders a stranger\'s page under the address of the bucket. */',
    "const disposition = (filename: string, inline: boolean): string => `${inline ? 'inline' : 'attachment'}; filename=\"${filename.replace(/[^A-Za-z0-9._-]/g, '_')}\"`;",
    '',
    '@Injectable()',
    'export class ObjectStorage implements OnApplicationShutdown {',
    '  private readonly config = loadConfig().storage;',
    "  private readonly logger = new Logger('ObjectStorage');",
    '  private readonly client = new S3Client(this.options(this.config.endpoint));',
    '  /** Presigned URLs name the endpoint clients reach (STORAGE_PUBLIC_ENDPOINT), which can differ from the one the API uses. */',
    '  private readonly signer = this.config.publicEndpoint ? new S3Client(this.options(this.config.publicEndpoint)) : this.client;',
    '',
    '  /** A new key for a file of a record: `[t/<tenant>/]<resource>/<id>/<field>/<random>`. Never reused, so an old URL never shows a new file. */',
    '  key(resource: string, id: string, field: string): string {',
    multi ? lines(
      '    const tenant = currentContext()?.tenant?.id;',
      "    return `${tenant ? `t/${tenant}/` : 'global/'}${resource}/${id}/${field}/${randomUUID()}`;",
    ) : '    return `${resource}/${id}/${field}/${randomUUID()}`;',
    '  }',
    '',
    '  /** Stores the bytes; the bucket checks the SHA-256 the API computed, so a corrupted upload is refused. */',
    '  async put(key: string, body: Buffer, contentType: string, filename: string, inline: boolean): Promise<StoredFile> {',
    '    const digest = createHash(\'sha256\').update(body).digest();',
    '    try {',
    '      await this.client.send(new PutObjectCommand({',
    '        Bucket: this.config.bucket, Key: key, Body: body, ContentType: contentType, ContentLength: body.length,',
    '        // Kept with the object as well, because some servers (SeaweedFS) ignore what a presigned URL says about them.',
    '        ContentDisposition: disposition(filename, inline), CacheControl: CACHE_CONTROL,',
    '        // The store refuses a body that arrived damaged. Google Cloud Storage knows only the older header.',
    "        ...(this.config.checksum === 'md5' ? { ContentMD5: createHash('md5').update(body).digest('base64') } : { ChecksumSHA256: digest.toString('base64') }),",
    "        ...(this.config.serverSideEncryption ? { ServerSideEncryption: this.config.serverSideEncryption } : {}),",
    '      }));',
    '    } catch (err) {',
    "      this.logger.warn({ msg: 'upload failed', error: err instanceof Error ? err.name : String(err) });",
    "      throw new ServiceUnavailableException('File storage is unavailable. Try again later.');",
    '    }',
    "    return { key, contentType, size: body.length, sha256: digest.toString('hex') };",
    '  }',
    '',
    '  /** A presigned GET for the file. */',
    '  async url(file: StoredFile, filename: string, inline: boolean): Promise<string> {',
    '    return getSignedUrl(this.signer, new GetObjectCommand({',
    '      Bucket: this.config.bucket, Key: file.key, ResponseContentType: file.contentType,',
    '      ResponseContentDisposition: disposition(filename, inline),',
    '      ResponseCacheControl: CACHE_CONTROL,',
    '    }), { expiresIn: this.config.urlTtlSeconds });',
    '  }',
    '',
    '  /**',
    '   * Deletes an object the rows no longer point at. A failure is logged, not thrown: the row is already right, and the',
    '   * left-over object is found by disaster-recovery/storage/check-objects.generated.mjs (and expires with bucket lifecycle rules).',
    '   */',
    '  async remove(key: string): Promise<void> {',
    '    try {',
    '      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));',
    '    } catch (err) {',
    "      this.logger.warn({ msg: 'delete failed; object left in the bucket', key, error: err instanceof Error ? err.name : String(err) });",
    '    }',
    '  }',
    '',
    '  /** Whether the store answers, for the status API. A refusal is an answer: the API may not be allowed to see the bucket. */',
    '  async ping(): Promise<boolean> {',
    '    try {',
    '      await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));',
    '      return true;',
    '    } catch (err) {',
    "      return (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 403;",
    '    }',
    '  }',
    '',
    '  onApplicationShutdown(): void {',
    '    this.client.destroy();',
    '    if (this.signer !== this.client) this.signer.destroy();',
    '  }',
    '',
    '  private options(endpoint: string | undefined): S3ClientConfig {',
    '    const c = this.config;',
    '    return {',
    '      region: c.region, forcePathStyle: c.forcePathStyle, maxAttempts: 3,',
    "      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',",
    '      ...(endpoint ? { endpoint } : {}),',
    '      ...(c.accessKeyId && c.secretAccessKey ? { credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } } : {}),',
    '    };',
    '  }',
    '}',
  ));
}

/** apps/api/src/storage/storage.module.generated.ts */
export function storageModule(): string {
  return file(`${GENERATED_TS}
import { Global, Module } from '@nestjs/common';
import { ObjectStorage } from './object-storage.generated.js';

@Global()
@Module({ providers: [ObjectStorage], exports: [ObjectStorage] })
export class StorageModule {}
`);
}

/** Service methods of an entity with file fields: putFile, fileUrl, removeFile. */
export function fileServiceMethods(e: EntityModel, o: { owned: boolean; scopeArg: string; cached: boolean }): string | undefined {
  if (!e.files?.length) return undefined;
  const act = (a: string) => (o.owned ? `, ${q(a)}` : '');
  const policed = e.files.some(f => f.access);
  return lines(
    '',
    '  /**',
    '   * Stores a file (ADR 0050): checked here (size, image magic bytes), written to the bucket, then pointed at by the row.',
    '   * The previous file of the field is deleted once the row no longer points at it.',
    '   */',
    `  async putFile(id: string, field: ${e.name}FileField, body: Buffer, rawType: string | undefined): Promise<${e.name}ResponseDto> {`,
    `    const spec = ${UPN(e)}_FILES[field];`,
    policed ? '    if (spec.write && !spec.write.some(r => currentRoles(`${POLICY_ENTITY}:update`).includes(r))) throw new ForbiddenException(\'You may not change this file.\');' : undefined,
    "    if (body.length === 0) throw new BadRequestException('The file is empty.');",
    '    if (body.length > spec.maxBytes) throw new PayloadTooLargeException(`The file is larger than ${spec.maxBytes} bytes.`);',
    "    const declared = (rawType ?? '').split(';')[0]!.trim().toLowerCase();",
    '    const sniffed = sniffImage(body);',
    "    if (spec.image && !sniffed) throw new UnsupportedMediaTypeException('Only PNG, JPEG, GIF and WebP images are accepted.');",
    "    if (spec.image && declared !== sniffed) throw new UnsupportedMediaTypeException(`The image is ${sniffed}, but Content-Type says ${declared || 'nothing'}.`);",
    "    if (!MEDIA_TYPE.test(declared)) throw new UnsupportedMediaTypeException('Send the media type of the file in Content-Type.');",
    `    await this.uow.run(manager => this.load(id, manager${act('update')})${o.scopeArg});`,
    '    const stored = await this.storage.put(this.storage.key(RESOURCE, id, spec.kebab), body, declared, spec.kebab, spec.image);',
    '    let previous: StoredFile | null = null;',
    '    try {',
    '      await this.uow.run(async manager => {',
    `        const entity = await this.load(id, manager${act('update')});`,
    '        previous = entity[field];',
    '        entity[field] = stored;',
    `        await manager.save(${e.name}, entity);`,
    `      }${o.scopeArg});`,
    '    } catch (err) {',
    '      await this.storage.remove(stored.key);',
    '      throw err;',
    '    }',
    '    if (previous) await this.storage.remove((previous as StoredFile).key);',
    o.cached ? `    await this.cache.changed(RESOURCE, ${q(e.scope)});` : undefined,
    "    await this.audit.change('update', RESOURCE, id);",
    '    return this.findOne(id);',
    '  }',
    '',
    '  /** A short presigned URL for the file; 404 when the record has none (or the caller may not see the field). */',
    `  async fileUrl(id: string, field: ${e.name}FileField): Promise<string> {`,
    `    const spec = ${UPN(e)}_FILES[field];`,
    `    const entity = await this.uow.run(manager => this.load(id, manager)${o.scopeArg});`,
    policed ? "    if (spec.read && !spec.read.some(r => currentRoles(`${POLICY_ENTITY}:read`).includes(r))) throw new NotFoundException('No file.');" : undefined,
    '    const stored = entity[field];',
    "    if (!stored) throw new NotFoundException('No file.');",
    '    return this.storage.url(stored, spec.kebab, spec.image);',
    '  }',
    '',
    `  async removeFile(id: string, field: ${e.name}FileField): Promise<void> {`,
    policed ? `    const spec = ${UPN(e)}_FILES[field];\n    if (spec.write && !spec.write.some(r => currentRoles(\`\${POLICY_ENTITY}:update\`).includes(r))) throw new ForbiddenException('You may not change this file.');` : undefined,
    '    const previous = await this.uow.run(async manager => {',
    `      const entity = await this.load(id, manager${act('update')});`,
    '      const stored = entity[field];',
    "      if (!stored) throw new NotFoundException('No file.');",
    '      entity[field] = null;',
    `      await manager.save(${e.name}, entity);`,
    '      return stored;',
    `    }${o.scopeArg});`,
    '    await this.storage.remove(previous.key);',
    o.cached ? `    await this.cache.changed(RESOURCE, ${q(e.scope)});` : undefined,
    "    await this.audit.change('update', RESOURCE, id);",
    '  }',
  );
}

const UPN = (e: EntityModel) => e.name.toUpperCase();

/** Constants and the file-field type an entity's service and controller share. */
export function fileConstants(e: EntityModel): string | undefined {
  if (!e.files?.length) return undefined;
  return lines(
    '',
    `/** File fields in object storage (ADR 0050): the largest upload, whether only images are accepted, and the roles of field policies. */`,
    `export const ${UPN(e)}_FILES = {`,
    ...e.files.map(f => `  ${f.name}: { kebab: ${q(f.kebab)}, image: ${f.image}, maxBytes: ${f.maxBytes}, read: ${f.access?.read ? JSON.stringify(f.access.read) : 'undefined'} as readonly string[] | undefined, write: ${f.access?.write ? JSON.stringify(f.access.write) : 'undefined'} as readonly string[] | undefined },`),
    '} as const;',
    `export type ${e.name}FileField = keyof typeof ${UPN(e)}_FILES;`,
  );
}

/** PUT, GET (302 to a presigned URL) and DELETE per file field. */
export function fileEndpoints(e: EntityModel, guard: (a: string) => string, resp: readonly string[], idPipe: string): string[] {
  if (!e.files?.length || !e.actions.includes('update')) return [];
  return e.files.map(f => {
    const cap = f.name[0]!.toUpperCase() + f.name.slice(1);
    return lines(
      '',
      `  @Put(':id/${f.kebab}')`,
      guard('update'),
      `  @api.ApiConsumes(${f.image ? "'image/png', 'image/jpeg', 'image/gif', 'image/webp'" : "'application/octet-stream'"})`,
      "  @api.ApiBody({ schema: { type: 'string', format: 'binary' }, description: " + q(`The file as the raw request body, at most ${f.maxBytes} bytes${f.image ? '; PNG, JPEG, GIF or WebP' : ''}`) + ' })',
      `  @api.ApiOkResponse({ type: ${e.name}ResponseDto })`,
      "  @api.ApiNotFoundResponse({ description: 'Not found' })",
      "  @api.ApiPayloadTooLargeResponse({ description: 'File too large' })",
      "  @api.ApiUnsupportedMediaTypeResponse({ description: 'Wrong or missing media type' })",
      ...resp,
      `  put${cap}(${idPipe}, @Body() body: unknown, @Headers('content-type') contentType: string | undefined): Promise<${e.name}ResponseDto> {`,
      '    return this.service.putFile(id, ' + q(f.name) + ', rawBody(body), contentType);',
      '  }',
      '',
      `  @Get(':id/${f.kebab}')`,
      guard('read'),
      '  @Redirect()',
      "  @api.ApiFoundResponse({ description: 'Redirects to a short-lived presigned URL of the file' })",
      "  @api.ApiNotFoundResponse({ description: 'Not found, or no file' })",
      ...resp,
      `  async get${cap}(${idPipe}): Promise<{ url: string; statusCode: number }> {`,
      `    return { url: await this.service.fileUrl(id, ${q(f.name)}), statusCode: 302 };`,
      '  }',
      '',
      `  /** The same presigned URL as JSON, for browser apps that set it as an <img> or link source. */`,
      `  @Get(':id/${f.kebab}/url')`,
      guard('read'),
      "  @api.ApiOkResponse({ description: 'A short-lived presigned URL of the file', schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' } } } })",
      "  @api.ApiNotFoundResponse({ description: 'Not found, or no file' })",
      ...resp,
      `  async get${cap}Url(${idPipe}): Promise<{ url: string }> {`,
      `    return { url: await this.service.fileUrl(id, ${q(f.name)}) };`,
      '  }',
      '',
      `  @Delete(':id/${f.kebab}')`,
      '  @HttpCode(204)',
      guard('update'),
      "  @api.ApiNoContentResponse({ description: 'File removed' })",
      "  @api.ApiNotFoundResponse({ description: 'Not found, or no file' })",
      ...resp,
      `  remove${cap}(${idPipe}): Promise<void> {`,
      `    return this.service.removeFile(id, ${q(f.name)});`,
      '  }',
    );
  });
}

/** The raw-body helper of controllers with file endpoints. */
export const RAW_BODY_HELPER = lines(
  '',
  '/** The upload as bytes: the raw-body parser gives a Buffer; Fastify\'s own text/plain parser gives a string. */',
  'function rawBody(body: unknown): Buffer {',
  '  if (Buffer.isBuffer(body)) return body;',
  "  if (typeof body === 'string') return Buffer.from(body, 'utf8');",
  "  throw new UnsupportedMediaTypeException('Send the file as the raw request body with its own media type, not as JSON.');",
  '}',
);

/** disaster-recovery/storage/check-objects.generated.mjs — every file a row names is in the bucket, with its size; --orphans lists objects no row names. */
export function checkObjectsTool(m: ProjectModel): string {
  const sources = fileEntities(m).flatMap(e => e.files!.map(f => ({ table: e.table, column: f.column })));
  return file(lines(
    '#!/usr/bin/env node',
    '// GENERATED by StackFoundry (ADR 0050). Run after a database or bucket restore: both must agree before traffic returns.',
    '//   DATABASE_URL=... STORAGE_BUCKET=... [STORAGE_ENDPOINT=...] node disaster-recovery/storage/check-objects.generated.mjs [--orphans]',
    '// Exit 0: every referenced object exists with the size the row records. Exit 1: some are missing or differ. Exit 2: usage.',
    "import { createRequire } from 'node:module';",
    '',
    "const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));",
    "const { HeadObjectCommand, ListObjectsV2Command, S3Client } = require('@aws-sdk/client-s3');",
    "const { Client } = require('pg');",
    `const SOURCES = ${JSON.stringify(sources)};`,
    'const die = message => { console.error(`check-objects: ${message}`); process.exit(2); };',
    '',
    "if (!process.env.DATABASE_URL || !process.env.STORAGE_BUCKET) die('DATABASE_URL and STORAGE_BUCKET are required');",
    'const endpoint = process.env.STORAGE_ENDPOINT || undefined;',
    'const s3 = new S3Client({',
    "  region: process.env.STORAGE_REGION || 'us-east-1', forcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE ? process.env.STORAGE_FORCE_PATH_STYLE === 'true' : Boolean(endpoint),",
    '  ...(endpoint ? { endpoint } : {}),',
    '  ...(process.env.STORAGE_ACCESS_KEY_ID ? { credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY_ID, secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY } } : {}),',
    '});',
    'const bucket = process.env.STORAGE_BUCKET;',
    'const pg = new Client({ connectionString: process.env.DATABASE_URL });',
    'const referenced = new Set();',
    'let checked = 0;',
    'let bad = 0;',
    'try {',
    '  await pg.connect();',
    m.tenancy.mode === 'single' ? undefined : lines(
      '  // Row-level security would hide the rows of every tenant, and the check would find nothing wrong.',
      "  const { rows: [role] } = await pg.query('SELECT rolsuper OR rolbypassrls AS free FROM pg_roles WHERE rolname = current_user');",
      "  if (!role.free) die('DATABASE_URL needs a role that sees every tenant (BYPASSRLS), such as the one that makes the backups');",
    ),
    '  for (const { table, column } of SOURCES) {',
    '    // Identifiers come from the schema (generated), never from input.',
    '    const { rows } = await pg.query(`SELECT id, "${column}" AS file FROM "${table}" WHERE "${column}" IS NOT NULL`);',
    '    for (const row of rows) {',
    '      referenced.add(row.file.key);',
    '      checked++;',
    '      try {',
    '        const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: row.file.key }));',
    '        if (head.ContentLength !== row.file.size) { bad++; console.error(`size differs: ${table}.${column} ${row.id} (${head.ContentLength} != ${row.file.size})`); }',
    '      } catch (err) {',
    '        bad++;',
    "        console.error(`missing: ${table}.${column} ${row.id} (${err?.name ?? err})`);",
    '      }',
    '    }',
    '  }',
    "  if (process.argv.includes('--orphans')) {",
    '    let token;',
    '    do {',
    '      const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));',
    '      for (const o of page.Contents ?? []) if (!referenced.has(o.Key)) console.log(`orphan: ${o.Key}`);',
    '      token = page.IsTruncated ? page.NextContinuationToken : undefined;',
    '    } while (token);',
    '  }',
    '} finally {',
    '  await pg.end().catch(() => undefined);',
    '  s3.destroy();',
    '}',
    'console.log(`check-objects: ${checked} referenced, ${bad} missing or different`);',
    'process.exit(bad ? 1 : 0);',
  ));
}

/** disaster-recovery/runbooks/object-storage-recovery.md (scaffolded once). */
export function storageRunbook(m: ProjectModel): string {
  return `# Object storage recovery (${m.title})

File fields are kept in an S3-compatible bucket (ADR 0050); rows keep only \`{ key, contentType, size, sha256 }\`.
The database and the bucket must be restored to matching points in time.

## Before an incident

- Turn on **bucket versioning**: a deleted or overwritten object stays as a noncurrent version.
- Replicate the bucket to a second region or account (S3 Cross-Region Replication, MinIO site replication).
- Add a lifecycle rule that expires noncurrent versions after your recovery window (at least the PITR window of
  the database, so a database restore never points at a version that is already gone).
- Keep the bucket private (Block Public Access on). The API hands out presigned URLs only.
- Give the API credentials limited to \`s3:PutObject\`, \`s3:GetObject\` and \`s3:DeleteObject\` on this bucket.

## Restore

1. Restore the database (see the database runbook) to time T.
2. Restore the bucket to T: with versioning, restore the latest version of each object older than T; with
   replication, point \`STORAGE_ENDPOINT\`/\`STORAGE_BUCKET\` at the replica.
3. Check that they agree:

   \`\`\`sh
   ${stackOf(m).checkFiles}
   \`\`\`

   Exit 0 means every file a row names exists with the recorded size. Fix any \`missing\` line (restore that
   object's version) before traffic returns.
4. With \`--orphans\` it also lists objects that no row names (uploads whose row change failed, or files replaced while the
   delete failed). They are safe to delete once you have checked them.
`;
}

/** tests/generated/storage/object-storage.test.ts — uploads, downloads and deletes against a real S3-compatible server. */
export function storageTest(m: ProjectModel): string {
  const e = fileEntities(m).find(x => x.actions.includes('update') && x.actions.includes('create'))!;
  const image = e.files!.find(f => f.image);
  const f = image ?? e.files![0]!;
  const multi = m.tenancy.mode !== 'single';
  const base = `/api/${e.resource}`;
  return file(lines(
    GENERATED_TS,
    `// Object storage (ADR 0050) against a real S3-compatible server in TEST_STORAGE_URL (http://key:secret@host:port):`,
    '// checked uploads, presigned downloads, tenant keys, replace and delete.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { execFile } from 'node:child_process';",
    "import { promisify } from 'node:util';",
    "import { CreateBucketCommand, DeleteObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { insert${e.name} } from '../support/fixtures.generated.js';`,
    "import { loadConfig } from '../../../apps/api/src/config/configuration.generated.js';",
    "import { ObjectStorage } from '../../../apps/api/src/storage/object-storage.generated.js';",
    '',
    "const URL_ = process.env['TEST_STORAGE_URL'];",
    "// The owner connection (the test app later points DATABASE_URL at its own, row-level-secured login).",
    "const OWNER_URL = process.env['DATABASE_URL'] ?? '';",
    `const BASE = ${q(base)};`,
    `const FIELD = ${q(f.kebab)};`,
    `const MAX = ${f.maxBytes};`,
    "const BUCKET = 'sftest-' + randomUUID().slice(0, 8);",
    '// A 1x1 PNG.',
    "const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');",
    `const TYPE = ${q(f.image ? 'image/png' : 'application/pdf')};`,
    '',
    '// CI must run this suite: there a missing TEST_STORAGE_URL fails instead of skipping.',
    "const SKIP = URL_ || process.env['CI'] === 'true' ? false : 'set TEST_STORAGE_URL to a disposable S3-compatible server (MinIO)';",
    '',
    "describe('object storage', { skip: SKIP }, () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    '  let s3: S3Client;',
    '  let storageEnv: Record<string, string>;',
    '  /** The recovery check (disaster-recovery/storage/check-objects.generated.mjs): exit code and output. */',
    '  const checkObjects = async (): Promise<{ code: number; out: string }> => {',
    "    const tool = new URL('../../../../../../disaster-recovery/storage/check-objects.generated.mjs', import.meta.url);",
    '    try {',
    "      const r = await promisify(execFile)(process.execPath, [tool.pathname], { env: { ...process.env, ...storageEnv, STORAGE_BUCKET: BUCKET, DATABASE_URL: OWNER_URL } });",
    '      return { code: 0, out: r.stdout + r.stderr };',
    '    } catch (err) {',
    '      const e = err as { code?: number; stdout?: string; stderr?: string };',
    "      return { code: e.code ?? -1, out: (e.stdout ?? '') + (e.stderr ?? '') };",
    '    }',
    '  };',
    '  const put = (id: string, body: Buffer, type: string | undefined, token = admin, tenant?: string) => t.app.inject({',
    "    method: 'PUT', url: `${BASE}/${id}/${FIELD}`, payload: body,",
    `    headers: { authorization: \`Bearer \${token}\`, ...(type ? { 'content-type': type } : {})${multi ? ", 'x-tenant-id': tenant ?? t.tenantId" : ''} },`,
    '  });',
    "  const keyOf = async (id: string): Promise<string | undefined> => (await t.dataSource.query(" + q(`SELECT "${f.column}" AS file FROM "${e.table}" WHERE id = $1`) + ", [id]))[0]?.file?.key;",
    '  before(async () => {',
    "    assert.ok(URL_, 'TEST_STORAGE_URL is required in CI');",
    '    const u = new URL(URL_!);',
    "    const endpoint = `${u.protocol}//${u.host}`;",
    "    s3 = new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true, credentials: { accessKeyId: decodeURIComponent(u.username), secretAccessKey: decodeURIComponent(u.password) } });",
    '    await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));',
    '    storageEnv = { STORAGE_ENDPOINT: endpoint, STORAGE_ACCESS_KEY_ID: decodeURIComponent(u.username), STORAGE_SECRET_ACCESS_KEY: decodeURIComponent(u.password) };',
    '    t = await startTestApp({ ...storageEnv, STORAGE_BUCKET: BUCKET });',
    '    await t.reset();',
    '    admin = await t.admin();',
    '  });',
    '  after(async () => {',
    '    await t.close();',
    '    s3.destroy();',
    '  });',
    '',
    "  it('lets the store check an upload with MD5 too, the only way Google Cloud Storage knows', async () => {",
    "    process.env['STORAGE_CHECKSUM'] = 'md5';",
    '    try {',
    '      const store = new ObjectStorage();',
    "      const file = await store.put('global/check/' + randomUUID(), PNG, TYPE, 'check', true);",
    '      assert.equal((await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: file.key }))).ContentLength, PNG.length);',
    '      assert.equal(await store.ping(), true);',
    '      store.onApplicationShutdown();',
    '    } finally {',
    "      delete process.env['STORAGE_CHECKSUM'];",
    '    }',
    "    const google = { ...process.env, ...storageEnv, STORAGE_BUCKET: BUCKET, STORAGE_ENDPOINT: 'https://storage.googleapis.com' };",
    "    assert.equal(loadConfig(google).storage.checksum, 'md5');",
    '  });',
    '',
    ...(f.personal ? [
      "  it('deletes the file with the personal data of a record (ADR 0069)', async () => {",
      `    const row = await insert${e.name}(t.dataSource);`,
      '    assert.equal((await put(row.id, PNG, TYPE)).statusCode, 200);',
      '    const key = await keyOf(row.id);',
      "    assert.equal((await t.request('POST', `${BASE}/${row.id}/anonymize`, { token: admin })).status, 200);",
      '    assert.equal(await keyOf(row.id), undefined);',
      '    await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key! })));',
      '  });',
      '',
    ] : []),
    "  it('stores a checked upload and redirects downloads to a short presigned URL', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    '    const res = await put(row.id, PNG, TYPE);',
    '    assert.equal(res.statusCode, 200, res.body);',
    '    const body = JSON.parse(res.body);',
    `    assert.deepEqual(body.${f.name}, { contentType: TYPE, size: PNG.length, sha256: (await import('node:crypto')).createHash('sha256').update(PNG).digest('hex') });`,
    "    assert.ok(!res.body.includes('\"key\"'), 'the bucket key is never shown');",
    '    const key = await keyOf(row.id);',
    multi ? "    assert.ok(key?.startsWith(`t/${t.tenantId}/`), `keys carry the tenant: ${key}`);" : '    assert.ok(key, \'the row names the object\');',
    `    const get = await t.request('GET', \`\${BASE}/\${row.id}/\${FIELD}\`, { token: admin });`,
    '    assert.equal(get.status, 302);',
    "    const location = String(get.headers['location']);",
    "    assert.match(location, /X-Amz-Expires=60\\b/, 'presigned for 60 seconds by default');",
    '    const download = await fetch(location);',
    '    assert.equal(download.status, 200);',
    '    assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG);',
    "    assert.equal(download.headers.get('content-type'), TYPE);",
    `    const asJson = await t.request('GET', \`\${BASE}/\${row.id}/\${FIELD}/url\`, { token: admin });`,
    '    assert.equal(asJson.status, 200);',
    "    assert.match(asJson.body.url, /X-Amz-Signature=/, 'the same presigned URL, as JSON for browser apps');",
    '  });',
    '',
    "  it('the recovery check finds every file a row names, and reports one that is gone', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    '    assert.equal((await put(row.id, PNG, TYPE)).statusCode, 200);',
    '    const ok = await checkObjects();',
    '    assert.equal(ok.code, 0, ok.out);',
    '    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: (await keyOf(row.id))! }));',
    '    const lost = await checkObjects();',
    '    assert.equal(lost.code, 1, lost.out);',
    '    assert.match(lost.out, new RegExp(`missing: .*${row.id}`));',
    "    await t.dataSource.query(" + q(`UPDATE "${e.table}" SET "${f.column}" = NULL WHERE id = $1`) + ", [row.id]);",
    '  });',
    '',
    "  it('refuses empty, oversized, mislabelled and non-image uploads', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    '    assert.equal((await put(row.id, Buffer.alloc(0), TYPE)).statusCode, 400);',
    '    assert.equal((await put(row.id, Buffer.concat([PNG, Buffer.alloc(MAX)]), TYPE)).statusCode, 413);',
    image ? lines(
      "    assert.equal((await put(row.id, PNG, 'image/jpeg')).statusCode, 415, 'Content-Type must match the bytes');",
      "    assert.equal((await put(row.id, Buffer.from('<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>'), 'image/svg+xml')).statusCode, 415, 'SVG is not accepted as an image');",
    ) : "    assert.equal((await put(row.id, PNG, 'not a type')).statusCode, 415);",
    '    assert.equal((await put(row.id, PNG, undefined)).statusCode, 415);',
    "    assert.equal(await keyOf(row.id), undefined, 'nothing was stored');",
    '  });',
    '',
    "  it('checks access like an update, and finds nothing for an unknown record', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    '    assert.equal((await put(row.id, PNG, TYPE, await t.token([]))).statusCode, 403);',
    '    assert.equal((await put(randomUUID(), PNG, TYPE)).statusCode, 404);',
    multi ? "    assert.equal((await put(row.id, PNG, TYPE, admin, await t.createTenant())).statusCode, 403, 'a tenant the caller is not a member of is refused');" : undefined,
    `    assert.equal((await t.request('GET', \`\${BASE}/\${row.id}/\${FIELD}\`, { token: admin })).status, 404, 'no file yet');`,
    "    assert.equal((await t.request('POST', BASE + '/' + row.id + '/' + FIELD, { token: admin, raw: 'x', headers: { 'content-type': 'application/octet-stream' } })).status >= 400, true);",
    "    assert.equal((await t.request('POST', BASE, { token: admin, raw: 'x', headers: { 'content-type': 'application/octet-stream' } })).status, 415, 'raw bodies only reach the upload routes');",
    '  });',
    '',
    "  it('replaces and deletes files, removing the objects the rows no longer name', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    '    assert.equal((await put(row.id, PNG, TYPE)).statusCode, 200);',
    '    const first = (await keyOf(row.id))!;',
    '    assert.equal((await put(row.id, PNG, TYPE)).statusCode, 200);',
    '    const second = (await keyOf(row.id))!;',
    '    assert.notEqual(first, second, \'every upload gets a new key\');',
    '    await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: first })), \'the replaced object is deleted\');',
    `    assert.equal((await t.request('DELETE', \`\${BASE}/\${row.id}/\${FIELD}\`, { token: admin })).status, 204);`,
    '    assert.equal(await keyOf(row.id), undefined);',
    '    await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: second })));',
    `    assert.equal((await t.request('DELETE', \`\${BASE}/\${row.id}/\${FIELD}\`, { token: admin })).status, 404);`,
    e.actions.includes('delete') && !e.features.softDelete ? lines(
      '    assert.equal((await put(row.id, PNG, TYPE)).statusCode, 200);',
      '    const third = (await keyOf(row.id))!;',
      `    assert.equal((await t.request('DELETE', \`\${BASE}/\${row.id}\`, { token: admin })).status, 204);`,
      "    await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: third })), 'deleting the record deletes its objects');",
    ) : undefined,
    '  });',
    '});',
  ));
}
