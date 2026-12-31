// Records found by their text (ADR 0034): soon after a change, never those that a list would hide, and again after the
// search engine lost everything.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, multiTenant, until, usable } from '../lib/api.mjs';
import { dropIndex } from '../lib/search.mjs';
import { run } from '../lib/service.mjs';

const { search } = JSON.parse(process.env.CONFORMANCE_SECRETS);
const missing = search || process.env.CI ? false : 'set TEST_SEARCH_URL to a disposable Elasticsearch server (http://user:password@host:port)';
const skip = model.features.search ? missing : 'the project has no search';

const textOf = entity => entity.fields.find(f => entity.search.includes(f.name) && f.free && !f.write && (f.maxLength ?? 255) >= 40);
const searchable = model.features.search ? usable(e => e.search.length > 0 && textOf(e)) : [];
const newWord = () => `zq${randomBytes(5).toString('hex')}`;

/** The records of one entity that have a word of this test in their text. */
class Shelf {
  word = newWord();

  constructor(records) {
    this.records = records;
    this.entity = records.entity;
    this.field = textOf(records.entity).name;
  }

  add(text = '') {
    return this.records.create({ [this.field]: `${this.word} ${text}`.trim() });
  }

  page(text = this.word, more = '', records = this.records) {
    return records.expect(200, 'GET', `/search?q=${encodeURIComponent(text)}${more}`);
  }

  async ids(...asked) {
    return (await this.page(...asked)).items.map(item => item.id).sort();
  }

  /**
   * Waits until a search finds exactly these records. The total comes from the engine, so it knows of no others either. For a
   * moment after the first change the engine is still making the index, and the service answers 503.
   */
  finds(records, text = this.word) {
    const wanted = records.map(r => r.id).sort().join();
    return until(`a search that finds ${records.length} of ${this.entity.name}`, async () => {
      const { status, body: page } = await this.records.call('GET', `/search?q=${encodeURIComponent(text)}`);
      if (status === 503) return false;
      assert.equal(status, 200, JSON.stringify(page));
      return page.total === records.length && page.items.map(item => item.id).sort().join() === wanted;
    });
  }
}

