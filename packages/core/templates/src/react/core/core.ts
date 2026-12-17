/**
 * apps/web/src/core/: runtime config, the SDK instance, authentication (built-in identity or OIDC with PKCE), the
 * route loader that keeps signed-out users out, the account (permissions) and tenant selection.
 *
 * Token handling (ADR 0018, same rules as Angular): access tokens live in memory only, never in localStorage,
 * sessionStorage or readable cookies, and the SDK only sends them to this origin's /api. Built-in identity keeps its
 * refresh token in an HttpOnly cookie the app cannot read; OIDC uses the authorization code flow with PKCE.
 *
 * State lives in small framework-free stores (core/state) so route loaders and the API client can use it outside
 * React; components read it with useStore.
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines } from '../../nest/shared/code.js';
import { contractsModule } from '../view.js';

/** core/state/store.generated.ts */
export function storeFile(): string {
  return file(`${GENERATED_TS}
import { useSyncExternalStore } from 'react';

/** A value that components and plain code can read and subscribe to. */
export class Store<T> {
  private readonly listeners = new Set<() => void>();

  constructor(private value: T) {}

  readonly get = (): T => this.value;

  set(value: T): void {
    if (Object.is(value, this.value)) return;
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
`);
}

/** core/navigation/navigator.generated.ts */
export function navigatorFile(): string {
  return file(`${GENERATED_TS}
// Lets code outside React (the API client) navigate. The router registers itself at start-up.
let navigator: (to: string) => void = to => window.location.assign(to);

export function setNavigator(next: (to: string) => void): void {
  navigator = next;
}

export function navigate(to: string): void {
  navigator(to);
}

/** Only same-app paths: never an absolute URL or a protocol-relative one (open redirect). */
export function safeReturnUrl(url: string | null | undefined): string {
  return typeof url === 'string' && /^\\/(?![\\/\\\\])[^\\s]*$/.test(url) && !url.startsWith('/login') && !url.startsWith('/auth/') ? url : '/';
}

/** /login?returnUrl=<where the user is now> */
export function loginUrl(returnTo: string = window.location.pathname + window.location.search): string {
  return '/login?returnUrl=' + encodeURIComponent(safeReturnUrl(returnTo));
}
`);
}

/**
 * core/navigation/router.generated.tsx — the few router APIs the screens use (Link, NavLink, useNavigate, useParams,
 * useSearchParams), so the same components run on React Router (Vite) and on the Next.js App Router.
 */
export function routerAdapterFile(framework: 'react' | 'nextjs'): string {
  if (framework === 'react') {
    return file(`${GENERATED_TS}
// The router the screens use: React Router. The Next.js target generates the same API on next/navigation.
export { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
`);
  }
  return file(`${GENERATED_TS}
// The router API the screens use (the React Router subset), implemented on the Next.js App Router.
'use client';
import NextLink from 'next/link';
import { useParams as useRouteParams, usePathname, useRouter, useSearchParams as useQuery } from 'next/navigation';
import { type AnchorHTMLAttributes, type ReactNode, useCallback, useMemo } from 'react';

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  readonly to: string;
  readonly replace?: boolean;
  /** Full page load instead of client-side navigation. */
  readonly reloadDocument?: boolean;
  readonly children?: ReactNode;
};

export function Link({ to, replace, reloadDocument, ...rest }: LinkProps) {
  if (reloadDocument) return <a href={to} {...rest} />;
  return <NextLink href={to} replace={replace ?? false} {...rest} />;
}

/** A link that is marked (class "active", aria-current) while its page or a page below it is shown. */
export function NavLink({ to, end, className, ...rest }: LinkProps & { readonly end?: boolean }) {
  const here = usePathname() ?? '/';
  const active = here === to || (!end && to !== '/' && here.startsWith(to + '/'));
  const classes = [className, active ? 'active' : undefined].filter(Boolean).join(' ');
  return <Link to={to} aria-current={active ? 'page' : undefined} {...(classes ? { className: classes } : {})} {...rest} />;
}

export interface NavigateOptions {
  readonly replace?: boolean;
}

export function useNavigate(): (to: string, options?: NavigateOptions) => void {
  const router = useRouter();
  return useCallback((to: string, options?: NavigateOptions) => {
    if (options?.replace) router.replace(to); else router.push(to);
  }, [router]);
}

/** Route parameters as strings (catch-all segments are joined). */
export function useParams(): Readonly<Record<string, string | undefined>> {
  const params = useRouteParams();
  return useMemo(() => Object.fromEntries(Object.entries(params ?? {}).map(([key, value]) => [key, Array.isArray(value) ? value.join('/') : value])), [params]);
}

/** The query string and a setter that navigates to the same page with a new one. */
export function useSearchParams(): [URLSearchParams, (next: URLSearchParams, options?: NavigateOptions) => void] {
  const query = useQuery();
  const pathname = usePathname();
  const router = useRouter();
  const params = useMemo(() => new URLSearchParams(query?.toString() ?? ''), [query]);
  const set = useCallback((next: URLSearchParams, options?: NavigateOptions) => {
    const search = next.toString();
    const base = pathname ?? '/';
    const to = search ? base + '?' + search : base;
    if (options?.replace) router.replace(to); else router.push(to);
  }, [pathname, router]);
  return [params, set];
}
`);
}

