// What a record goes through: who changed it, drafts, readers, archive, delete and restore.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, assertSame, editOf, usable } from '../lib/api.mjs';
import { accepts, has } from '../lib/contract.mjs';

const FEATURES = ['audited', 'softDelete', 'draftable', 'trackViews', 'archiveStatus', 'activeStatus'];

for (const entity of usable(e => FEATURES.some(name => e.features[name]))) {
  describe(`${entity.name} from start to end`, () => {
    const { features } = entity;
    const route = (method, action) => has(method, `/api/${entity.resource}/{id}/${action}`);
    let api;
    let records;
    before(async () => { api = await Api.connect(); records = api.records(entity.name); });
    afterEach(() => api.clear());
    const by = async sub => records.as(await api.admin({ sub }));
    const unknown = async (method, action, body) => records.expect(404, method, `/${randomUUID()}/${action}`, body);

    if (features.audited) it('says who made and who last changed it, and takes nobody\'s word for it', async () => {
      const [author, editor] = [`author-${randomUUID()}`, `editor-${randomUUID()}`];
      const created = await (await by(author)).create();
      assert.deepEqual([created.createdBy, created.lastModifiedBy, created.lastModifiedDate], [author, author, created.createdDate]);
      assert.ok(Math.abs(Date.parse(created.createdDate) - Date.now()) < 60_000);
      const changed = await (await by(editor)).edit(created);
      assert.deepEqual([changed.createdBy, changed.createdDate, changed.lastModifiedBy], [author, created.createdDate, editor]);
      assert.ok(Date.parse(changed.lastModifiedDate) >= Date.parse(created.createdDate));
      if (accepts('GET', `/api/${entity.resource}`, 'createdBy.equals')) assert.deepEqual(await records.ids(`createdBy.equals=${author}&sort=lastModifiedDate,desc`), [created.id]);
      for (const forged of [{ createdBy: 'someone-else' }, { lastModifiedDate: '2000-01-01T00:00:00Z' }]) await records.expect(400, 'POST', '', { ...(await records.body()), ...forged });
    });

    if (route('GET', 'history')) it('has a history, newest first', async () => {
      const editor = `editor-${randomUUID()}`;
      const created = await records.create();
      await (await by(editor)).edit(created);
      const history = await records.expect(200, 'GET', `/${created.id}/history`);
      assert.deepEqual(history.map(entry => entry.action), ['data.update', 'data.create']);
      assert.equal(history[0].actor, editor);
      await unknown('GET', 'history');
    });

    if (features.softDelete) {
      it('comes back after a delete', async () => {
        const created = await records.create();
        await records.expect(204, 'DELETE', `/${created.id}`);
        assert.deepEqual(await records.ids(`id.equals=${created.id}`), []);
        await records.expect(404, 'GET', `/${created.id}`);
        await records.expect(404, 'DELETE', `/${created.id}`);
        await records.expect(404, 'PATCH', `/${created.id}`, records.version(created));
        assert.equal((await records.expect(200, 'POST', `/${created.id}/restore`)).id, created.id);
        await records.read(created.id);
        await records.expect(404, 'POST', `/${created.id}/restore`);
        await unknown('POST', 'restore');
      });

      const unique = entity.fields.find(f => f.unique && f.examples.length && !f.version);
      if (unique) it(`frees its ${unique.name} when it is deleted, and stays away when another has it by then`, async () => {
        const body = await records.body();
        const created = await records.create(body);
        await records.expect(204, 'DELETE', `/${created.id}`);
        assert.equal((await records.create(body))[unique.name], created[unique.name]);
        await records.expect(409, 'POST', `/${created.id}/restore`);
      });
    }

    if (features.draftable) it('changes in a draft first, and in public when the draft is published', async () => {
      const created = await records.create();
      const draft = await records.expect(201, 'POST', `/${created.id}/draft`);
      assert.notEqual(draft.id, created.id);
      assert.deepEqual([created.isDraft, draft.isDraft, draft.draftOfId], [false, true, created.id]);
      for (const field of entity.fields) if (!field.version && field.name in created) assertSame(field, draft[field.name], created[field.name]);
      const lists = await Promise.all(['', 'isDraft.equals=true&', `draftOfId.equals=${created.id}&`].map(filter => records.ids(`${filter}id.equals=${draft.id}`)));
      assert.deepEqual(lists, [[], [draft.id], [draft.id]], 'lists leave drafts out unless they ask for them');
      await records.expect(400, 'POST', `/${draft.id}/draft`);
      await records.expect(400, 'POST', `/${created.id}/publish`);
      const change = editOf(entity);
      await records.edit(draft, change);
      assert.deepEqual(await records.read(created.id), created, 'the draft changed, not the record');
      const published = await records.expect(200, 'POST', `/${draft.id}/publish`);
      assert.deepEqual([published.id, published.isDraft], [created.id, false]);
      for (const field of entity.fields) if (field.name in change) assertSame(field, published[field.name], change[field.name]);
      if (entity.version) assert.ok(published[entity.version] > created[entity.version]);
      await records.expect(404, 'GET', `/${draft.id}`);
    });

    if (features.trackViews) {
      it('knows who should see it, and who has', async () => {
        const [reader, other] = [`reader-${randomUUID()}`, `other-${randomUUID()}`];
        const { id } = await records.create();
        const receipts = async () => new Map((await records.expect(200, 'GET', `/${id}/receipts`)).map(r => [r.receiver, r]));
        const assigned = await records.expect(200, 'POST', `/${id}/assign-receivers`, { receivers: [reader, other, reader] });
        assert.deepEqual(assigned.map(r => [r.receiver, r.seen]).sort(), [[other, false], [reader, false]]);
        assert.equal((await (await by(reader)).expect(200, 'GET', `/${id}/view`)).id, id);
        const seen = await receipts();
        assert.deepEqual([seen.get(reader).seen, seen.get(other).seen], [true, false]);
        await records.expect(200, 'POST', `/${id}/assign-receivers`, { receivers: [reader] });
        await (await by(reader)).expect(200, 'GET', `/${id}/view`);
        assert.deepEqual((await receipts()).get(reader), seen.get(reader), 'the first time counts');
        await unknown('GET', 'view');
      });

      it('refuses lists of receivers that make no sense', async () => {
        const { id } = await records.create();
        for (const body of [{ receivers: [] }, { receivers: 'x' }, { receivers: [''] }, { receivers: ['x'.repeat(256)] }, { receivers: [1] }, { receivers: ['a'], extra: true }, ['a']]) {
          await records.expect(400, 'POST', `/${id}/assign-receivers`, body);
        }
      });
    }

    if (features.archiveStatus) it('goes to the archive, where a filter finds it', async () => {
      const created = await records.create({ archived: undefined });
      assert.equal(created.archived, false);
      assert.equal((await records.edit(created, { archived: true })).archived, true);
      const found = await Promise.all([true, false].map(value => records.ids(`archived.equals=${value}&id.equals=${created.id}`)));
      assert.deepEqual(found, [[created.id], []]);
    });

    if (features.activeStatus) it('starts active, and can be switched off', async () => {
      const created = await records.create({ isActive: false });
      assert.equal(created.isActive, true);
      assert.equal((await records.edit(created, { isActive: false })).isActive, false);
      assert.deepEqual(await records.ids(`isActive.equals=false&id.equals=${created.id}`), [created.id]);
    });
  });
}
