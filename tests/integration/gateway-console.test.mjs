// The admin screen of the managed gateway (ADR 0062) in a real browser, signed in through a real Keycloak.
// GATEWAY_E2E_URL: the gateway as the browser sees it, the same as GATEWAY_PUBLIC_URL of the realm.
// The gateway has found the services of cluster-stand-in.mjs. GATEWAY_E2E_KEYCLOAK: the Keycloak base URL. GATEWAY_E2E_SCREENSHOTS: a folder for pictures of each page (optional).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

const GATEWAY = process.env.GATEWAY_E2E_URL;
const KEYCLOAK = process.env.GATEWAY_E2E_KEYCLOAK;
const SHOTS = process.env.GATEWAY_E2E_SCREENSHOTS;
const PROJECT = process.env.GATEWAY_E2E_PROJECT || 'micro-store';
const ADMIN = `${KEYCLOAK}/admin/realms/${PROJECT}`;
const suffix = randomBytes(4).toString('hex');
const password = `${randomBytes(12).toString('hex')}-Aa1`;

describe('the admin screen in a browser', { skip: GATEWAY && KEYCLOAK ? false : 'set GATEWAY_E2E_URL and GATEWAY_E2E_KEYCLOAK' }, () => {
  const copy = `screen-products-${suffix}`;
  const combined = `screen-overview-${suffix}`;
  const client = `screen-partner-${suffix}`;
  const plan = `screen-plan-${suffix}`;
  const problems = [];
  let browser, page, secret;

  async function user(username, roles) {
    const body = new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'admin' });
    const { access_token: token } = await (await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, { method: 'POST', body })).json();
    const call = async (path, method = 'GET', data = undefined) => {
      const res = await fetch(ADMIN + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: data && JSON.stringify(data) });
      assert.ok(res.ok, `${method} ${path}: ${res.status}`);
      const text = await res.text();
      return text ? JSON.parse(text) : undefined;
    };
    await call('/users', 'POST', { username, enabled: true, email: `${username}@example.com`, emailVerified: true, firstName: 'Kim', lastName: 'Admin', credentials: [{ type: 'password', value: password, temporary: false }] });
    const [{ id }] = await call(`/users?exact=true&username=${username}`);
    if (roles.length) await call(`/users/${id}/role-mappings/realm`, 'POST', await Promise.all(roles.map(r => call(`/roles/${encodeURIComponent(r)}`))));
  }

  async function signIn(target, username) {
    await target.goto(`${GATEWAY}/gateway/`);
    await target.fill('#username', username);
    await target.fill('#password', password);
    await target.click('#kc-login');
    await target.waitForURL(`${GATEWAY}/gateway/**`);
  }
  /** Each finished page: no value that was never turned into text, and a picture if asked for. */
  const shot = async name => {
    assert.doesNotMatch(await page.locator('body').innerText(), /undefined|\[object |NaN/, `${name} shows a raw value`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  };
  const open = async (link, heading) => { await page.getByRole('navigation').getByRole('link', { name: link, exact: true }).click(); await page.getByRole('heading', { level: 1, name: heading }).waitFor(); };
  const button = name => page.getByRole('button', { name, exact: true });

  before(async () => {
    const { chromium } = await import('playwright');
    await user(`screen-admin-${suffix}`, ['gateway:admin']);
    await user(`screen-guest-${suffix}`, []);
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10_000);
    page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('pageerror', e => problems.push(String(e)));
    await signIn(page, `screen-admin-${suffix}`);
  });
  after(async () => { await browser?.close(); });

  it('makes, tries and publishes a copy of an API', async () => {
    await page.getByRole('heading', { level: 1, name: 'APIs' }).waitFor();
    await page.getByRole('link', { name: 'Copy an API' }).first().click();
    await page.getByLabel('Copy of').selectOption('catalog/products');
    await page.getByLabel('Name', { exact: false }).first().fill(copy);
    await page.getByLabel('Address', { exact: false }).first().fill(`/screen/${suffix}/products`);
    await page.getByLabel('name', { exact: true }).check();
    await button('Try it').click();
    await page.getByRole('complementary').locator('pre').waitFor();
    await shot('copy');
    await button('Save as draft').click();
    await page.getByRole('heading', { level: 1, name: copy }).waitFor();
    await button('Publish').click();
    await button('Block').waitFor();
    await shot('api');
  });

  it('combines sources with the form, and shows the same definition as text', async () => {
    await open('APIs', 'APIs');
    await page.getByRole('link', { name: 'Combine sources' }).click();
    await page.getByLabel('Name', { exact: false }).first().fill(combined);
    await page.getByLabel('Address', { exact: false }).first().fill(`/screen/${suffix}/{productId}`);
    await page.getByLabel('Address', { exact: false }).first().press('Tab');
    await page.getByLabel('Resource').selectOption('catalog/products');
    await button('Add source').click();
    await page.getByRole('region').getByLabel('name', { exact: true }).check();
    await shot('combine');
    await button('Edit as text').click();
    const text = JSON.parse(await page.getByLabel('Definition').inputValue());
    assert.equal(text.name, combined);
    assert.equal(Object.values(text.steps).length, 1);
    await button('Edit as form').click();
    await button('Save as draft').click();
    await page.getByRole('heading', { level: 1, name: combined }).waitFor();
  });

  it('makes a plan and a client on it, and shows its secret once', async () => {
    await open('Plans', 'Plans');
    await page.getByLabel('Name', { exact: true }).fill(plan);
    await page.getByLabel('Calls per minute').fill('2');
    await button('Make plan').click();
    await page.getByRole('cell', { name: plan }).waitFor();
    await shot('plans');
    await open('Clients', 'Clients');
    await page.getByLabel('Client id', { exact: false }).fill(client);
    await page.getByLabel(copy).check();
    await page.getByLabel('Plan', { exact: false }).selectOption(plan);
    await button('Make client').click();
    secret = await page.locator('.secret code').nth(1).textContent();
    assert.ok(secret.length >= 20);
    await shot('secret');
    await page.getByRole('link', { name: `Go to ${client}` }).click();
    await page.getByRole('heading', { level: 2, name: 'Plan' }).waitFor();
    assert.equal(await page.getByText(secret).count(), 0);
    await shot('client');
  });

  it('gives that client a token that works until its plan is used up, and counts the calls', async () => {
    const res = await fetch(`${KEYCLOAK}/realms/${PROJECT}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client, client_secret: secret }) });
    const { access_token: token } = await res.json();
    // The browser and this client call from one address, and the edge limits an address before the plan is asked: let its burst (20 calls, 5 a second) pass.
    await new Promise(r => { setTimeout(r, 4500); });
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push(await fetch(`${GATEWAY}/api/compose/screen/${suffix}/products`, { headers: { authorization: `Bearer ${token}` } }));
    assert.deepEqual(answers.map(x => x.status), [200, 200, 429]);
    assert.match(answers[2].headers.get('content-type'), /application\/problem\+json/, 'the plan refused it, not the edge');
    await new Promise(r => { setTimeout(r, 2500); });
    await open('Usage', 'Usage');
    await page.getByRole('row', { name: new RegExp(client) }).waitFor();
    await shot('usage');
  });

  it('blocks a client, and keeps every change in the history', async () => {
    await open('Blocks', 'Blocks');
    await page.getByLabel('Client id').fill(client);
    await page.getByLabel('Reason').fill('Test');
    await button('Block').click();
    await button('Unblock').first().waitFor();
    await shot('blocks');
    await open('History', 'History');
    await page.getByRole('cell', { name: client }).first().waitFor();
    await shot('history');
  });

  it('connects a service of another project, and offers its data for new APIs', async () => {
    await open('Services', 'Services');
    const row = page.getByRole('row', { name: /catalog-api/ });
    await row.getByRole('button', { name: 'Connect', exact: true }).click();
    // The composer called the real service, with a token Keycloak made for this service only.
    await page.getByRole('status').getByText('Its data can be read').waitFor();
    await row.getByText('Connected', { exact: true }).waitFor();
    await shot('services');
    await open('APIs', 'APIs');
    await page.getByRole('link', { name: 'Copy an API' }).first().click();
    await page.getByLabel('Copy of').selectOption(`catalog-api.${PROJECT}/products`);
    await page.getByLabel('Name', { exact: false }).first().fill(`other-${suffix}`);
    await page.getByLabel('Address', { exact: false }).first().fill(`/other/${suffix}/products`);
    await page.getByLabel('name', { exact: true }).check();
    await button('Try it').click();
    await page.getByRole('complementary').locator('pre').waitFor();
    await shot('service-copy');
    await open('Services', 'Services');
    await row.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await row.getByRole('button', { name: 'Disconnect catalog-api?', exact: true }).click();
    await row.getByRole('button', { name: 'Connect', exact: true }).waitFor();
  });

  it('signs in again without a form after a reload, on the same page', async () => {
    await page.goto(`${GATEWAY}/gateway/#/plans`);
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Plans' }).waitFor();
    await open('APIs', 'APIs');
    await shot('apis');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page fits a phone');
    await shot('phone');
  });

  it('works without a script error or a blocked request', () => assert.deepEqual(problems, []));

  it('tells a person without the role that they may not manage the gateway', async () => {
    const guest = await (await browser.newContext()).newPage();
    await signIn(guest, `screen-guest-${suffix}`);
    await guest.getByText('gateway:admin').first().waitFor();
    assert.equal(await guest.getByRole('link', { name: 'Copy an API' }).count(), 0);
  });
});