/** core/api/api.generated.ts */
export function apiFile(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// The typed SDK (packages/contracts) bound to this app: same-origin /api, the in-memory access token,' + (shared ? ' the selected tenant,' : ''),
    '// one refresh-and-retry on 401, then back to the sign-in page.',
    `import { ApiClient, createSdk${shared ? ', TENANT_HEADER' : ''} } from '${contractsModule(m)}';`,
    "import { auth } from '../auth/auth-client.generated';",
    "import { loginUrl, navigate } from '../navigation/navigator.generated';",
    shared ? "import { tenants } from '../tenancy/tenant-store.generated';" : undefined,
    '',
    'export const api = new ApiClient({',
    '  accessToken: () => auth.accessToken(),',
    '  refresh: () => auth.refresh(),',
    '  onUnauthorized: () => {',
    '    auth.expire();',
    '    navigate(loginUrl());',
    '  },',
    shared ? lines(
      '  headers: (): Record<string, string> => {',
      '    const id = tenants.selected.get();',
      '    return id ? { [TENANT_HEADER]: id } : {};',
      '  },',
    ) : undefined,
    '});',
    '',
    'export const sdk = createSdk(api);',
  ));
}

/** core/auth/auth-client.generated.ts */
export function authClient(m: ProjectModel): string {
  return m.auth.mode === 'jwt' ? builtinAuth(m) : oidcAuth(m);
}

