import { GENERATED_JS } from '../../management/header.js';

/** services.generated.mjs: services of other projects in the cluster (ADR 0068). */
export const servicesView = (): string => GENERATED_JS + String.raw`import { del, get, post } from './api.generated.mjs';
import { reload } from './apis.generated.mjs';
import { act, h, notice, person, table, when } from './dom.generated.mjs';

const STATES = {
  found: ['draft', 'Not connected'], connected: ['published', 'Connected'], changed: ['deprecated', 'Changed'], missing: ['blocked', 'Not in the cluster'], unreadable: ['blocked', 'Cannot be read'],
};
const ACCESS = {
  ok: id => id + ' is connected. Its data can be read.',
  refused: id => id + ' is connected, but Keycloak does not let this gateway read it yet. In the other project, run infrastructure/keycloak/allow-gateway.generated.sh.',
  unreachable: id => id + ' is connected, but it does not answer. Check that it runs and that its chart allows this gateway.',
};
const WORDS = { added: 'New', removed: 'Gone', changed: 'Different' };

function detail(service) {
  if (service.problem) return h('p', { class: 'quiet' }, service.problem);
  if (service.changes) return h('dl', {}, Object.entries(service.changes).filter(([, names]) => names.length).map(([kind, names]) => [h('dt', {}, WORDS[kind]), h('dd', {}, names.join(', '))]));
  return service.resources.map(r => r.name).join(', ');
}

function actions(service, tell) {
  const connect = text => act(text, async () => { const { access } = await post('/services/' + service.id + '/connect', {}); tell(ACCESS[access](service.id)); reload(); }, { class: 'plain' });
  return [
    service.state === 'found' && connect('Connect'), service.state === 'changed' && connect('Take over changes'), service.state === 'connected' && connect('Check again'),
    service.connected && act('Disconnect', async () => { await del('/services/' + service.id); notice(service.id + ' is disconnected'); reload(); }, { class: 'plain', confirm: 'Disconnect ' + service.name + '?' }),
  ];
}

/** What the last connection found out stays on the page until the next one. */
let told = '';

export async function servicesPage() {
  const { items, namespaces, lookedAt } = await get('/services');
  const tell = text => { told = text; };
  const failed = namespaces.filter(n => n.problem);
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Services'), act('Look again', async () => { told = ''; await post('/services/look', {}); reload(); })),
    h('p', {}, 'Services of other projects in the cluster. Connect one to use its data in your APIs. Nothing is published by connecting.'),
    told && h('p', { role: 'status' }, told),
    failed.length ? h('div', { class: 'problem' }, h('strong', {}, 'Some namespaces could not be searched'), h('ul', {}, failed.map(n => h('li', {}, n.name + ': ' + n.problem)))) : undefined,
    items.length ? table(['Service', 'State', 'Data', 'Used by', ''], items.map(s => h('tr', {},
      h('td', {}, h('strong', {}, s.name), h('div', { class: 'quiet' }, [s.project, s.namespace].filter(Boolean).join(' in '))),
      h('td', {}, h('span', { class: 'lamp ' + STATES[s.state][0] }, STATES[s.state][1]), s.connectedAt && h('div', { class: 'quiet' }, when(s.connectedAt), ', ', person(s.connectedBy))),
      h('td', {}, detail(s)), h('td', {}, s.usedBy.length ? s.usedBy.map((name, i) => [i ? ', ' : '', h('a', { href: '#/apis/' + name }, name)]) : 'No API'), h('td', {}, actions(s, tell)))))
      : h('p', { class: 'empty' }, 'No service is offered to this gateway in ' + namespaces.map(n => n.name).join(', ') + '.'),
    lookedAt && h('p', { class: 'quiet' }, 'Last looked at ' + when(lookedAt) + '.'),
  ];
}
`;
