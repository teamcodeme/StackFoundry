/**
 * tests/generated/e2e/: Playwright end-to-end tests against a running stack (web + API + database [+ IdP]).
 * They sign in like a user, check the security headers and CSP of the served app, token storage, tenant selection
 * and one create/read/delete round trip through the generated screens.
 *
 * Environment: E2E_BASE_URL (default http://localhost:8080, the web container), E2E_USERNAME, E2E_PASSWORD,
 * E2E_EXPECT_HEADERS=false when testing a dev server (no nginx headers), E2E_BROWSER_CHANNEL (e.g. chrome).
 * The same tests run against every frontend (Angular, React): they only use roles, labels and test ids.
 */
import type { EntityModel, FieldModel, ProjectModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines, q } from '../../nest/shared/code.js';
import { controlOf, editable, exampleValue, humanize, references } from '../view.js';

export function playwrightConfig(): string {
  return file(lines(
    GENERATED_TS,
    "import { defineConfig, devices } from '@playwright/test';",
    '',
    "const channel = process.env['E2E_BROWSER_CHANNEL'];",
    '',
    'export default defineConfig({',
    "  testDir: '.',",
    "  testMatch: '**/*.e2e.spec.ts',",
    "  globalSetup: './global-setup.generated.ts',",
    "  outputDir: './results',",
    '  fullyParallel: false,',
    '  workers: 1,',
    "  forbidOnly: process.env['CI'] !== undefined,",
    "  retries: process.env['CI'] ? 1 : 0,",
    "  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never', outputFolder: './results/report' }]] : 'list',",
    '  timeout: 60_000,',
    '  use: {',
    "    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:8080',",
    "    trace: 'retain-on-failure',",
    "    screenshot: 'only-on-failure',",
    '  },',
    "  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) } }],",
    '});',
  ));
}

/**
 * tests/generated/e2e/global-setup.generated.ts — with built-in identity and shared tenancy, makes sure the E2E user
 * belongs to a tenant (E2E_TENANT_SLUG, default "e2e") with ROLE_ADMIN, using a platform admin account
 * (E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD) through the platform API. Otherwise it does nothing.
 */
export function e2eGlobalSetup(m: ProjectModel): string {
  if (!(m.identity && m.tenancy.mode === 'shared')) {
    return file(lines(GENERATED_TS, '// Nothing to prepare: users and tenants come from your identity provider.', 'export default async function globalSetup(): Promise<void> {}'));
  }
  return file(lines(
    GENERATED_TS,
    "import type { FullConfig } from '@playwright/test';",
    '',
    'async function login(base: string, username: string, password: string): Promise<string> {',
    "  const res = await fetch(new URL('/api/auth/login', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });",
    "  if (!res.ok) throw new Error(`E2E setup: sign-in failed for ${username} (${res.status})`);",
    '  return ((await res.json()) as { accessToken: string }).accessToken;',
    '}',
    '',
    'const subjectOf = (token: string): string => {',
    "  const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: string };",
    "  if (!payload.sub) throw new Error('E2E setup: token has no subject');",
    '  return payload.sub;',
    '};',
    '',
    'export default async function globalSetup(config: FullConfig): Promise<void> {',
    "  const adminUser = process.env['E2E_ADMIN_USERNAME'];",
    "  const adminPassword = process.env['E2E_ADMIN_PASSWORD'];",
    "  const username = process.env['E2E_USERNAME'];",
    "  const password = process.env['E2E_PASSWORD'];",
    '  if (!adminUser || !adminPassword || !username || !password) return; // tenant membership prepared elsewhere',
    "  const base = config.projects[0]?.use.baseURL ?? process.env['E2E_BASE_URL'] ?? 'http://localhost:8080';",
    "  const slug = process.env['E2E_TENANT_SLUG'] ?? 'e2e';",
    '  const admin = await login(base, adminUser, adminPassword);',
    '  const subject = subjectOf(await login(base, username, password));',
    "  const headers = { authorization: `Bearer ${admin}`, 'content-type': 'application/json' };",
    "  const tenants = new URL('/api/platform/tenants', base);",
    '  let created = await fetch(tenants, { method: \'POST\', headers, body: JSON.stringify({ slug, name: \'E2E tenant\' }) });',
    '  if (created.status === 409) created = await fetch(tenants, { headers });',
    "  if (!created.ok) throw new Error(`E2E setup: tenant request failed (${created.status})`);",
    '  const body = (await created.json()) as { id: string; slug: string } | { id: string; slug: string }[];',
    '  const tenant = Array.isArray(body) ? body.find(t => t.slug === slug) : body;',
    "  if (!tenant) throw new Error('E2E setup: tenant not found');",
    "  const member = await fetch(new URL(`/api/platform/tenants/${tenant.id}/members/${encodeURIComponent(subject)}`, base), { method: 'PUT', headers, body: JSON.stringify({ roles: ['ROLE_ADMIN'] }) });",
    "  if (!member.ok) throw new Error(`E2E setup: membership failed (${member.status})`);",
    '}',
  ));
}