function builtinAuth(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Built-in identity. The access token is kept in memory and renewed a minute before it expires; the refresh token is
// an HttpOnly cookie (Path=/api/auth) that JavaScript cannot read. A page reload restores the session through it.
import { ApiClient, AuthClient, type TokenResponse } from '${contractsModule(m)}';
import { Store } from '../state/store.generated';

class BuiltinAuth {
  readonly kind = 'password' as const;
  /** Whether a user is signed in. */
  readonly signedIn = new Store(false);
  // A client without the token or refresh hooks: sign-in calls must not recurse into themselves.
  private readonly client = new AuthClient(new ApiClient());
  private token: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private restoring: Promise<boolean> | undefined;
  private refreshing: Promise<boolean> | undefined;

  accessToken(): string | null {
    return this.token;
  }

  /** Restore a session after a reload (once). Resolves to whether the user is signed in. */
  init(): Promise<boolean> {
    if (this.token) return Promise.resolve(true);
    this.restoring ??= this.refresh();
    return this.restoring;
  }

  async login(username: string, password: string): Promise<void> {
    this.accept(await this.client.login(username, password));
  }

  /** Get a new access token from the refresh cookie. Concurrent callers share one request. */
  refresh(): Promise<boolean> {
    this.refreshing ??= this.client.refresh()
      .then(res => { this.accept(res); return true; })
      .catch(() => { this.clear(); return false; })
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  async logout(): Promise<void> {
    try {
      await this.client.logout();
    } catch {
      // Signing out locally still matters when the server cannot be reached.
    }
    this.clear();
  }

  /** The API refused the token even after a refresh. */
  expire(): void {
    this.clear();
  }

  private accept(res: TokenResponse): void {
    if (typeof res.accessToken !== 'string' || !Number.isFinite(res.expiresIn)) throw new Error('Unexpected token response');
    this.token = res.accessToken;
    this.signedIn.set(true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), Math.max(10, res.expiresIn - 60) * 1000);
  }

  private clear(): void {
    clearTimeout(this.timer);
    this.token = null;
    this.restoring = undefined;
    this.signedIn.set(false);
  }
}

export const auth = new BuiltinAuth();
`);
}

function oidcAuth(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// OpenID Connect (${m.auth.mode}): authorization code flow with PKCE through oidc-client-ts. The user (tokens) is kept
// in memory only; the PKCE verifier and state live in sessionStorage for the redirect round trip and are removed
// after it. After a reload the user signs in again, which the identity provider's own session makes a single click.
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { runtimeConfig } from '../config/runtime-config.generated';
import { safeReturnUrl } from '../navigation/navigator.generated';
import { Store } from '../state/store.generated';

class OidcAuth {
  readonly kind = 'redirect' as const;
  readonly signedIn = new Store(false);
  private manager: UserManager | undefined;
  private user: User | null = null;

  private get userManager(): UserManager {
    if (!this.manager) {
      const config = runtimeConfig();
      const origin = window.location.origin;
      this.manager = new UserManager({
        authority: config.oidcIssuer,
        client_id: config.oidcClientId,
        redirect_uri: origin + '/auth/callback',
        post_logout_redirect_uri: origin + '/login',
        response_type: 'code',
        scope: config.oidcScope,
        userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
        stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
        automaticSilentRenew: true,
        monitorSession: false,
        loadUserInfo: false,
      });
      this.manager.events.addUserLoaded(user => this.setUser(user));
      this.manager.events.addUserUnloaded(() => this.setUser(null));
      this.manager.events.addAccessTokenExpired(() => this.setUser(null));
      this.manager.events.addSilentRenewError(() => this.setUser(null));
    }
    return this.manager;
  }

  accessToken(): string | null {
    return this.user && !this.user.expired ? this.user.access_token : null;
  }

  async init(): Promise<boolean> {
    this.setUser(await this.userManager.getUser());
    return this.signedIn.get();
  }

  /** Renew with the refresh token when the provider issued one; otherwise the user signs in again. */
  async refresh(): Promise<boolean> {
    try {
      this.setUser(await this.userManager.signinSilent());
    } catch {
      this.setUser(null);
    }
    return this.signedIn.get();
  }

  /** Leave for the identity provider's sign-in page. returnUrl must be an in-app path. */
  async startSignIn(returnUrl = '/'): Promise<void> {
    await this.userManager.signinRedirect({ state: safeReturnUrl(returnUrl) });
  }

  /** On /auth/callback: exchange the code (with the PKCE verifier) and return where the user wanted to go. */
  async completeSignIn(): Promise<string> {
    const user = await this.userManager.signinRedirectCallback();
    this.setUser(user);
    return safeReturnUrl(typeof user.state === 'string' ? user.state : '/');
  }

  async logout(): Promise<void> {
    const user = this.user;
    await this.userManager.removeUser();
    this.setUser(null);
    if (user?.id_token) await this.userManager.signoutRedirect({ id_token_hint: user.id_token });
  }

  expire(): void {
    this.setUser(null);
  }

  private setUser(user: User | null): void {
    this.user = user;
    this.signedIn.set(user !== null && !user.expired);
  }
}

export const auth = new OidcAuth();
`);
}

/** core/navigation/navigator.generated.spec.ts — where sign-in may send the user back to. */
export function navigatorSpec(): string {
  return file(`${GENERATED_TS}
import { describe, expect, it } from 'vitest';
import { loginUrl, safeReturnUrl } from './navigator.generated';

describe('safeReturnUrl (no open redirects)', () => {
  it('keeps in-app paths', () => {
    expect(safeReturnUrl('/products?page=2')).toBe('/products?page=2');
  });

  it('refuses other origins, protocol-relative and odd URLs', () => {
    for (const url of ['https://evil.example/', '//evil.example/steal', '/\\\\evil.example', 'javascript:alert(1)', '/login?returnUrl=/x', ' /x', null, undefined]) {
      expect(safeReturnUrl(url)).toBe('/');
    }
  });

  it('builds the sign-in URL with an encoded return path', () => {
    expect(loginUrl('/a?b=1')).toBe('/login?returnUrl=%2Fa%3Fb%3D1');
    expect(loginUrl('//evil.example')).toBe('/login?returnUrl=%2F');
  });
});
`);
}

