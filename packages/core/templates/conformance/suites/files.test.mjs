// Files of records in object storage (ADR 0050): checked when they come in, read through links that soon end, and gone with
// what they belong to.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, multiTenant, usable } from '../lib/api.mjs';
import { deleteObject, putObject, storageSettings } from '../lib/s3.mjs';

const { storage } = JSON.parse(process.env.CONFORMANCE_SECRETS);
const missing = storage || process.env.CI ? false : 'set TEST_STORAGE_URL to a disposable S3-compatible server (http://key:secret@host:port)';
const skip = model.features.storage ? missing : 'the project keeps no files';

// A PNG of one pixel.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sampleOf = file => (file.image ? { type: 'image/png', bytes: PNG } : { type: 'text/html', bytes: Buffer.from('<script>alert(1)</script>') });
const holders = model.features.storage ? usable(e => e.files?.length && e.actions.includes('update')) : [];

/** The files of one record. */
class Files {
  constructor(records, id, file) {
    Object.assign(this, { records, id, file, path: `/${id}/${file.path}` });
  }

  put(bytes = sampleOf(this.file).bytes, type = sampleOf(this.file).type) {
    return this.records.call('PUT', this.path, undefined, { raw: bytes, headers: type ? { 'content-type': type } : {} });
  }

  async keep(...sent) {
    const answer = await this.put(...sent);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }

  async link() {
    return (await this.records.expect(200, 'GET', `${this.path}/url`)).url;
  }
}

const statusOf = async link => {
  const answer = await fetch(link);
  await answer.arrayBuffer();
  return answer.status;
};
const keyOf = link => decodeURIComponent(new URL(link).pathname).slice(storage.bucket.length + 2);