describe('search', { skip }, () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());
  const shelfOf = entity => new Shelf(api.records(entity.name));

  it('has something to look for', () => assert.ok(searchable.length > 0));

  for (const entity of searchable) {
    const { name, actions, features } = entity;

    it(`finds ${name} as it is now`, async () => {
      const shelf = shelfOf(entity);
      const [one, two] = [await shelf.add('red apple'), await shelf.add('green apple')];
      await shelf.finds([one, two]);
      const [shown] = (await shelf.page(`${shelf.word} red`)).items;
      assert.deepEqual(shown, (await shelf.records.expect(200, 'GET', `?id.equals=${one.id}`)).items[0], 'a search shows what a list shows');
      if (actions.includes('update')) {
        const other = newWord();
        await shelf.records.edit(one, { [shelf.field]: other });
        await shelf.finds([two]);
        await shelf.finds([one], other);
      }
      if (!actions.includes('delete')) return;
      await shelf.records.expect(204, 'DELETE', `/${two.id}`);
      await shelf.finds(actions.includes('update') ? [] : [one]);
      if (!features.softDelete) return;
      await shelf.records.expect(200, 'POST', `/${two.id}/restore`);
      await shelf.finds(actions.includes('update') ? [two] : [one, two]);
    });

    it(`understands phrases, words to leave out and beginnings of words of ${name}`, async () => {
      const shelf = shelfOf(entity);
      const [one, two] = [await shelf.add('red apple'), await shelf.add('apple')];
      await shelf.finds([one, two]);
      for (const [text, wanted] of [
        [`${shelf.word.toUpperCase()} Apple`, [one, two]], [`${shelf.word} red`, [one]], [`${shelf.word} blue`, []], [`"${shelf.word} apple"`, [two]],
        [`${shelf.word} -red`, [two]], [`${shelf.word.slice(0, 9)}*`, [one, two]], [shelf.word.slice(0, 9), []], [`"${shelf.word} (`, null], [`${shelf.field}:${shelf.word}`, null],
      ]) {
        const found = await shelf.ids(text);
        if (wanted) assert.deepEqual(found, wanted.map(r => r.id).sort(), text);
      }
    });

    it(`gives ${name} page by page, and refuses what is no search`, async () => {
      const shelf = shelfOf(entity);
      const made = [await shelf.add(), await shelf.add('two'), await shelf.add('three')];
      await shelf.finds(made);
      const pages = await Promise.all([0, 1, 2].map(page => shelf.page(shelf.word, `&size=2&page=${page}`)));
      assert.deepEqual(pages.map(p => [p.items.length, p.total, p.page, p.size]), [[2, 3, 0, 2], [1, 3, 1, 2], [0, 3, 2, 2]]);
      assert.deepEqual(pages.flatMap(p => p.items.map(item => item.id)).sort(), made.map(r => r.id).sort());
      const most = Math.min(50, model.maxPageSize);
      for (const query of ['', '?q=', '?q=%20', `?q=${'a'.repeat(201)}`, '?q=a&size=0', `?q=a&size=${most + 1}`, '?q=a&page=-1', '?q=a&page=1.5', '?q=a&size=20&page=50', '?q=a&q=b', '?q=a&sort=id']) {
        await shelf.records.expect(400, 'GET', `/search${query}`);
      }
      await shelf.page('a', '&size=20&page=49');
    });

    it(`shows ${name} only to those who may read it`, async () => {
      const shelf = shelfOf(entity);
      const made = await shelf.add();
      await shelf.finds([made]);
      for (const token of [undefined, api.badTokens().expired, await api.token([])]) {
        const [found, listed] = await Promise.all(['/search?q=a', ''].map(path => shelf.records.as(token).call('GET', path)));
        assert.equal(found.status, listed.status);
      }
      if (multiTenant && !entity.global) {
        const theirs = api.records(name, await api.createTenant());
        assert.deepEqual([(await shelf.page(shelf.word, '', theirs)).total, await shelf.ids(shelf.word, '', theirs)], [0, []]);
      }
      if (!entity.owner) return;
      const role = entity.roles.read.find(r => !entity.owner.bypass.includes(r) && ['create', 'delete'].every(a => !entity.roles[a] || entity.roles[a].includes(r)));
      if (!role) return;
      const mine = shelf.records.as(await api.token([role]));
      assert.equal((await shelf.page(shelf.word, '', mine)).total, 0);
      const own = await mine.create({ [shelf.field]: shelf.word });
      await shelf.finds([made, own]);
      assert.deepEqual([(await shelf.page(shelf.word, '', mine)).total, await shelf.ids(shelf.word, '', mine)], [1, [own.id]]);
    });

    if (features.draftable) it(`finds a ${name} only after it is published`, async () => {
      const shelf = shelfOf(entity);
      const made = await shelf.add();
      await shelf.finds([made]);
      const draft = await shelf.records.expect(201, 'POST', `/${made.id}/draft`);
      const other = newWord();
      await shelf.records.edit(draft, { [shelf.field]: other });
      // The queue is worked through in order: when a later change is found, the draft was looked at.
      const later = await shelf.add('later');
      await shelf.finds([later], `${shelf.word} later`);
      assert.equal((await shelf.page(other)).total, 0);
      await shelf.records.expect(200, 'POST', `/${draft.id}/publish`);
      await shelf.finds([made], other);
    });

    it(`forgets the ${name} of a person`, { skip: entity.tools?.personal.length ? false : 'it says nothing about a person' }, async () => {
      const shelf = shelfOf(entity);
      const made = await shelf.add();
      await shelf.finds([made]);
      await shelf.records.expect(200, 'POST', `/${made.id}/anonymize`);
      await shelf.finds([]);
    });

    it(`finds ${name} again after the engine lost its index`, async () => {
      const shelf = shelfOf(entity);
      const made = await shelf.add();
      await shelf.finds([made]);
      await dropIndex(search, entity);
      assert.equal((await shelf.page()).total, 0, 'an index that is not there holds nothing');
      const root = fileURLToPath(new URL('../../../', import.meta.url));
      await run(['bash', `${root}disaster-recovery/search/reindex.generated.sh`, name], {
        cwd: root, stdio: 'ignore',
        env: { ...process.env, CONFIRM_REINDEX: 'yes', DATABASE_URL: process.env.CONFORMANCE_OWNER_DATABASE_URL ?? process.env.DATABASE_URL },
      });
      await shelf.finds([made]);
      if (multiTenant && !entity.global) assert.equal((await shelf.page(shelf.word, '', api.records(name, await api.createTenant()))).total, 0, 'the new index keeps tenants apart');
      assert.equal((await shelf.page(randomUUID())).total, 0);
    });
  }
});