/** core/auth/require-auth.generated.ts */
export function requireAuthFile(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Route loader that keeps signed-out users on the sign-in page. A convenience, not security: the API authorises',
    '// every request.',
    "import { redirect, type LoaderFunctionArgs } from 'react-router';",
    "import { account } from '../account/account-store.generated';",
    "import { loginUrl } from '../navigation/navigator.generated';",
    shared ? "import { tenants } from '../tenancy/tenant-store.generated';" : undefined,
    "import { auth } from './auth-client.generated';",
    '',
    'export async function requireAuth({ request }: LoaderFunctionArgs): Promise<null> {',
    '  if (!auth.signedIn.get() && !(await auth.init())) {',
    '    const url = new URL(request.url);',
    '    throw redirect(loginUrl(url.pathname + url.search));',
    '  }',
    shared ? '  await tenants.ensureLoaded();' : undefined,
    '  await account.ensureLoaded();',
    '  return null;',
    '}',
  ));
}

/** core/auth/can.generated.tsx */
export function canTsx(): string {
  return file(`${GENERATED_TS}
// <Can permission="product:create"> renders its children only when the policies grant that permission. Display only.
import type { ReactNode } from 'react';
import { account } from '../account/account-store.generated';
import { useStore } from '../state/store.generated';

export function useCan(permission: string): boolean {
  const current = useStore(account.current);
  return current?.permissions.includes(permission) ?? false;
}

export function Can({ permission, children }: { readonly permission: string; readonly children: ReactNode }) {
  return useCan(permission) ? <>{children}</> : null;
}

export interface FieldAccess {
  readonly hidden: readonly string[];
  readonly readOnly: readonly string[];
}
const NO_LIMITS: FieldAccess = { hidden: [], readOnly: [] };

/** Field policies for one entity (its kebab name): fields to hide and fields to show read-only. Display only. */
export function useFieldAccess(entity: string): FieldAccess {
  const current = useStore(account.current);
  return current?.fields[entity] ?? NO_LIMITS;
}
`);
}

/** core/auth/login-page.generated.tsx */
export function loginPage(m: ProjectModel): string {
  if (m.auth.mode !== 'jwt') {
    return file(`${GENERATED_TS}
// Sign-in page for ${m.auth.mode}: sends the user to the identity provider, and finishes the sign-in on /auth/callback.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from '../navigation/router.generated';
import { safeReturnUrl } from '../navigation/navigator.generated';
import { useTitle } from '../../shared/base/use-title.generated';
import { auth } from './auth-client.generated';

export function LoginPage({ callback = false }: { readonly callback?: boolean }) {
  useTitle('Sign in');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(callback);
  const finished = useRef(false);

  useEffect(() => {
    if (!callback || finished.current) return;
    finished.current = true;
    auth.completeSignIn()
      .then(to => navigate(to, { replace: true }))
      .catch(() => { setError('Sign-in did not complete. Try again.'); setBusy(false); });
  }, [callback, navigate]);

  const signIn = async () => {
    setBusy(true);
    try {
      await auth.startSignIn(safeReturnUrl(params.get('returnUrl')));
    } catch {
      setError('The sign-in page cannot be reached. Try again.');
      setBusy(false);
    }
  };

  return (
    <main className="sf-page login">
      <section className="sf-card">
        <h1>${m.title}</h1>
        {error && <p className="sf-error" role="alert">{error}</p>}
        {busy && <p role="status">Signing in…</p>}
        <div className="sf-actions">
          <button className="sf-button primary" type="button" onClick={() => void signIn()} disabled={busy}>Sign in</button>
        </div>
      </section>
    </main>
  );
}
`);
  }
  return file(`${GENERATED_TS}
// Sign-in page for the built-in identity. Errors are generic on purpose: they never say whether a user exists.
import { type FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from '../navigation/router.generated';
import { problemMessage } from '${contractsModule(m)}';
import { safeReturnUrl } from '../navigation/navigator.generated';
import { useTitle } from '../../shared/base/use-title.generated';
import { auth } from './auth-client.generated';

export function LoginPage() {
  useTitle('Sign in');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || username.trim() === '' || password === '') {
      setError('Enter your username and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await auth.login(username, password);
      setPassword('');
      navigate(safeReturnUrl(params.get('returnUrl')), { replace: true });
    } catch (err) {
      setPassword('');
      setError(problemMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="sf-page login">
      <section className="sf-card">
        <h1>${m.title}</h1>
        <form onSubmit={event => void submit(event)} noValidate>
          <div className="sf-field">
            <label htmlFor="login-username">Username</label>
            <input id="login-username" name="username" autoComplete="username" required maxLength={64} value={username} onChange={e => setUsername(e.target.value)} />
          </div>
          <div className="sf-field">
            <label htmlFor="login-password">Password</label>
            <input id="login-password" name="password" type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={e => setPassword(e.target.value)} />
          </div>
          {error && <p className="sf-error" role="alert">{error}</p>}
          <div className="sf-actions">
            <button className="sf-button primary" type="submit" disabled={busy}>Sign in</button>
          </div>
        </form>
      </section>
    </main>
  );
}
`);
}

