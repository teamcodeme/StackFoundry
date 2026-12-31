/** Modules of the admin screen that no view owns: elements, sign-in, calls and the start (ADR 0062). */
import { GENERATED_JS } from '../management/header.js';

/** dom.generated.mjs */
export const domModule = (): string => GENERATED_JS + String.raw`// Elements. Text always goes in as text nodes and nothing here parses HTML, so a name from the store is never markup.
const SVG = 'http://www.w3.org/2000/svg';

function fill(el, props, children) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat(Infinity).filter(c => c !== undefined && c !== null && c !== false).map(c => (c instanceof Node ? c : document.createTextNode(String(c)))));
  return el;
}
export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const s = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);

/** The level crossing: raised for an open API, lowered for one that needs a client. */
export function barrier(open) {
  return s('svg', { class: open ? 'barrier open' : 'barrier', viewBox: '0 -14 72 56', role: 'img', 'aria-label': open ? 'Open: anyone may call it' : 'Closed: needs a role or a client' },
    s('line', { class: 'rails', x1: 0, y1: 38, x2: 72, y2: 38 }),
    s('g', { class: 'arm' }, s('rect', { class: 'arm-body', x: 12, y: 22, width: 54, height: 6, rx: 2 }), [22, 36, 50].map(x => s('rect', { class: 'stripe', x, y: 22, width: 7, height: 6 }))),
    s('rect', { class: 'post', x: 10, y: 16, width: 8, height: 22, rx: 1 }));
}

export const STATES = { draft: 'Draft', published: 'Published', blocked: 'Blocked', deprecated: 'Deprecated', retired: 'Retired' };
export const lamp = state => h('span', { class: 'lamp ' + state }, STATES[state]);

/** A labelled input. hint: how to fill it in. */
export function field(label, input, hint) {
  return h('label', {}, label, input, hint && h('span', { class: 'hint' }, hint));
}
export const select = (options, value, onchange, props) => h('select', Object.assign({ onchange: e => onchange(e.target.value) }, props), options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
export const tick = (text, checked, onchange) => h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked, onchange: e => onchange(e.target.checked) }), h('span', {}, text));

export const when = t => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

/** Someone in the audit log: the gateway writes the id, then the name in brackets. The id stays in the tooltip. */
export function person(actor) {
  const name = /\((.+)\)$/.exec(actor);
  return name ? h('span', { title: actor }, name[1]) : actor;
}

export function table(head, rows) {
  return h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, head.map(c => h('th', typeof c === 'string' ? {} : { class: 'num' }, typeof c === 'string' ? c : c.num)))), h('tbody', {}, rows)));
}

let clearing;
export function notice(text) {
  const box = document.getElementById('notice');
  box.replaceChildren(h('p', {}, text));
  clearTimeout(clearing);
  clearing = setTimeout(() => box.replaceChildren(), 6000);
}

/** What went wrong, with every problem the gateway found. */
export const problem = err => h('div', { class: 'problem', role: 'alert' }, h('strong', {}, err.message), err.problems && h('ul', {}, err.problems.map(p => h('li', {}, p))));

/**
 * A button that does work: it cannot be pressed twice, and a failure appears below it. confirm: words to show first on a
 * second press, for what cannot be undone.
 */
export function act(text, work, { confirm, ...props } = {}) {
  let armed = false;
  const button = h('button', Object.assign({ type: 'button', onclick: run }, props), text);
  async function run() {
    if (confirm && !armed) { armed = true; button.textContent = confirm; setTimeout(() => { armed = false; button.textContent = text; }, 5000); return; }
    const at = button.closest('[data-problems]') || document.querySelector('main');
    at.querySelectorAll('.problem').forEach(p => p.remove());
    button.disabled = true;
    try { await work(); } catch (err) { at.append(problem(err)); at.lastElementChild.scrollIntoView({ block: 'nearest' }); } finally { button.disabled = false; }
  }
  return button;
}
`;

