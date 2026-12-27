import { GENERATED_JS } from '../../management/header.js';

/** plans.generated.mjs */
export const plansView = (): string => GENERATED_JS + String.raw`import { del, get, post, put } from './api.generated.mjs';
import { reload } from './apis.generated.mjs';
import { act, field, h, notice, table } from './dom.generated.mjs';

const LIMITS = [['perMinute', 'Calls per minute'], ['perDay', 'Calls per day'], ['perMonth', 'Calls per month']];
const shown = n => n?.toLocaleString() ?? 'No limit';

export async function plansPage() {
  const { items } = await get('/plans');
  const form = h('div', { class: 'form', 'data-problems': true });
  function edit(plan) {
    const name = h('input', { placeholder: 'gold', value: '' });
    const description = h('input', { value: plan?.description ?? '', maxlength: 500 });
    const limits = LIMITS.map(([key, text]) => [key, text, h('input', { type: 'number', min: 1, value: plan?.[key] ?? '' })]);
    const values = () => Object.assign({ description: description.value }, Object.fromEntries(limits.map(([key, , input]) => [key, input.value === '' ? null : Number(input.value)])));
    form.replaceChildren(h('h2', {}, plan ? 'Change ' + plan.name : 'New plan'), ...(plan ? [] : [field('Name', name)]), field('Description', description),
      h('div', { class: 'row' }, limits.map(([, text, input]) => field(text, input))), h('p', { class: 'quiet' }, 'Leave a limit empty for none. Days and months are counted in UTC.'),
      h('div', { class: 'row' }, act(plan ? 'Save plan' : 'Make plan', async () => { await (plan ? put('/plans/' + plan.name, values()) : post('/plans', Object.assign({ name: name.value.trim() }, values()))); notice('Plan saved'); reload(); }, { class: 'main' }), plan ? h('button', { type: 'button', onclick: () => edit() }, 'Cancel') : undefined));
  }
  edit();
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Plans')),
    h('p', {}, 'A plan says how much a client may call, over all its APIs together.'),
    items.length ? table(['Plan', ...LIMITS.map(([, text]) => ({ num: text })), { num: 'Clients' }, ''], items.map(p => h('tr', {}, h('td', {}, h('strong', {}, p.name), h('div', { class: 'quiet' }, p.description)), LIMITS.map(([key]) => h('td', { class: 'num' }, shown(p[key]))), h('td', { class: 'num' }, p.clients),
      h('td', {}, h('button', { type: 'button', class: 'plain', onclick: () => { edit(p); form.querySelector('input').focus(); } }, 'Change'), act('Delete', async () => { await del('/plans/' + p.name); notice(p.name + ' is deleted'); reload(); }, { class: 'plain', confirm: 'Delete ' + p.name + '?' }))))) : undefined,
    form,
  ];
}
`;

/** blocks.generated.mjs */
export const blocksView = (): string => GENERATED_JS + String.raw`import { del, get, post } from './api.generated.mjs';
import { reload } from './apis.generated.mjs';
import { act, field, h, notice, person, select, table, when } from './dom.generated.mjs';

const KINDS = { client: ['Client', 'Client id', 'acme-shop'], user: ['User', 'User id in Keycloak', '3f0c…'], address: ['Address', 'Address or range', '203.0.113.0/24'] };

export async function blocksPage() {
  const { items } = await get('/blocks');
  let kind = 'client';
  const value = h('input', {});
  const reason = h('input', { maxlength: 500 });
  const until = h('input', { type: 'datetime-local' });
  const label = h('span', {});
  const draw = () => { label.textContent = KINDS[kind][1]; value.placeholder = KINDS[kind][2]; };
  draw();
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Blocks')),
    h('p', {}, 'Whoever is blocked gets 403 from every API of the gateway. This screen keeps working for administrators.'),
    items.length ? table(['Blocked', 'Reason', 'Since', 'Until', ''], items.map(b => h('tr', {}, h('td', {}, KINDS[b.kind][0] + ' ', h('code', {}, b.value)), h('td', {}, b.reason), h('td', {}, when(b.createdAt), h('div', { class: 'quiet' }, person(b.createdBy))),
      h('td', {}, b.expiresAt ? when(b.expiresAt) + (new Date(b.expiresAt) < new Date() ? ', over' : '') : 'You unblock it'), h('td', {}, act('Unblock', async () => { await del('/blocks/' + b.id); notice(b.value + ' may call again'); reload(); }, { class: 'plain' }))))) : h('p', { class: 'empty' }, 'Nobody is blocked.'),
    h('h2', {}, 'New block'),
    h('div', { class: 'form', 'data-problems': true }, field('Block a', select(Object.entries(KINDS).map(([k, [text]]) => [k, text.toLowerCase()]), kind, v => { kind = v; draw(); })), h('label', {}, label, value), field('Reason', reason), field('Until', until, 'Leave it empty to block until you unblock it.'),
      h('div', {}, act('Block', async () => { await post('/blocks', { kind, value: value.value.trim(), reason: reason.value, expiresAt: until.value ? new Date(until.value).toISOString() : undefined }); notice(value.value + ' is blocked'); reload(); }, { class: 'danger' }))),
  ];
}
`;