/** core/account/account-store.generated.ts */
export function accountStore(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// The signed-in caller and the permissions the API grants them' + (shared ? ' in the selected tenant' : '') + '. Display hints only.',
    `import type { Account } from '${contractsModule(m)}';`,
    "import { sdk } from '../api/api.generated';",
    "import { Store } from '../state/store.generated';",
    '',
    'class AccountStore {',
    '  readonly current = new Store<Account | null>(null);',
    '  private loading: Promise<void> | undefined;',
    '',
    '  can(permission: string): boolean {',
    '    return this.current.get()?.permissions.includes(permission) ?? false;',
    '  }',
    '',
    '  ensureLoaded(): Promise<void> {',
    '    if (this.current.get()) return Promise.resolve();',
    '    this.loading ??= this.reload().finally(() => { this.loading = undefined; });',
    '    return this.loading;',
    '  }',
    '',
    '  async reload(): Promise<void> {',
    '    this.current.set(await sdk.account.me());',
    '  }',
    '',
    '  clear(): void {',
    '    this.current.set(null);',
    '  }',
    '}',
    '',
    'export const account = new AccountStore();',
  ));
}

/** core/tenancy/tenant-store.generated.ts (shared tenancy) */
export function tenantStore(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// The tenant the user works in. Chosen from the tenants the API says they belong to; the id is sent in ${m.tenancy.header}
// and checked by the API on every request (it is a selector, never proof of access).
import type { TenantMembership } from '${contractsModule(m)}';
import { sdk } from '../api/api.generated';
import { Store } from '../state/store.generated';

const STORAGE_KEY = 'stackfoundry.tenant';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class TenantStore {
  readonly memberships = new Store<readonly TenantMembership[]>([]);
  readonly selected = new Store<string | null>(null);
  private loaded: Promise<void> | undefined;

  ensureLoaded(): Promise<void> {
    this.loaded ??= this.reload().catch(error => { this.loaded = undefined; throw error; });
    return this.loaded;
  }

  async reload(): Promise<void> {
    const list = await sdk.account.tenants();
    this.memberships.set(list);
    const remembered = sessionStorage.getItem(STORAGE_KEY);
    const keep = [this.selected.get(), remembered].find(id => id !== null && UUID.test(id) && list.some(t => t.id === id));
    this.select(keep ?? list[0]?.id ?? null);
  }

  select(id: string | null): void {
    if (id !== null && !this.memberships.get().some(t => t.id === id)) return;
    this.selected.set(id);
    if (id) sessionStorage.setItem(STORAGE_KEY, id); else sessionStorage.removeItem(STORAGE_KEY);
  }

  clear(): void {
    this.loaded = undefined;
    this.memberships.set([]);
    this.selected.set(null);
    sessionStorage.removeItem(STORAGE_KEY);
  }
}

export const tenants = new TenantStore();
`);
}

/** core/tenancy/tenant-switcher.generated.tsx (shared tenancy) */
export function tenantSwitcher(): string {
  return file(`${GENERATED_TS}
import { useNavigate } from '../navigation/router.generated';
import { account } from '../account/account-store.generated';
import { useStore } from '../state/store.generated';
import { tenants } from './tenant-store.generated';

export function TenantSwitcher() {
  const memberships = useStore(tenants.memberships);
  const selected = useStore(tenants.selected);
  const navigate = useNavigate();

  const switchTo = async (id: string) => {
    tenants.select(id);
    await account.reload();
    // Leave pages that show the previous tenant's data.
    navigate('/');
  };

  if (memberships.length === 1) return <span className="sf-muted">{memberships[0]?.name}</span>;
  if (memberships.length === 0) return null;
  return (
    <label className="sf-filter">
      <span className="sf-muted">Tenant</span>
      <select aria-label="Tenant" value={selected ?? ''} onChange={e => void switchTo(e.target.value)}>
        {memberships.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
  );
}
`);
}