/** session.generated.mjs */
export const sessionModule = (): string => GENERATED_JS + String.raw`// Sign-in with Keycloak: the authorization code flow with PKCE. Tokens stay in this page's memory only: a reload asks
// Keycloak again, which answers without a form while its session lasts.
const PENDING = 'gateway-console-sign-in';
const home = () => location.origin + location.pathname;
const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

let config;
let tokens;
let refreshing;
const endpoint = name => config.issuer + '/protocol/openid-connect/' + name;

async function ask(form) {
  const res = await fetch(endpoint('token'), { method: 'POST', body: new URLSearchParams(Object.assign({ client_id: config.clientId }, form)) });
  if (!res.ok) throw new Error('Keycloak refused the sign-in.');
  const t = await res.json();
  tokens = { access: t.access_token, refresh: t.refresh_token, id: t.id_token, until: Date.now() + t.expires_in * 1000 };
}

export async function signIn() {
  const verifier = random();
  const state = random();
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, hash: location.hash }));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.assign(endpoint('auth') + '?' + new URLSearchParams({ response_type: 'code', client_id: config.clientId, redirect_uri: home(), scope: 'openid', state, code_challenge: challenge, code_challenge_method: 'S256' }));
  return new Promise(() => {});
}

/** Finishes a sign-in that Keycloak sent back, or starts one. */
export async function open() {
  const res = await fetch('config.json');
  if (!res.ok) throw new Error('The gateway is busy or down (' + res.status + '). Try again in a minute.');
  config = await res.json();
  const query = new URLSearchParams(location.search);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) || 'null');
  sessionStorage.removeItem(PENDING);
  if (query.has('error')) { history.replaceState(null, '', home()); throw new Error('Keycloak did not sign you in: ' + (query.get('error_description') || query.get('error')) + '.'); }
  if (!query.has('code')) return signIn();
  history.replaceState(null, '', home() + ((pending && pending.hash) || ''));
  // An answer to a sign-in this tab did not start.
  if (!pending || pending.state !== query.get('state')) return signIn();
  await ask({ grant_type: 'authorization_code', code: query.get('code'), redirect_uri: home(), code_verifier: pending.verifier });
  return undefined;
}

/** What this gateway has, from config.json. */
export const has = feature => config[feature] === true;

export async function accessToken() {
  if (Date.now() < tokens.until - 20000) return tokens.access;
  // One refresh at a time: Keycloak accepts each refresh token once.
  if (!refreshing) refreshing = ask({ grant_type: 'refresh_token', refresh_token: tokens.refresh }).finally(() => { refreshing = undefined; });
  try { await refreshing; } catch { return signIn(); }
  return tokens.access;
}

export function userName() {
  const text = new TextDecoder().decode(Uint8Array.from(atob(tokens.access.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
  const claims = JSON.parse(text);
  return claims.name || claims.preferred_username || claims.sub;
}

export function signOut() {
  location.assign(endpoint('logout') + '?' + new URLSearchParams({ client_id: config.clientId, id_token_hint: tokens.id, post_logout_redirect_uri: home() }));
}
`;

/** api.generated.mjs */
export const apiModule = (): string => GENERATED_JS + String.raw`// Calls to the management API (ADR 0059).
import { accessToken } from './session.generated.mjs';

let known;

async function send(method, path, body) {
  if (method !== 'GET') known = undefined;
  let res;
  try {
    const headers = { authorization: 'Bearer ' + await accessToken() };
    if (body !== undefined) headers['content-type'] = 'application/json';
    res = await fetch('../api/gateway' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error('The gateway cannot be reached. Check your connection and try again.');
  }
  const text = await res.text();
  let answer;
  try { answer = text ? JSON.parse(text) : undefined; } catch { answer = undefined; }
  if (res.ok) return answer;
  throw Object.assign(new Error((answer && answer.detail) || 'The gateway answered ' + res.status + '.'), { status: res.status, problems: answer && answer.errors });
}

export const get = path => send('GET', path);
export const post = (path, body) => send('POST', path, body);
export const put = (path, body) => send('PUT', path, body);
export const del = path => send('DELETE', path);

/** The services, resources and fields an API can use. A build changes them, and so does connecting a service. */
export const catalog = async () => (known ??= await get('/catalog'));
`;