/** Compares the rows with the bucket, as after a restore: [exit code, output]. */
async function compare(...options) {
  const [program, ...parameters] = model.service.files;
  const child = spawn(program, [...parameters, ...options], {
    cwd: new URL(`../../../${model.service.directory}/`, import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...storageSettings(storage), DATABASE_SSL: 'false', DATABASE_URL: process.env.CONFORMANCE_OWNER_DATABASE_URL ?? process.env.DATABASE_URL },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { output += text; });
  return [await new Promise((resolve, reject) => child.once('error', reject).once('close', resolve)), output];
}

describe('files', { skip }, () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());

  for (const entity of holders) {
    for (const file of entity.files) {
      const start = async () => {
        const records = api.records(entity.name);
        const created = await records.create();
        assert.equal(created[file.name], null, 'a new record has no file');
        return new Files(records, created.id, file);
      };
      const name = `${entity.name}.${file.name}`;

      it(`gives ${name} back as it came, through a link that ends`, async () => {
        const files = await start();
        const { type, bytes } = sampleOf(file);
        const about = { contentType: type, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
        assert.deepEqual((await files.keep())[file.name], about);
        assert.deepEqual((await files.records.read(files.id))[file.name], about, 'nobody learns the key of the object');
        const redirect = await files.records.call('GET', files.path);
        assert.equal(redirect.status, 302);
        for (const link of [redirect.headers.location, await files.link()]) {
          assert.match(link, /[?&]X-Amz-Expires=60(&|$)/);
          assert.match(keyOf(link), new RegExp(`^${multiTenant ? (entity.global ? 'global/' : `t/${api.tenant}/`) : ''}${entity.resource}/${files.id}/${file.path}/[0-9a-f-]{36}$`));
          const answer = await fetch(link);
          assert.equal(answer.status, 200);
          assert.deepEqual(Buffer.from(await answer.arrayBuffer()), bytes);
          assert.equal(answer.headers.get('content-type'), type);
          assert.equal(answer.headers.get('content-disposition'), `${file.image ? 'inline' : 'attachment'}; filename="${file.path}"`, 'only images open in a browser');
          assert.equal(answer.headers.get('cache-control'), 'private, no-store');
          assert.equal(await statusOf(link.split('?')[0]), 403, 'the bucket is private');
        }
      });

      it(`refuses what is no proper ${name}`, async () => {
        const files = await start();
        const { type, bytes } = sampleOf(file);
        const cases = [
          [400, Buffer.alloc(0), type], [413, Buffer.concat([bytes, Buffer.alloc(file.maxBytes)]), type], [415, bytes, null], [415, bytes, 'no-type'], [415, Buffer.from('{}'), 'application/json'],
          ...(file.image ? [[415, bytes, 'image/jpeg'], [415, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'], [415, Buffer.from('text'), 'image/png']] : []),
        ];
        for (const [status, sent, as] of cases) assert.equal((await files.put(sent, as)).status, status, `${sent.length} bytes as ${as}`);
        assert.equal((await files.records.read(files.id))[file.name], null);
        assert.equal((await files.records.call('GET', files.path)).status, 404);
        assert.equal((await files.records.call('GET', `${files.path}/url`)).status, 404);
        assert.equal((await files.records.call('DELETE', files.path)).status, 404);
        const inBody = await files.records.call('PATCH', `/${files.id}`, { [file.name]: null, ...files.records.version(await files.records.read(files.id)) });
        assert.equal(inBody.status, 400, 'a body cannot set a file');
      });

      it(`asks who may see and change ${name}`, async () => {
        const files = await start();
        await files.keep();
        const as = (token, id = files.id) => new Files(files.records.as(token), id, file);
        assert.equal((await as(api.badTokens().expired).put()).status, 401);
        assert.equal((await as(await api.token([])).put()).status, 403);
        assert.equal((await as(await api.token([])).records.call('DELETE', files.path)).status, 403);
        assert.equal((await as(files.records.caller.token, randomUUID()).put()).status, 404);
        if (multiTenant && !entity.global) {
          const theirs = new Files(api.records(entity.name, await api.createTenant()), files.id, file);
          assert.equal((await theirs.put()).status, 404);
          assert.equal((await theirs.records.call('GET', files.path)).status, 404);
          assert.equal((await theirs.records.call('DELETE', files.path)).status, 404);
        }
        for (const [kind, allowed, action, status] of [['GET', file.read, 'read', 404], ['PUT', file.write, 'update', 403]]) {
          const role = allowed && (entity.roles[action] ?? []).find(r => !allowed.includes(r) && r !== model.tenancy.platformRole);
          if (!role) continue;
          const caller = as(await api.token([role]));
          assert.equal((kind === 'PUT' ? await caller.put() : await caller.records.call('GET', files.path)).status, status, `${role} ${kind}`);
        }
        assert.equal(await statusOf(await files.link()), 200, 'the file is still the same');
      });

      it(`leaves nothing behind of ${name}`, async () => {
        const files = await start();
        await files.keep();
        const first = await files.link();
        await files.keep();
        const second = await files.link();
        assert.notEqual(keyOf(first), keyOf(second));
        assert.deepEqual([await statusOf(first), await statusOf(second)], [404, 200], 'the new file replaces the old one');
        assert.equal((await files.records.call('DELETE', files.path)).status, 204);
        assert.equal(await statusOf(second), 404);
        assert.equal((await files.records.read(files.id))[file.name], null);
        if (!entity.actions.includes('delete')) return;
        await files.keep();
        const third = await files.link();
        await files.records.expect(204, 'DELETE', `/${files.id}`);
        assert.equal(await statusOf(third), entity.features.softDelete ? 200 : 404, 'a deleted record keeps its file only when it can be restored');
      });

      it(`forgets ${name} with the person`, { skip: file.personal ? false : 'it says nothing about a person' }, async () => {
        const files = await start();
        await files.keep();
        const link = await files.link();
        const { fields } = await files.records.expect(200, 'POST', `/${files.id}/anonymize`);
        assert.ok(fields.includes(file.name));
        assert.equal(await statusOf(link), 404);
        assert.equal((await files.records.read(files.id))[file.name], null);
      });
    }
  }

  it('finds after a restore which files are missing, and which belong to nobody', { skip: holders.length ? false : 'no entity fits' }, async () => {
    const [entity] = holders;
    const records = api.records(entity.name);
    const [kept, lost] = [new Files(records, (await records.create()).id, entity.files[0]), new Files(records, (await records.create()).id, entity.files[0])];
    await kept.keep();
    await lost.keep();
    const key = keyOf(await lost.link());
    await putObject(storage, 'left/behind', 'x');
    const [, before] = await compare();
    assert.ok(!before.includes(lost.id) && !before.includes(kept.id), before);
    await deleteObject(storage, key);
    const [code, after] = await compare('--orphans');
    assert.notEqual(code, 0, 'a script must stop here');
    assert.match(after, new RegExp(`^missing: .*${lost.id}`, 'm'));
    assert.match(after, /^orphan: left\/behind$/m);
    assert.ok(!after.includes(kept.id), after);
    await deleteObject(storage, 'left/behind');
  });
});