/** tests/generated/e2e/support.generated.ts */
export function e2eSupport(m: ProjectModel): string {
  const jwt = m.auth.mode === 'jwt';
  return file(lines(
    GENERATED_TS,
    "import { expect, type Locator, type Page } from '@playwright/test';",
    '',
    'export function credentials(): { username: string; password: string } {',
    "  const username = process.env['E2E_USERNAME'];",
    "  const password = process.env['E2E_PASSWORD'];",
    "  if (!username || !password) throw new Error('Set E2E_USERNAME and E2E_PASSWORD for a user that can create and delete records');",
    '  return { username, password };',
    '}',
    '',
    "export const expectHeaders = process.env['E2E_EXPECT_HEADERS'] !== 'false';",
    '',
    "/** The app's alerts (Next.js adds its own empty route announcer with role=alert; it is not one of them). */",
    'export function alerts(page: Page): Locator {',
    "  return page.getByRole('alert').and(page.locator(':not(#__next-route-announcer__)'));",
    '}',
    '',
    '/** Collects Content-Security-Policy violations reported in the page. */',
    'export async function watchCsp(page: Page): Promise<string[]> {',
    '  const violations: string[] = [];',
    "  page.on('console', message => {",
    "    if (/Content.Security.Policy|Trusted Type/i.test(message.text())) violations.push(message.text());",
    '  });',
    "  await page.exposeFunction('__sfCspViolation', (text: string) => violations.push(text));",
    '  await page.addInitScript(() => {',
    "    document.addEventListener('securitypolicyviolation', e => {",
    "      (window as unknown as { __sfCspViolation(text: string): void }).__sfCspViolation(`${e.violatedDirective} ${e.blockedURI}`);",
    '    });',
    '  });',
    '  return violations;',
    '}',
    '',
    '/** Signs in through the app (' + (jwt ? 'built-in login form' : 'identity provider login page') + ') and waits for the shell. */',
    "export async function signIn(page: Page, returnUrl = '/'): Promise<void> {",
    '  const { username, password } = credentials();',
    '  await page.goto(returnUrl);',
    "  await expect(page).toHaveURL(/\\/login/);",
    jwt ? lines(
      "  await page.getByLabel('Username', { exact: true }).fill(username);",
      "  await page.getByLabel('Password', { exact: true }).fill(password);",
      "  await page.getByRole('button', { name: 'Sign in' }).click();",
    ) : lines(
      "  await page.getByRole('button', { name: 'Sign in' }).click();",
      '  // Keycloak (and most IdPs) use these field ids; adjust in a custom test for another login page.',
      "  await page.locator('#username').fill(username);",
      "  await page.locator('#password').fill(password);",
      "  await page.locator('#kc-login, [type=submit]').first().click();",
    ),
    "  await expect(page.getByTestId('current-user')).toBeVisible();",
    '}',
  ));
}

/** tests/generated/e2e/auth.e2e.spec.ts */
export function authE2e(m: ProjectModel): string {
  const jwt = m.auth.mode === 'jwt';
  const first = m.entities[0];
  return file(lines(
    GENERATED_TS,
    "import { expect, test } from '@playwright/test';",
    `import { ${jwt ? 'alerts, ' : ''}credentials, signIn, watchCsp } from './support.generated';`,
    '',
    "test.describe('authentication', () => {",
    "  test('protected pages send anonymous users to the login page', async ({ page }) => {",
    `    await page.goto(${q(first ? '/' + first.resource : '/')});`,
    "    await expect(page).toHaveURL(/\\/login\\?returnUrl=/);",
    '  });',
    '',
    "  test('signs in, shows the user and signs out', async ({ page }) => {",
    '    const violations = await watchCsp(page);',
    '    await signIn(page);',
    "    await expect(page.getByTestId('current-user')).toContainText(credentials().username);",
    "    await page.getByRole('button', { name: 'Sign out' }).click();",
    "    await expect(page).toHaveURL(/\\/login/);",
    '    expect(violations).toEqual([]);',
    '  });',
    '',
    "  test('tokens never reach web storage', async ({ page, context }) => {",
    '    await signIn(page);',
    '    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));',
    '    expect(stored).not.toMatch(/eyJ[A-Za-z0-9_-]+\\.eyJ/);',
    jwt ? lines(
      "    const refresh = (await context.cookies()).find(c => c.name === 'sf_refresh');",
      '    expect(refresh?.httpOnly).toBe(true);',
      "    expect(refresh?.sameSite).toBe('Strict');",
      "    expect(refresh?.path).toBe('/api/auth');",
      "    expect(await page.evaluate(() => document.cookie)).not.toContain('sf_refresh');",
    ) : '    void context;',
    '  });',
    '',
    "  test('a reload keeps the session without storing tokens', async ({ page }) => {",
    '    await signIn(page);',
    '    await page.reload();',
    "    await expect(page.getByTestId('current-user')).toBeVisible();",
    '  });',
    jwt ? lines(
      '',
      "  test('wrong passwords get one generic answer', async ({ page }) => {",
      "    await page.goto('/login');",
      "    await page.getByLabel('Username', { exact: true }).fill(credentials().username);",
      "    await page.getByLabel('Password', { exact: true }).fill('not-the-password-123');",
      "    await page.getByRole('button', { name: 'Sign in' }).click();",
      "    await expect(alerts(page)).toContainText(/invalid username or password/i);",
      '  });',
    ) : undefined,
    '',
    "  test('returnUrl cannot redirect to another origin', async ({ page }) => {",
    "    await signIn(page, '/login?returnUrl=%2F%2Fevil.example%2Fsteal');",
    '    expect(new URL(page.url()).host).toBe(new URL(test.info().project.use.baseURL ?? page.url()).host);',
    '  });',
    '});',
  ));
}

