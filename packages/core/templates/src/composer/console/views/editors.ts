import { GENERATED_JS } from '../../management/header.js';

/** parts.generated.mjs: what both editors share. */
export const partsView = (): string => GENERATED_JS + String.raw`import { post } from './api.generated.mjs';
import { act, field, h, problem } from './dom.generated.mjs';
import { paramsOf } from './model.generated.mjs';

export const NAME_HINT = 'Lower-case letters, digits and dashes. It cannot be changed later.';

/** Open or closed. value: { exposure, perMinute }; change(part) updates it. */
export function whoMayCall(value, change) {
  const option = (exposure, title, hint) => h('label', {}, h('input', { type: 'radio', name: 'exposure', checked: value.exposure === exposure, onchange: () => change({ exposure }) }), title, h('span', { class: 'hint' }, hint));
  return [
    h('fieldset', {}, h('legend', {}, 'Who may call it'), h('div', { class: 'pick' },
      option('authenticated', 'Closed', 'Clients you assign it to, and people with its role.'), option('open', 'Open', 'Anyone, without signing in.'))),
    field('Calls per minute for each address', h('input', { type: 'number', min: 1, max: 100000, value: value.perMinute, oninput: e => { value.perMinute = e.target.value; } }),
      'An open API needs a limit. A closed one has 60 unless you set another; a limit you set also holds for clients on a plan.'),
  ];
}

/** Runs the definition once, without saving it. definition() gives the current one. */
export function tryOut(definition) {
  const inputs = new Map();
  const box = h('div', { class: 'form' });
  const answer = h('div', {});
  function ask() {
    const d = definition();
    const wanted = paramsOf(d.path || '').map(p => ['params', p, true]).concat(Object.entries(d.request?.query ?? {}).map(([n, i]) => ['query', n, i.required === true]));
    if (d.kind === 'copy') wanted.push(['params', 'id', false]);
    box.replaceChildren(...wanted.map(([where, n, needed]) => {
      const key = where + ' ' + n;
      if (!inputs.has(key)) inputs.set(key, h('input', {}));
      return field(needed ? n : n + ' (optional)', inputs.get(key), d.kind === 'copy' ? 'Leave it empty to see the list.' : undefined);
    }));
    return wanted;
  }
  ask();
  const run = act('Try it', async () => {
    const wanted = ask();
    const pick = where => Object.fromEntries(wanted.filter(([w, n]) => w === where && inputs.get(w + ' ' + n).value !== '').map(([w, n]) => [n, inputs.get(w + ' ' + n).value]));
    try {
      const r = await post('/preview', { definition: definition(), params: pick('params'), query: pick('query') });
      answer.replaceChildren(r.partial.length ? h('p', {}, 'No answer from: ' + r.partial.join(', ')) : '', h('pre', { tabindex: 0 }, JSON.stringify(r.data, null, 2)));
    } catch (err) { answer.replaceChildren(problem(err)); }
  });
  return { node: h('aside', { 'aria-label': 'Try it' }, h('h2', {}, 'Try it'), h('p', { class: 'quiet' }, 'Runs it on the real services. Nothing is saved.'), box, h('p', {}, run), answer), refresh: ask };
}
`;

