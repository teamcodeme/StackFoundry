import { GENERATED_JS } from '../../management/header.js';

/** apis.generated.mjs: the list of APIs and the page of one API. */
export const apisView = (): string => GENERATED_JS + String.raw`import { get, post, del, put } from './api.generated.mjs';
import { STATES, act, barrier, field, h, lamp, notice, person, problem, table, when } from './dom.generated.mjs';
import { toForm } from './model.generated.mjs';

export const reload = () => document.dispatchEvent(new Event('gateway:reload'));
const sources = api => {
  const d = api.definition;
  if (!d) return 'Made in the project, from compositions/' + api.name;
  if (d.kind === 'copy') return 'Copy of ' + d.source.resource + ' (' + d.source.service + ')';
  return Object.values(d.steps).map(s => s.call.split('/')[2]).filter((r, i, all) => all.indexOf(r) === i).join(' and ');
};
const rule = api => (api.exposure === 'open' ? 'Anyone may call it' : 'Needs a client or the role ' + api.role);
export const publicUrl = api => location.origin + api.url;

export async function apisPage() {
  const { items } = await get('/apis');
  const row = api => h('li', { class: 'track' },
    h('h3', {}, h('a', { href: '#/apis/' + api.name }, api.name)), h('div', { class: 'from' }, sources(api)),
    h('div', { class: 'barrier' }, barrier(api.exposure === 'open')),
    h('code', { class: 'to' }, api.url), h('div', { class: 'rule' }, rule(api)),
    h('div', { class: 'state' }, lamp(api.state), api.problems?.length ? h('div', { class: 'quiet' }, 'Needs a fix') : undefined));
  return [
    h('div', { class: 'top' }, h('h1', {}, 'APIs'), h('div', { class: 'row' }, h('a', { class: 'button', href: '#/apis/new-combined' }, 'Combine sources'), h('a', { class: 'button main', href: '#/apis/new-copy' }, 'Copy an API'))),
    items.length ? h('ul', { class: 'tracks' }, items.map(row))
      : h('div', { class: 'empty' }, h('h2', {}, 'No APIs yet'), h('p', {}, 'Copy an API of a service to publish only some of its fields, or combine several sources into one answer.')),
  ];
}

const ACTIONS = { published: 'Publish', draft: 'Take back to draft', blocked: 'Block', deprecated: 'Deprecate', retired: 'Retire' };
const MEANING = {
  draft: 'Not served yet. Publish it when it is ready.', published: 'Served at the address below.', blocked: 'Every call gets 503 until you publish it again.',
  deprecated: 'Still served, and answers tell callers to move on. No new clients can be added.', retired: 'No longer served. It can only be deleted.',
};

export async function apiPage(name) {
  const api = await get('/apis/' + name);
  const title = h('div', { class: 'top' }, h('h1', {}, api.name), lamp(api.state));
  const address = [h('h2', {}, 'Address'), h('div', { class: 'row' }, h('div', { class: 'barrier' }, barrier(api.exposure === 'open')), h('div', {}, h('code', {}, publicUrl(api)), h('p', { class: 'quiet' }, rule(api))))];
  if (api.source === 'file') return [title, h('p', {}, 'This API comes from compositions/' + name + '.composition.yaml in the project. Change it there and generate again.'), address];

  const at = '/apis/' + name;
  const { items: history } = await get(at + '/revisions');
  const setState = async (state, extra) => { await post(at + '/state', Object.assign({ state }, extra)); notice(name + ': ' + STATES[state].toLowerCase()); reload(); };
  const version = api.definition.version;
  const states = api.next.flatMap(state => [
    act(ACTIONS[state], () => setState(state), state === 'published' ? { class: 'main' } : state === 'retired' ? { class: 'danger', confirm: 'Retire for good?' } : state === 'blocked' ? { class: 'danger' } : {}),
    state === 'published' && version && api.state === 'draft' ? act('Publish and deprecate older versions', () => setState(state, { deprecateOlder: true })) : undefined,
  ]);
  const editor = api.definition.kind === 'copy' ? 'edit-copy' : 'edit-combined';
  const limit = h('input', { type: 'number', min: 1, max: 100000, value: api.definition.rateLimit?.perMinute ?? 60 });
  const isOpen = api.exposure === 'open';
  const next = h('input', { value: 'v' + (Number(api.version.slice(1)) + 1), size: 5, pattern: 'v[1-9][0-9]{0,2}' });

  return [
    title,
    h('p', {}, MEANING[api.state]), api.definition.description ? h('p', {}, api.definition.description) : undefined,
    api.problems.length ? problem({ message: 'This API is not served, because the services changed. Edit it to fix this.', problems: api.problems }) : undefined,
    h('div', { class: 'row', 'data-problems': true }, states,
      api.state !== 'retired' ? h('a', { class: 'button', href: '#/apis/' + name + '/' + editor }, 'Edit') : undefined,
      ['draft', 'retired'].includes(api.state) ? act('Delete', async () => { await del(at); notice(name + ' is deleted'); location.hash = '#/apis'; }, { class: 'danger', confirm: 'Delete for good?' }) : undefined),
    address,
    api.state === 'retired' ? undefined : [
      h('h2', {}, isOpen ? 'Close it' : 'Open it'),
      h('p', {}, isOpen ? 'Only clients and people with its role can call it then, at a new address below /api/compose.' : 'Anyone can call it then without signing in, at a new address below /open. Check that no field is private.'),
      h('div', { class: 'row', 'data-problems': true }, isOpen ? undefined : field('Calls per minute for each address', limit),
        isOpen ? act('Close this API', async () => { await post(at + '/exposure', { exposure: 'authenticated' }); notice(name + ' is closed'); reload(); })
          : act('Open this API', async () => { await post(at + '/exposure', { exposure: 'open', rateLimit: { perMinute: Number(limit.value) } }); notice(name + ' is open'); reload(); }, { confirm: 'Open it to everyone?' })),
      h('h2', {}, 'Next version'),
      h('p', {}, 'Makes a draft next to this one, with its own address, clients and state.'),
      h('div', { class: 'row', 'data-problems': true }, field('Version', next), act('Make this version', async () => { const made = await post(at + '/versions', { version: next.value.trim() }); location.hash = '#/apis/' + made.name; })),
    ],
    h('h2', {}, 'Changes'),
    table(['Revision', 'When', 'Who', ''], history.map(r => h('tr', {}, h('td', {}, r.revision === api.revision ? r.revision + ', current' : r.revision), h('td', {}, when(r.createdAt)), h('td', {}, person(r.createdBy)),
      h('td', {}, r.revision === api.revision || api.state === 'retired' ? undefined : act('Bring back', async () => { await post(at + '/revisions/' + r.revision + '/restore'); notice('Revision ' + r.revision + ' is back'); reload(); }, { class: 'plain' }))))),
    h('h2', {}, 'Definition'), h('pre', {}, JSON.stringify(api.definition, null, 2)),
  ];
}

/** Saves a definition: a new API, or the next revision of api. */
export async function save(definition, api) {
  const saved = api ? await put('/apis/' + api.name, { definition, revision: api.revision }) : await post('/apis', { definition });
  notice(api ? name(saved) + ' is saved' : name(saved) + ' is a draft: publish it when it is ready');
  location.hash = '#/apis/' + saved.name;
}
const name = api => api.name;
export const formOf = api => (api ? toForm(api.definition) : undefined);
`;