/** tests/generated/e2e/security.e2e.spec.ts — what nginx serves (skipped against a dev server). */
export function securityE2e(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    "import { expect, test } from '@playwright/test';",
    "import { expectHeaders } from './support.generated';",
    '',
    "test.describe('served app security', () => {",
    "  test.skip(!expectHeaders, 'E2E_EXPECT_HEADERS=false: no nginx in front');",
    '',
    "  test('index.html has a strict CSP with a fresh nonce per response', async ({ request }) => {",
    "    const a = await request.get('/');",
    "    const b = await request.get('/some/deep/link');",
    '    const csp = a.headers()[\'content-security-policy\'] ?? \'\';',
    "    expect(csp).toContain(\"default-src 'self'\");",
    "    expect(csp).toContain(\"object-src 'none'\");",
    "    expect(csp).toContain(\"frame-ancestors 'none'\");",
    "    expect(csp).toContain(\"require-trusted-types-for 'script'\");",
    "    expect(csp).not.toContain('unsafe-inline');",
    "    expect(csp).not.toContain('unsafe-eval');",
    "    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];",
    '    expect(nonce).toBeTruthy();',
    '    const html = await a.text();',
    m.frontend?.framework === 'angular' ? "    expect(html.toLowerCase()).toContain(`ngcspnonce=\"${nonce}\"`);" : undefined,
    "    expect(html).toMatch(new RegExp(`<script[^>]+nonce=\"${nonce}\"`));",
    "    expect(html).not.toContain('__CSP_NONCE__');",
    "    expect(/'nonce-([^']+)'/.exec(b.headers()['content-security-policy'] ?? '')?.[1]).not.toBe(nonce);",
    '  });',
    '',
    "  test('security headers on every response', async ({ request }) => {",
    "    for (const path of ['/', '/runtime-config.json', '/healthz']) {",
    '      const h = (await request.get(path)).headers();',
    "      expect(h['x-content-type-options'], path).toBe('nosniff');",
    "      expect(h['x-frame-options'], path).toBe('DENY');",
    "      expect(h['referrer-policy'], path).toBe('no-referrer');",
    "      expect(h['content-security-policy'], path).toBeTruthy();",
    "      expect(h['server'] ?? '', path).not.toMatch(/\\d/);",
    '    }',
    '  });',
    '',
    "  test('runtime config is public and not cached', async ({ request }) => {",
    "    const res = await request.get('/runtime-config.json');",
    '    expect(res.ok()).toBe(true);',
    "    expect(res.headers()['cache-control']).toContain('no-store');",
    '    const body = await res.json() as Record<string, unknown>;',
    `    expect(body['authMode']).toBe(${q(m.auth.mode)});`,
    "    expect(JSON.stringify(body)).not.toMatch(/secret|password/i);",
    '  });',
    '',
    "  test('the API is reached on the same origin', async ({ request }) => {",
    "    const res = await request.get('/api/health/live');",
    '    expect(res.ok()).toBe(true);',
    '  });',
    '});',
  ));
}