/** copy.generated.mjs: an API that gives some fields of one resource. */
export const copyView = (): string => GENERATED_JS + String.raw`import { catalog, get } from './api.generated.mjs';
import { save } from './apis.generated.mjs';
import { act, field, h, select, tick } from './dom.generated.mjs';
import { NAME_HINT, tryOut, whoMayCall } from './parts.generated.mjs';

export async function copyPage(name) {
  const { services } = await catalog();
  const api = name ? await get('/apis/' + name) : undefined;
  const all = Object.entries(services).flatMap(([service, resources]) => Object.keys(resources).map(resource => ({ service, resource })));
  if (!all.length) return [h('h1', {}, 'Copy an API'), h('p', {}, 'No service has a resource the gateway may read. Check gateway.exclude in the project config.')];
  const from = api?.definition;
  const value = from ? { ...from.source, name: from.name, path: from.path, description: from.description ?? '', fields: [...from.fields], operations: from.operations ?? ['list', 'get'], exposure: from.exposure ?? 'authenticated', perMinute: from.rateLimit?.perMinute ?? '' }
    : { ...all[0], name: '', path: '', description: '', fields: ['id'], operations: ['list', 'get'], exposure: 'authenticated', perMinute: '' };
  const fieldsOf = () => Object.keys(services[value.service]?.[value.resource]?.fields ?? {});
  const definition = () => ({
    ...(from ?? {}), kind: 'copy', name: value.name, path: value.path || '/' + value.resource, description: value.description || undefined, source: { service: value.service, resource: value.resource }, fields: fieldsOf().filter(f => value.fields.includes(f)),
    filters: from?.filters?.filter(f => value.fields.includes(f)), operations: value.operations, exposure: value.exposure, rateLimit: value.perMinute === '' ? undefined : { perMinute: Number(value.perMinute) },
  });
  const trial = tryOut(definition);
  const choices = h('div', {});
  const address = h('input', { value: value.path, placeholder: '/' + value.resource, oninput: e => { value.path = e.target.value.trim(); } });
  const access = h('div', { class: 'form' });

  function drawFields() {
    const names = fieldsOf();
    choices.replaceChildren(h('fieldset', {}, h('legend', {}, 'Fields callers see'), h('p', { class: 'quiet' }, 'Callers can also filter and sort by these. The others never leave the gateway.'),
      h('p', {}, h('button', { type: 'button', class: 'plain', onclick: () => { value.fields = names; drawFields(); } }, 'All'), h('button', { type: 'button', class: 'plain', onclick: () => { value.fields = []; drawFields(); } }, 'None')),
      h('div', { class: 'choices' }, names.map(f => tick(f, value.fields.includes(f), on => { value.fields = on ? value.fields.concat(f) : value.fields.filter(x => x !== f); })))));
    address.placeholder = '/' + value.resource;
  }
  const drawAccess = () => access.replaceChildren(...whoMayCall(value, part => { Object.assign(value, part); drawAccess(); }).flat());
  const operation = (o, text) => tick(text, value.operations.includes(o), on => { value.operations = ['list', 'get'].filter(x => (x === o ? on : value.operations.includes(x))); });
  drawFields();
  drawAccess();

  return [
    h('div', { class: 'top' }, h('h1', {}, api ? 'Edit ' + name : 'Copy an API')),
    h('div', { class: 'bench' }, h('div', { class: 'form', 'data-problems': true },
      field('Copy of', select(all.map(x => [x.service + '/' + x.resource, x.resource + ' (' + x.service + ')']), value.service + '/' + value.resource, v => { [value.service, value.resource] = v.split('/'); value.fields = ['id']; drawFields(); })),
      api ? undefined : field('Name', h('input', { value: value.name, placeholder: 'public-' + value.resource, oninput: e => { value.name = e.target.value.trim(); } }), NAME_HINT),
      field('Address', address, 'What comes after /api/compose, or after /open for an open API.'),
      field('Description', h('input', { value: value.description, maxlength: 500, oninput: e => { value.description = e.target.value; } })),
      choices,
      h('fieldset', {}, h('legend', {}, 'What callers can do'), h('div', { class: 'choices' }, operation('list', 'List the records'), operation('get', 'Read one record by id'))),
      access,
      h('div', { class: 'row' }, act(api ? 'Save changes' : 'Save as draft', () => save(definition(), api), { class: 'main' }), h('a', { href: api ? '#/apis/' + name : '#/apis' }, 'Cancel'))), trial.node),
  ];
}
`;