/** usage.generated.mjs */
export const usageView = (): string => GENERATED_JS + String.raw`import { get } from './api.generated.mjs';
import { h, s, select, table } from './dom.generated.mjs';

const OUTCOMES = [['served', 'Answered'], ['refused', 'Refused (4xx)'], ['limited', 'Over a limit (429)'], ['failed', 'Failed (5xx)']];
const HOUR = 3600000;
const RANGES = { day: ['Last 24 hours', 24, 'hour', HOUR], month: ['Last 30 days', 30, 'day', 24 * HOUR] };
let range = 'day';

function chart(items, [, count, by, step], now) {
  const last = Math.floor(now / step) * step;
  const slots = Array.from({ length: count }, (_, i) => last - (count - 1 - i) * step);
  const found = new Map(items.map(i => [new Date(i.key).getTime(), i]));
  const top = Math.max(1, ...items.map(i => i.calls));
  const [width, height, left, bottom] = [900, 240, 56, 24];
  const slot = (width - left) / count;
  const y = n => (height - bottom) * (1 - n / top) + 6 * (n / top);
  const label = t => new Date(t).toLocaleString(undefined, by === 'hour' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return s('svg', { class: 'chart', viewBox: '0 0 ' + width + ' ' + height, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Calls per ' + by + ', the same numbers as in the table below' },
    [0, top / 2, top].filter(Number.isInteger).map(n => [s('line', { class: 'grid', x1: left, x2: width, y1: y(n), y2: y(n) }), s('text', { x: left - 8, y: y(n) + 4, 'text-anchor': 'end' }, n.toLocaleString())]),
    slots.map((t, i) => {
      const item = found.get(t);
      let sum = 0;
      const x = left + i * slot + 2;
      return s('g', {}, item && s('title', {}, [label(t)].concat(OUTCOMES.map(([k, text]) => text + ': ' + item[k].toLocaleString())).join('\n')),
        item && OUTCOMES.filter(([k]) => item[k]).map(([k]) => { const from = y(sum); sum += item[k]; return s('rect', { class: k, x, width: Math.max(2, slot - 4), y: y(sum), height: Math.max(1, from - y(sum) - 1) }); }),
        i % Math.ceil(count / 8) === 0 && s('text', { x, y: height - 6 }, label(t)));
    }));
}

export async function usagePage() {
  const page = h('div', {});
  async function draw() {
    const now = Date.now();
    const chosen = RANGES[range];
    const span = 'from=' + encodeURIComponent(new Date(Math.floor(now / chosen[3]) * chosen[3] - (chosen[1] - 1) * chosen[3]).toISOString());
    const [time, apis, clients] = await Promise.all([chosen[2], 'api', 'client'].map(by => get('/usage?by=' + by + '&' + span)));
    const rows = (items, unnamed) => items.map(i => h('tr', {}, h('td', {}, i.key || unnamed), h('td', { class: 'num' }, i.calls.toLocaleString()), OUTCOMES.map(([k]) => h('td', { class: 'num' }, i[k].toLocaleString())), h('td', { class: 'num' }, i.averageMs + ' ms'), h('td', { class: 'num' }, i.maxMs + ' ms')));
    const numbers = [{ num: 'Calls' }, ...OUTCOMES.map(([, text]) => ({ num: text })), { num: 'Average time' }, { num: 'Longest' }];
    page.replaceChildren(...(time.items.length ? [chart(time.items, chosen, now), h('ul', { class: 'key' }, OUTCOMES.map(([k, text]) => h('li', { class: k }, text))),
      h('h2', {}, 'By API'), table(['API', ...numbers], rows(apis.items)), h('h2', {}, 'By client'), table(['Client', ...numbers], rows(clients.items, 'No client (open APIs, and calls without a valid token)'))]
      : [h('p', { class: 'empty' }, 'No calls in this time. Publish an API and call it, and its numbers appear here within a second or two.')]));
  }
  await draw();
  return [h('div', { class: 'top' }, h('h1', {}, 'Usage'), select(Object.entries(RANGES).map(([k, [text]]) => [k, text]), range, v => { range = v; draw(); }, { 'aria-label': 'Time' })), page];
}
`;

/** history.generated.mjs */
export const historyView = (): string => GENERATED_JS + String.raw`import { get } from './api.generated.mjs';
import { act, h, person, table, when } from './dom.generated.mjs';

export async function historyPage() {
  const list = h('div', {});
  const rows = [];
  let next;
  async function more() {
    const page = await get('/audit?limit=50' + (next ? '&before=' + next : ''));
    next = page.next;
    rows.push(...page.items.map(i => h('tr', {}, h('td', {}, when(i.at)), h('td', {}, person(i.actor)), h('td', {}, i.action), h('td', {}, i.target), h('td', {}, Object.keys(i.detail).length ? h('details', {}, h('summary', {}, 'Show'), h('pre', {}, JSON.stringify(i.detail, null, 2))) : undefined))));
    list.replaceChildren(rows.length ? table(['When', 'Who', 'What', 'Of', 'Details'], rows) : h('p', { class: 'empty' }, 'Nothing was changed yet.'), next ? h('p', {}, act('Show older changes', more)) : '');
  }
  await more();
  return [h('div', { class: 'top' }, h('h1', {}, 'History')), h('p', {}, 'Every change to the gateway. Entries cannot be edited or removed.'), list];
}
`;