let NATIVE_SELECT = false;
/** Fills one field in the generated form with its example value, or returns false when it cannot. */
function fill(f: FieldModel): string | undefined {
  const value = exampleValue(f.example);
  if (value === undefined || value === null) return undefined;
  const label = q(humanize(f.name));
  switch (controlOf(f)) {
    case 'text': case 'textarea': case 'decimal': case 'integer': case 'number': case 'date':
      return `    await page.getByLabel(${label}, { exact: true }).fill(${q(String(value))});`;
    case 'time': return `    await page.getByLabel(${label}, { exact: true }).fill(${q(String(value).slice(0, 8))});`;
    case 'checkbox': return value === true ? `    await page.getByLabel(${label}, { exact: true }).check();` : '';
    case 'enum': return NATIVE_SELECT ? `    await page.getByLabel(${label}, { exact: true }).selectOption(${q(String(value))});` : lines(
      `    await page.getByLabel(${label}, { exact: true }).click();`,
      `    await page.getByRole('option', { name: ${q(String(value))}, exact: true }).click();`,
    );
    default: return undefined;
  }
}

/** The first entity the UI can create and delete with example values only (no required references or files). */
export function roundTripEntity(m: ProjectModel): EntityModel | undefined {
  NATIVE_SELECT = m.frontend?.framework !== 'angular';
  // Entities with field policies first, so the round trip also checks that the screens hide and lock fields.
  const ordered = [...m.entities].sort((a, b) => Number(!a.fields.some(f => f.access)) - Number(!b.fields.some(f => f.access)));
  return ordered.find(e => e.scope === 'tenant'
    && e.actions.includes('create') && e.actions.includes('delete')
    && !references(e).some(r => r.required)
    && editable(e).filter(f => f.required && !(controlOf(f) === 'checkbox')).every(f => fill(f)));
}

/** tests/generated/e2e/entities.e2e.spec.ts */
export function entitiesE2e(m: ProjectModel): string {
  const e = roundTripEntity(m);
  const shared = m.tenancy.mode === 'shared';
  // Field policies (ADR 0021): the E2E user is a tenant ROLE_ADMIN with built-in identity; with another identity
  // provider their roles are unknown, so fields under a policy are left alone.
  const known = m.identity && shared;
  const canRead = (f: FieldModel) => !f.access?.read || f.access.read.includes('ROLE_ADMIN');
  const canWrite = (f: FieldModel) => canRead(f) && (!f.access?.write || f.access.write.includes('ROLE_ADMIN'));
  const hiddenFields = e && known ? editable(e).filter(f => f.access && !canRead(f)) : [];
  const lockedFields = e && known ? editable(e).filter(f => f.access && canRead(f) && !canWrite(f)) : [];
  const fields = e ? editable(e).filter(f => (f.required || (f.kind === 'string' && fill(f))) && (f.access ? known && canWrite(f) : true)) : [];
  const marker = e ? fields.find(f => f.kind === 'string' && f.unique === false && fill(f)) : undefined;
  return file(lines(
    GENERATED_TS,
    "import { expect, test } from '@playwright/test';",
    "import { alerts, signIn, watchCsp } from './support.generated';",
    '',
    "test.describe('generated screens', () => {",
    "  test('every entity list renders for a signed-in user', async ({ page }) => {",
    '    const violations = await watchCsp(page);',
    '    await signIn(page);',
    shared ? "    // Shared tenancy: the user's tenant is selected automatically when they belong to exactly one." : undefined,
    ...m.entities.map(x => lines(
      `    await page.goto(${q('/' + x.resource)});`,
      `    await expect(page.getByRole('heading', { level: 1, name: ${q(humanize(x.resource))} })).toBeVisible();`,
      "    await expect(alerts(page)).toHaveCount(0);",
    )),
    '    expect(violations).toEqual([]);',
    '  });',
    e ? lines(
      '',
      `  test('creates, shows and deletes a ${humanize(e.name).toLowerCase()}', async ({ page }) => {`,
      '    const violations = await watchCsp(page);',
      `    await signIn(page, ${q('/' + e.resource)});`,
      `    await page.goto(${q('/' + e.resource + '/new')});`,
      ...hiddenFields.map(f => `    await expect(page.getByLabel(${q(humanize(f.name))}, { exact: true }), 'hidden by a field policy').toHaveCount(0);`),
      ...lockedFields.map(f => `    await expect(page.getByLabel(${q(humanize(f.name))}, { exact: true }), 'read-only by a field policy').toBeDisabled();`),
      ...fields.map(f => fill(f)).filter((x): x is string => x !== undefined && x !== ''),
      "    await page.getByRole('button', { name: 'Save' }).click();",
      `    await expect(page).toHaveURL(/\\/${e.resource}\\/[0-9a-f-]{36}$/);`,
      marker ? `    await expect(page.getByText(${q(String(exampleValue(marker.example)))}).first()).toBeVisible();` : undefined,
      "    await page.getByRole('button', { name: 'Delete' }).click();",
      "    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();",
      `    await expect(page).toHaveURL(/\\/${e.resource}$/);`,
      '    expect(violations).toEqual([]);',
      '  });',
    ) : `  // No entity can be created from example values alone (required references or files); add a custom test.`,
    '});',
  ));
}