/** compose.generated.mjs: one API from several sources. */
export const composeView = (): string => GENERATED_JS + String.raw`import { catalog, get } from './api.generated.mjs';
import { formOf, save } from './apis.generated.mjs';
import { act, field, h, select, tick } from './dom.generated.mjs';
import { emptyForm, paramsOf, sourceName, toDefinition, toForm, valuesFor } from './model.generated.mjs';
import { NAME_HINT, tryOut, whoMayCall } from './parts.generated.mjs';

const OPERATORS = { equals: 'is', notEquals: 'is not', in: 'is one of', contains: 'contains', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', specified: 'is set (true or false)' };
const TYPES = [['text', 'Text'], ['uuid', 'Id (UUID)'], ['integer', 'Whole number'], ['boolean', 'True or false'], ['date', 'Date']];

export async function composePage(name) {
  const known = await catalog();
  const all = Object.entries(known.services).flatMap(([service, resources]) => Object.keys(resources).map(resource => [service + '/' + resource, resource + ' (' + service + ')']));
  const api = name ? await get('/apis/' + name) : undefined;
  let form = api ? formOf(api) : emptyForm();
  // The definition as text: chosen by the person, or because the form cannot show all of it.
  let text = form ? undefined : JSON.stringify(api.definition, null, 2);
  const definition = () => {
    if (text === undefined) return toDefinition(form, api?.definition);
    try { return JSON.parse(text); } catch (err) { throw new Error('The definition is not valid JSON: ' + err.message); }
  };
  const trial = tryOut(() => { try { return definition(); } catch { return { path: '' }; } });
  const editor = h('div', { class: 'form', 'data-problems': true });

  /** A value from the address, a caller, another source, or typed in. */
  function chooser(current, source, set, onlyExpression) {
    const values = valuesFor(form, source, known);
    const listed = values.some(([v]) => v === current);
    const box = h('div', { class: 'row' });
    const typed = h('input', { value: listed ? '' : current, 'aria-label': 'Value', oninput: e => set(e.target.value) });
    box.append(select([['', onlyExpression ? 'Choose where it comes from' : 'A value I type']].concat(values), listed ? current : '', v => { set(v); typed.value = ''; typed.hidden = onlyExpression || v !== ''; }, { 'aria-label': 'Where the value comes from' }), typed);
    typed.hidden = onlyExpression || listed;
    return box;
  }

  function sourceBox(src) {
    const fields = known.services[src.service]?.[src.resource]?.fields ?? {};
    const filterable = Object.entries(fields).filter(([, f]) => f.filters.length).map(([n, f]) => ({ parameter: f.parameter ?? n, name: n, ops: f.filters }));
    const change = part => { Object.assign(src, part); draw(); };
    const shown = f => src.fields.find(x => x.field === f);
    const filterRow = f => {
      const target = filterable.find(x => x.parameter === f.parameter) ?? filterable[0];
      return h('div', { class: 'row' }, select(filterable.map(x => [x.parameter, x.name]), f.parameter, parameter => { f.parameter = parameter; f.op = filterable.find(x => x.parameter === parameter).ops[0]; draw(); }, { 'aria-label': 'Field' }),
        select(target.ops.map(o => [o, OPERATORS[o] ?? o]), f.op, op => { f.op = op; }, { 'aria-label': 'Comparison' }), chooser(String(f.value), src, v => { f.value = v; }),
        h('button', { type: 'button', class: 'plain', onclick: () => change({ filters: src.filters.filter(x => x !== f) }) }, 'Remove'));
    };
    return h('section', { class: 'source', 'aria-label': src.name },
      h('div', { class: 'top', style: undefined }, h('h3', {}, src.name), h('button', { type: 'button', class: 'plain', onclick: () => { form.sources = form.sources.filter(x => x !== src); draw(); } }, 'Remove source')),
      h('p', { class: 'quiet' }, (src.kind === 'get' ? 'One record of ' : 'A list of ') + src.resource + ' from ' + src.service),
      src.kind === 'get' ? field('Its id', chooser(src.id, src, id => { src.id = id; }, true))
        : h('fieldset', {}, h('legend', {}, 'Only records where'), src.filters.map(filterRow), filterable.length ? h('button', { type: 'button', class: 'plain', onclick: () => change({ filters: src.filters.concat({ parameter: filterable[0].parameter, op: filterable[0].ops[0], value: '' }) }) }, 'Add a condition') : undefined),
      h('fieldset', {}, h('legend', {}, 'Fields in the answer'), h('div', { class: 'names' }, Object.keys(fields).map(f => h('div', {},
        tick(f, shown(f) !== undefined, on => change({ fields: on ? src.fields.concat({ field: f, as: f }) : src.fields.filter(x => x.field !== f) })),
        shown(f) ? h('input', { value: shown(f).as, 'aria-label': 'Name of ' + f + ' in the answer', oninput: e => { shown(f).as = e.target.value.trim(); } }) : undefined)))),
      src.kind === 'list' ? tick('Also give the number of records, as ' + src.name + 'Count', src.count, count => { src.count = count; }) : undefined,
      tick('Answer without it when its service is down', src.optional, optional => { src.optional = optional; }));
  }

  const inputRow = i => {
    const box = (label, key, props) => h('input', Object.assign({ value: i[key], placeholder: label, 'aria-label': label, size: 12, oninput: e => { i[key] = e.target.value.trim(); } }, props));
    return h('div', { class: 'row' }, box('Name', 'name', { onchange: draw }), select(TYPES, i.type, type => { i.type = type; draw(); }, { 'aria-label': 'Type' }),
      i.type === 'text' ? box('Allowed values: NEW, PAID', 'values', { size: 24 }) : undefined, i.type === 'integer' ? [box('From', 'min', { type: 'number' }), box('To', 'max', { type: 'number' })] : undefined,
      i.required ? undefined : box('When it is left out', 'default', { size: 16 }), tick('Required', i.required, required => { i.required = required; draw(); }),
      h('button', { type: 'button', class: 'plain', onclick: () => { form.inputs = form.inputs.filter(x => x !== i); draw(); } }, 'Remove'));
  };

  function visual() {
    let kind = 'get';
    let resource = all[0]?.[0];
    const add = () => {
      const [service, r] = resource.split('/');
      const first = paramsOf(form.path)[0];
      form.sources.push({ name: sourceName(r, kind, form.sources.map(x => x.name)), service, resource: r, kind, id: kind === 'get' && first ? '{path.' + first + '}' : '', optional: false, size: '100', sort: '', filters: [], fields: [{ field: 'id', as: 'id' }], count: false });
      draw();
    };
    return [
      api ? undefined : field('Name', h('input', { value: form.name, placeholder: 'product-overview', oninput: e => { form.name = e.target.value.trim(); } }), NAME_HINT),
      field('Address', h('input', { value: form.path, placeholder: '/products/{productId}/overview', onchange: e => { form.path = e.target.value.trim(); draw(); } }), 'Put a part that changes in braces, such as {productId}.'),
      paramsOf(form.path).map(p => field(p + ' must be', select(TYPES.concat([['', 'Anything']]), form.pathTypes[p] ?? '', v => { form.pathTypes[p] = v; }))),
      field('Description', h('input', { value: form.description, maxlength: 500, oninput: e => { form.description = e.target.value; } })),
      h('fieldset', {}, h('legend', {}, 'What callers can send'), h('p', { class: 'quiet' }, 'Values after the ? in the address. Anything you do not name here is refused.'), form.inputs.map(inputRow),
        h('button', { type: 'button', class: 'plain', onclick: () => { form.inputs.push({ name: '', type: 'text', values: '', min: '', max: '', required: false, default: '' }); draw(); } }, 'Add a value')),
      h('h2', {}, 'Sources'),
      form.sources.map(sourceBox),
      h('div', { class: 'row' }, field('Take', select([['get', 'one record of'], ['list', 'a list of']], kind, v => { kind = v; })), field('Resource', select(all, resource, v => { resource = v; })), h('button', { type: 'button', onclick: add }, 'Add source')),
      whoMayCall(form, part => { Object.assign(form, part); draw(); }),
    ];
  }

  function asText() {
    return [h('p', {}, api && !toForm(api.definition) ? 'This definition does more than the form can show, so it is edited as text.' : 'The same definition as text. README.generated.md of the composer explains its parts.'),
      field('Definition', h('textarea', { spellcheck: 'false', value: text, oninput: e => { text = e.target.value; } }))];
  }

  function toggle() {
    if (text === undefined) { text = JSON.stringify(definition(), null, 2); draw(); return; }
    const next = toForm(definition());
    if (!next) throw new Error('This definition does more than the form can show. Go on editing it as text.');
    form = next;
    text = undefined;
    draw();
  }

  function draw() {
    editor.replaceChildren(...[text === undefined ? visual() : asText(),
      h('div', { class: 'row' }, act(api ? 'Save changes' : 'Save as draft', () => save(definition(), api), { class: 'main' }), act(text === undefined ? 'Edit as text' : 'Edit as form', toggle), h('a', { href: api ? '#/apis/' + name : '#/apis' }, 'Cancel'))].flat(Infinity).filter(Boolean));
    trial.refresh();
  }
  draw();
  return [h('div', { class: 'top' }, h('h1', {}, api ? 'Edit ' + name : 'Combine sources')), h('div', { class: 'bench' }, editor, trial.node)];
}
`;