/** main.generated.mjs */
export const mainModule = (): string => GENERATED_JS + String.raw`// Starts the admin screen: sign-in, the menu and the page named by the address (#/apis, #/clients/acme, ...).
import { h, problem } from './dom.generated.mjs';
import { has, open, signOut, userName } from './session.generated.mjs';
import { apiPage, apisPage } from './apis.generated.mjs';
import { blocksPage } from './blocks.generated.mjs';
import { clientPage, clientsPage } from './clients.generated.mjs';
import { composePage } from './compose.generated.mjs';
import { copyPage } from './copy.generated.mjs';
import { historyPage } from './history.generated.mjs';
import { plansPage } from './plans.generated.mjs';
import { servicesPage } from './services.generated.mjs';
import { usagePage } from './usage.generated.mjs';

const MENU = [['apis', 'APIs'], ['services', 'Services', 'discovery'], ['clients', 'Clients'], ['plans', 'Plans'], ['blocks', 'Blocks'], ['usage', 'Usage'], ['history', 'History']];
const PAGES = [
  [/^apis$/, apisPage], [/^apis\/new-copy$/, () => copyPage()], [/^apis\/new-combined$/, () => composePage()],
  [/^apis\/([a-z0-9-]+)$/, apiPage], [/^apis\/([a-z0-9-]+)\/edit-copy$/, copyPage], [/^apis\/([a-z0-9-]+)\/edit-combined$/, composePage],
  [/^clients$/, clientsPage], [/^clients\/([a-z0-9-]+)$/, clientPage],
  [/^services$/, servicesPage], [/^plans$/, plansPage], [/^blocks$/, blocksPage], [/^usage$/, usagePage], [/^history$/, historyPage],
];
const app = document.getElementById('app');
const door = (title, text, button) => app.replaceChildren(h('div', { class: 'door' }, h('h1', {}, title), h('p', {}, text), button));

let turn = 0;
async function show() {
  const mine = ++turn;
  const at = location.hash.replace(/^#\//, '') || 'apis';
  const main = document.querySelector('main');
  document.querySelectorAll('.rail a').forEach(a => (a.dataset.page === at.split('/')[0] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const hit = PAGES.map(([pattern, page]) => [pattern.exec(at), page]).find(([m]) => m);
  let content;
  try {
    content = hit ? await hit[1](...hit[0].slice(1)) : [h('h1', {}, 'There is no such page'), h('p', {}, h('a', { href: '#/apis' }, 'Go to the APIs'))];
  } catch (err) {
    if (err.status === 403) return door('Your account cannot manage the gateway', 'It needs the role gateway:admin. Ask whoever manages your Keycloak realm, then sign in again.', h('button', { type: 'button', class: 'main', onclick: signOut }, 'Sign out'));
    content = [h('h1', {}, 'This page could not be loaded'), problem(err), h('button', { type: 'button', onclick: show }, 'Try again')];
  }
  if (mine !== turn) return undefined;
  main.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  return undefined;
}

/** For the views: shows the current page again with fresh data. */
document.addEventListener('gateway:reload', show);

try {
  await open();
  app.replaceChildren(
    h('nav', { class: 'rail', 'aria-label': 'Gateway' }, h('strong', {}, document.title), MENU.filter(([, , needs]) => !needs || has(needs)).map(([page, text]) => h('a', { href: '#/' + page, 'data-page': page }, text)),
      h('div', { class: 'who' }, h('div', {}, userName()), h('button', { type: 'button', class: 'plain', onclick: signOut }, 'Sign out'))),
    h('main', { tabindex: '-1' }));
  window.addEventListener('hashchange', show);
  await show();
} catch (err) {
  door('You are not signed in', err.message, h('button', { type: 'button', class: 'main', onclick: () => location.reload() }, 'Sign in'));
}
`;
