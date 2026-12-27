import { GENERATED_JS } from '../../management/header.js';

/** clients.generated.mjs: Keycloak clients, their APIs, plan and secret. */
export const clientsView = (): string => GENERATED_JS + String.raw`import { del, get, post, put } from './api.generated.mjs';
import { reload } from './apis.generated.mjs';
import { act, field, h, notice, person, select, table, tick, when } from './dom.generated.mjs';

const assignable = apis => apis.filter(a => a.exposure !== 'open' && !['deprecated', 'retired'].includes(a.state));
const planOptions = plans => [['', 'No plan']].concat(plans.map(p => [p.name, p.name]));

/** The secret is on the page once: the gateway does not keep it. */
function secretBox(made) {
  const copy = text => act('Copy', async () => { await navigator.clipboard.writeText(text); notice('Copied'); }, { class: 'plain' });
  return h('div', { class: 'secret' }, h('strong', {}, 'Copy the secret now. It is not shown again.'),
    h('dl', {}, h('dt', {}, 'Client id'), h('dd', {}, h('code', {}, made.clientId), copy(made.clientId)), h('dt', {}, 'Client secret'), h('dd', {}, h('code', {}, made.clientSecret), copy(made.clientSecret)), h('dt', {}, 'Token address'), h('dd', {}, h('code', {}, made.tokenUrl), copy(made.tokenUrl))),
    h('p', {}, 'The client gets a token with these (grant type client_credentials) and sends it as a bearer token.'));
}

/** Checkboxes for the APIs; chosen is a Set that follows them. */
function apiChoices(apis, chosen) {
  if (!apis.length) return h('p', { class: 'quiet' }, 'There is no closed API to assign yet.');
  return h('div', { class: 'choices' }, apis.map(a => tick(a.name + (a.state === 'published' ? '' : ' (' + a.state + ')'), chosen.has(a.name), on => (on ? chosen.add(a.name) : chosen.delete(a.name)))));
}

export async function clientsPage() {
  const [{ items }, { items: apis }, { items: plans }] = await Promise.all([get('/clients'), get('/apis'), get('/plans')]);
  const chosen = new Set();
  const id = h('input', { placeholder: 'acme-shop' });
  const name = h('input', { placeholder: 'Acme web shop' });
  let plan = '';
  const form = h('div', { class: 'form', 'data-problems': true });
  form.append(
    field('Client id', id, 'Lower-case letters, digits and dashes. It cannot be changed later.'), field('Name', name),
    h('fieldset', {}, h('legend', {}, 'APIs it may call'), apiChoices(assignable(apis), chosen)),
    field('Plan', select(planOptions(plans), '', v => { plan = v; }), 'How much it may call in all. Without a plan, only the limits of each API hold.'),
    h('div', {}, act('Make client', async () => {
      const made = await post('/clients', { clientId: id.value.trim(), name: name.value.trim() || undefined, apis: [...chosen], plan: plan || null });
      form.replaceChildren(secretBox(made), h('p', {}, h('a', { href: '#/clients/' + made.clientId }, 'Go to ' + made.clientId)));
    }, { class: 'main' })));
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Clients')),
    h('p', {}, 'A client is a program of a partner or of your own: it signs in to Keycloak with an id and a secret, and calls the APIs you assign to it.'),
    items.length ? table(['Client', 'Name', 'APIs', 'Plan'], items.map(c => h('tr', {}, h('td', {}, h('a', { href: '#/clients/' + c.clientId }, c.clientId)), h('td', {}, c.name), h('td', {}, c.apis.join(', ') || 'None'), h('td', {}, c.plan ?? 'No plan')))) : undefined,
    h('h2', {}, 'New client'), form,
  ];
}

export async function clientPage(clientId) {
  const at = '/clients/' + clientId;
  const [client, { items: apis }, { items: plans }] = await Promise.all([get(at), get('/apis'), get('/plans')]);
  const chosen = new Set(client.apis);
  const offered = apis.filter(a => client.apis.includes(a.name) || assignable([a]).length);
  const secret = h('div', { 'data-problems': true });
  const limits = plans.find(p => p.name === client.plan);
  const ask = () => secret.replaceChildren(h('p', {}, 'A new secret ends the old one at once. Tokens it already has work for up to five minutes.'), act('Make a new secret', async () => { secret.replaceChildren(secretBox(await post(at + '/secret'))); }, { confirm: 'End the old secret?' }));
  ask();
  let plan = client.plan ?? '';
  return [
    h('div', { class: 'top' }, h('h1', {}, client.name), h('code', {}, clientId)),
    h('p', { class: 'quiet' }, 'Made by ', person(client.createdBy), ' on ', when(client.createdAt)),
    h('h2', {}, 'APIs it may call'),
    h('div', { class: 'form', 'data-problems': true }, apiChoices(offered, chosen), h('div', {}, act('Save APIs', async () => { await put(at + '/apis', { apis: [...chosen] }); notice('Saved: it holds at once'); reload(); }, { class: 'main' }))),
    h('h2', {}, 'Plan'),
    limits ? table(['', { num: 'Used' }, { num: 'Allowed' }], [['This minute', 'minute', 'perMinute'], ['Today (UTC)', 'day', 'perDay'], ['This month (UTC)', 'month', 'perMonth']].map(([text, used, allowed]) => h('tr', {}, h('td', {}, text), h('td', { class: 'num' }, client.used[used].toLocaleString()), h('td', { class: 'num' }, limits[allowed]?.toLocaleString() ?? 'No limit')))) : undefined,
    h('div', { class: 'row', 'data-problems': true }, field('Plan', select(planOptions(plans), plan, v => { plan = v; })), act('Save plan', async () => { await put(at + '/plan', { plan: plan || null }); notice('Plan saved'); reload(); })),
    h('h2', {}, 'Secret'), secret,
    h('h2', {}, 'Delete'), h('p', {}, 'Its calls stop at once, and Keycloak forgets the client.'),
    h('div', { 'data-problems': true }, act('Delete client', async () => { await del(at); notice(clientId + ' is deleted'); location.hash = '#/clients'; }, { class: 'danger', confirm: 'Delete ' + clientId + '?' })),
  ];
}
`;
