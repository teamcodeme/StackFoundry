/**
 * apps/web/src/app/core/: runtime config, problem+json errors, authentication (built-in identity or OIDC with PKCE),
 * the HTTP interceptor, the route guard, the account (permissions) and tenant selection.
 *
 * Token handling (ADR 0018): access tokens live in memory only, never in localStorage, sessionStorage or readable
 * cookies, and are sent only to this origin's /api. Built-in identity keeps its refresh token in an HttpOnly cookie
 * the app cannot read; OIDC uses the authorization code flow with PKCE and an in-memory user store.
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines, q } from '../../nest/shared/code.js';
import { contractsModule } from '../view.js';

/** core/config/runtime-config.generated.ts */
export function runtimeConfig(m: ProjectModel): string {
  const oidc = m.auth.mode !== 'jwt';
  return file(lines(
    GENERATED_TS,
    '// Per-environment settings, fetched from /runtime-config.json before the app starts (written by the web',
    '// container from its environment, see nginx/runtime-config.generated.sh). Never put secrets here: it is public.',
    '',
    'export interface RuntimeConfig {',
    "  /** Auth profile the app was generated for. */\n  readonly authMode: " + q(m.auth.mode) + ';',
    oidc ? '  /** OIDC issuer URL (Keycloak: https://host/realms/<realm>). */\n  readonly oidcIssuer: string;\n  /** Public client id of this web app at the identity provider (PKCE, no secret). */\n  readonly oidcClientId: string;\n  readonly oidcScope: string;' : undefined,
    '}',
    '',
    'let current: RuntimeConfig | undefined;',
    '',
    'export function runtimeConfig(): RuntimeConfig {',
    "  if (!current) throw new Error('Runtime configuration not loaded');",
    '  return current;',
    '}',
    '',
    'export async function loadRuntimeConfig(fetcher: typeof fetch = fetch): Promise<RuntimeConfig> {',
    "  const response = await fetcher('/runtime-config.json', { cache: 'no-store', credentials: 'same-origin' });",
    "  if (!response.ok) throw new Error('Could not load /runtime-config.json');",
    '  const raw = (await response.json()) as Record<string, unknown>;',
    "  if (raw['authMode'] !== " + q(m.auth.mode) + ") throw new Error('runtime-config.json is for a different auth mode');",
    oidc ? lines(
      "  const issuer = typeof raw['oidcIssuer'] === 'string' ? raw['oidcIssuer'] : '';",
      "  const clientId = typeof raw['oidcClientId'] === 'string' ? raw['oidcClientId'] : '';",
      "  if (!/^https?:\\/\\/[^\\s]+$/.test(issuer) || !/^[A-Za-z0-9._:-]{1,128}$/.test(clientId)) throw new Error('runtime-config.json needs oidcIssuer and oidcClientId');",
      "  current = { authMode: " + q(m.auth.mode) + ", oidcIssuer: issuer.replace(/\\/$/, ''), oidcClientId: clientId, oidcScope: typeof raw['oidcScope'] === 'string' ? raw['oidcScope'] : 'openid profile email' };",
    ) : "  current = { authMode: " + q(m.auth.mode) + ' };',
    '  return current;',
    '}',
  ));
}

/** core/http/problem.generated.ts */
export function problemFile(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Turns API errors (RFC 9457 problem+json) into one readable message. Never shows stack traces or raw responses.
import { HttpErrorResponse } from '@angular/common/http';
import type { Problem } from '${contractsModule(m)}';

export function problemMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'The server cannot be reached. Check your connection and try again.';
    const body = error.error as Partial<Problem> | null;
    if (body && typeof body === 'object') {
      const details = Array.isArray(body.errors) ? body.errors.filter((e): e is string => typeof e === 'string').slice(0, 5) : [];
      const main = typeof body.detail === 'string' ? body.detail : typeof body.title === 'string' ? body.title : '';
      if (main || details.length) return [main, ...details].filter(Boolean).join(' ');
    }
    if (error.status === 401) return 'Please sign in again.';
    if (error.status === 403) return 'You are not allowed to do this.';
    if (error.status === 404) return 'Not found.';
    if (error.status === 409) return 'Someone else changed this in the meantime. Reload and try again.';
    if (error.status === 429) return 'Too many requests. Wait a moment and try again.';
  }
  return 'Something went wrong. Try again.';
}
`);
}

/** core/auth/auth.service.generated.ts */
export function authService(m: ProjectModel): string {
  return m.auth.mode === 'jwt' ? builtinAuthService(m) : oidcAuthService(m);
}

function builtinAuthService(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Built-in identity. The access token is kept in memory and renewed a minute before it expires; the refresh token is
// an HttpOnly cookie (Path=/api/auth) that JavaScript cannot read. A page reload restores the session through it.
import { HttpBackend, HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AUTH_PATH, CSRF_HEADER, type TokenResponse } from '${contractsModule(m)}';

@Injectable({ providedIn: 'root' })
export class AuthService {
  // A client without interceptors: auth calls must not recurse into the auth interceptor.
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly token = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private restoring: Promise<boolean> | undefined;
  private refreshing: Promise<boolean> | undefined;

  readonly signedIn = computed(() => this.token() !== null);
  readonly kind = 'password' as const;

  accessToken(): string | null {
    return this.token();
  }

  /** Restore a session after a reload (once). Resolves to whether the user is signed in. */
  init(): Promise<boolean> {
    this.restoring ??= this.refresh();
    return this.restoring;
  }

  async login(username: string, password: string): Promise<void> {
    const res = await firstValueFrom(this.http.post<TokenResponse>(\`\${AUTH_PATH}/login\`, { username, password }, { withCredentials: true }));
    this.accept(res);
  }

  /** Get a new access token from the refresh cookie. Concurrent callers share one request. */
  refresh(): Promise<boolean> {
    this.refreshing ??= firstValueFrom(this.http.post<TokenResponse>(\`\${AUTH_PATH}/refresh\`, null, { withCredentials: true, headers: new HttpHeaders({ [CSRF_HEADER]: '1' }) }))
      .then(res => { this.accept(res); return true; })
      .catch(() => { this.clear(); return false; })
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post(\`\${AUTH_PATH}/logout\`, null, { withCredentials: true, headers: new HttpHeaders({ [CSRF_HEADER]: '1' }) }));
    } catch {
      // Signing out locally still matters when the server cannot be reached.
    }
    this.clear();
  }

  private accept(res: TokenResponse): void {
    if (typeof res.accessToken !== 'string' || !Number.isFinite(res.expiresIn)) throw new Error('Unexpected token response');
    this.token.set(res.accessToken);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), Math.max(10, res.expiresIn - 60) * 1000);
  }

  private clear(): void {
    clearTimeout(this.timer);
    this.token.set(null);
  }
}
`);
}

function oidcAuthService(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// OpenID Connect (${m.auth.mode}): authorization code flow with PKCE through oidc-client-ts. The user (tokens) is kept
// in memory only; the PKCE verifier and state live in sessionStorage for the redirect round trip and are removed
// after it. After a reload the user signs in again, which the identity provider's own session makes a single click.
import { Injectable, computed, signal } from '@angular/core';
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { runtimeConfig } from '../config/runtime-config.generated';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private manager: UserManager | undefined;
  private readonly user = signal<User | null>(null);

  readonly signedIn = computed(() => {
    const user = this.user();
    return user !== null && !user.expired;
  });
  readonly kind = 'redirect' as const;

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
      this.manager.events.addUserLoaded(user => this.user.set(user));
      this.manager.events.addUserUnloaded(() => this.user.set(null));
      this.manager.events.addAccessTokenExpired(() => this.user.set(null));
      this.manager.events.addSilentRenewError(() => this.user.set(null));
    }
    return this.manager;
  }

  accessToken(): string | null {
    const user = this.user();
    return user && !user.expired ? user.access_token : null;
  }

  async init(): Promise<boolean> {
    this.user.set(await this.userManager.getUser());
    return this.signedIn();
  }

  /** Leave for the identity provider's sign-in page. returnUrl must be an in-app path. */
  async startSignIn(returnUrl = '/'): Promise<void> {
    await this.userManager.signinRedirect({ state: safeReturnUrl(returnUrl) });
  }

  /** On /auth/callback: exchange the code (with the PKCE verifier) and return where the user wanted to go. */
  async completeSignIn(): Promise<string> {
    const user = await this.userManager.signinRedirectCallback();
    this.user.set(user);
    return safeReturnUrl(typeof user.state === 'string' ? user.state : '/');
  }

  async logout(): Promise<void> {
    const user = this.user();
    await this.userManager.removeUser();
    this.user.set(null);
    if (user?.id_token) await this.userManager.signoutRedirect({ id_token_hint: user.id_token });
  }
}

/** Only same-app paths: never an absolute URL or a protocol-relative one (open redirect). */
export function safeReturnUrl(url: string): string {
  return /^\\/(?![\\/\\\\])[^\\s]*$/.test(url) ? url : '/';
}
`);
}

/** core/auth/auth.interceptor.generated.ts */
export function authInterceptor(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const jwt = m.auth.mode === 'jwt';
  return file(lines(
    GENERATED_TS,
    '// Adds the bearer token (and the selected tenant) only to requests for this origin\'s /api. Requests anywhere else',
    '// never see the token.' + (jwt ? ' A 401 gets one transparent token refresh and retry, then the user signs in again.' : ' A 401 sends the user back to sign in.'),
    "import { type HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';",
    "import { inject } from '@angular/core';",
    "import { Router } from '@angular/router';",
    jwt ? "import { catchError, from, switchMap, throwError } from 'rxjs';" : "import { catchError, throwError } from 'rxjs';",
    "import { AuthService } from './auth.service.generated';",
    shared ? "import { TenantService } from '../tenancy/tenant.service.generated';" : undefined,
    shared ? `import { TENANT_HEADER } from '${contractsModule(m)}';` : undefined,
    '',
    '/** true for /api/... on this origin. Absolute URLs to other origins, and look-alikes, are never API calls. */',
    'export function isApiRequest(url: string, origin: string = globalThis.location?.origin ?? \'\'): boolean {',
    "  if (url.startsWith('/api/') || url === '/api') return true;",
    "  if (url.startsWith('//')) return false;",
    '  try {',
    '    const parsed = new URL(url);',
    "    return parsed.origin === origin && (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/'));",
    '  } catch {',
    '    return false;',
    '  }',
    '}',
    '',
    'export const authInterceptor: HttpInterceptorFn = (request, next) => {',
    '  if (!isApiRequest(request.url)) return next(request);',
    '  const auth = inject(AuthService);',
    '  const router = inject(Router);',
    shared ? '  const tenant = inject(TenantService);' : undefined,
    '  const withAuth = (token: string | null) => {',
    '    const headers: Record<string, string> = {};',
    "    if (token) headers['Authorization'] = 'Bearer ' + token;",
    shared ? "    const tenantId = tenant.selectedId();\n    if (tenantId && !request.headers.has(TENANT_HEADER)) headers[TENANT_HEADER] = tenantId;" : undefined,
    '    return request.clone({ setHeaders: headers });',
    '  };',
    '  const toLogin = () => void router.navigate([\'/login\'], { queryParams: { returnUrl: router.url } });',
    '  return next(withAuth(auth.accessToken())).pipe(',
    '    catchError((error: HttpErrorResponse) => {',
    '      if (error.status !== 401) return throwError(() => error);',
    jwt ? lines(
      '      return from(auth.refresh()).pipe(switchMap(ok => {',
      '        if (!ok) { toLogin(); return throwError(() => error); }',
      '        return next(withAuth(auth.accessToken()));',
      '      }));',
    ) : '      toLogin();\n      return throwError(() => error);',
    '    }),',
    '  );',
    '};',
  ));
}

/** core/auth/auth.interceptor.generated.spec.ts */
export function authInterceptorSpec(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { isApiRequest } from './auth.interceptor.generated';

describe('isApiRequest (where the bearer token may go)', () => {
  const origin = 'https://app.example.com';

  it('accepts this origin\\'s /api only', () => {
    expect(isApiRequest('/api/${m.entities[0]?.resource ?? 'account'}', origin)).toBe(true);
    expect(isApiRequest('https://app.example.com/api/account', origin)).toBe(true);
  });

  it('refuses other origins, protocol-relative URLs and look-alike paths', () => {
    for (const url of ['https://evil.example/api/account', '//evil.example/api/account', 'https://app.example.com.evil.example/api', '/apiary', '/runtime-config.json', 'https://app.example.com/other/api/x']) {
      expect(isApiRequest(url, origin)).toBe(false);
    }
  });
});
`);
}

/** core/auth/auth.guard.generated.ts */
export function authGuard(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Keeps signed-out users on the sign-in page. A convenience, not security: the API authorises every request.',
    "import { inject } from '@angular/core';",
    "import { type CanActivateFn, Router } from '@angular/router';",
    "import { AccountService } from '../account/account.service.generated';",
    "import { AuthService } from './auth.service.generated';",
    shared ? "import { TenantService } from '../tenancy/tenant.service.generated';" : undefined,
    '',
    '// inject() only works before the first await, so every service is taken up front.',
    'export const authGuard: CanActivateFn = async (_route, state) => {',
    '  const auth = inject(AuthService);',
    '  const router = inject(Router);',
    '  const account = inject(AccountService);',
    shared ? '  const tenants = inject(TenantService);' : undefined,
    "  if (!auth.signedIn() && !(await auth.init())) return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });",
    shared ? '  await tenants.ensureLoaded();' : undefined,
    '  await account.ensureLoaded();',
    '  return true;',
    '};',
  ));
}

/** core/auth/has-permission.directive.generated.ts */
export function hasPermissionDirective(): string {
  return file(`${GENERATED_TS}
// *sfCan="'product:create'" renders its content only when the policies grant that permission. Display only.
import { Directive, TemplateRef, ViewContainerRef, effect, inject, input } from '@angular/core';
import { AccountService } from '../account/account.service.generated';

@Directive({ selector: '[sfCan]' })
export class HasPermissionDirective {
  readonly sfCan = input.required<string>();
  private readonly account = inject(AccountService);
  private readonly template = inject(TemplateRef<unknown>);
  private readonly view = inject(ViewContainerRef);
  private shown = false;

  constructor() {
    effect(() => {
      const allowed = this.account.can(this.sfCan());
      if (allowed && !this.shown) this.view.createEmbeddedView(this.template);
      if (!allowed && this.shown) this.view.clear();
      this.shown = allowed;
    });
  }
}
`);
}

/** core/auth/login.component.generated.ts */
export function loginComponent(m: ProjectModel): string {
  if (m.auth.mode !== 'jwt') {
    return file(`${GENERATED_TS}
// Sign-in page for ${m.auth.mode}: sends the user to the identity provider, and finishes the sign-in on /auth/callback.
import { ChangeDetectionStrategy, Component, inject, input, signal, type OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { AuthService, safeReturnUrl } from './auth.service.generated';

@Component({
  selector: 'app-login',
  imports: [MatButtonModule, MatCardModule],
  templateUrl: './login.component.generated.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginComponent implements OnInit {
  readonly returnUrl = input<string>('/');
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  async ngOnInit(): Promise<void> {
    if (!this.router.url.startsWith('/auth/callback')) return;
    this.busy.set(true);
    try {
      await this.router.navigateByUrl(await this.auth.completeSignIn(), { replaceUrl: true });
    } catch {
      this.error.set('Sign-in did not complete. Try again.');
      this.busy.set(false);
    }
  }

  protected async signIn(): Promise<void> {
    this.busy.set(true);
    await this.auth.startSignIn(safeReturnUrl(this.returnUrl()));
  }
}
`);
  }
  return file(`${GENERATED_TS}
// Sign-in page for the built-in identity. Errors are generic on purpose: they never say whether a user exists.
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { problemMessage } from '../http/problem.generated';
import { AuthService } from './auth.service.generated';

/** Only same-app paths: never an absolute URL or a protocol-relative one (open redirect). */
export function safeReturnUrl(url: string): string {
  return /^\\/(?![\\/\\\\])[^\\s]*$/.test(url) && !url.startsWith('/login') ? url : '/';
}

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule, MatButtonModule, MatCardModule, MatFormFieldModule, MatInputModule],
  templateUrl: './login.component.generated.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginComponent {
  readonly returnUrl = input<string>('/');
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    username: ['', [Validators.required, Validators.maxLength(64)]],
    password: ['', [Validators.required, Validators.maxLength(256)]],
  });

  protected async submit(): Promise<void> {
    if (this.form.invalid || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const { username, password } = this.form.getRawValue();
      await this.auth.login(username, password);
      this.form.reset();
      await this.router.navigateByUrl(safeReturnUrl(this.returnUrl()), { replaceUrl: true });
    } catch (error) {
      this.form.controls.password.reset();
      this.error.set(problemMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
`);
}

/** core/auth/login.component.generated.html */
export function loginHtml(m: ProjectModel): string {
  if (m.auth.mode !== 'jwt') {
    return file(lines(
      '<!-- Generated by StackFoundry. Do not edit: this file is rewritten on every generation. -->',
      '<main class="sf-page login">',
      '  <mat-card appearance="outlined">',
      `    <mat-card-header><mat-card-title><h1>${m.title}</h1></mat-card-title></mat-card-header>`,
      '    <mat-card-content>',
      '      @if (error(); as message) { <p class="sf-error" role="alert">{{ message }}</p> }',
      '      @if (busy()) { <p role="status">Signing in…</p> }',
      '    </mat-card-content>',
      '    <mat-card-actions>',
      '      <button mat-flat-button type="button" (click)="signIn()" [disabled]="busy()">Sign in</button>',
      '    </mat-card-actions>',
      '  </mat-card>',
      '</main>',
    ));
  }
  return file(lines(
    '<!-- Generated by StackFoundry. Do not edit: this file is rewritten on every generation. -->',
    '<main class="sf-page login">',
    '  <mat-card appearance="outlined">',
    `    <mat-card-header><mat-card-title><h1>${m.title}</h1></mat-card-title></mat-card-header>`,
    '    <form [formGroup]="form" (ngSubmit)="submit()" novalidate>',
    '      <mat-card-content>',
    '        <mat-form-field appearance="outline">',
    '          <mat-label>Username</mat-label>',
    '          <input matInput formControlName="username" autocomplete="username" required maxlength="64">',
    '        </mat-form-field>',
    '        <mat-form-field appearance="outline">',
    '          <mat-label>Password</mat-label>',
    '          <input matInput type="password" formControlName="password" autocomplete="current-password" required maxlength="256">',
    '        </mat-form-field>',
    '        @if (error(); as message) { <p class="sf-error" role="alert">{{ message }}</p> }',
    '      </mat-card-content>',
    '      <mat-card-actions>',
    '        <button mat-flat-button type="submit" [disabled]="busy()">Sign in</button>',
    '      </mat-card-actions>',
    '    </form>',
    '  </mat-card>',
    '</main>',
  ));
}

/** core/account/account.service.generated.ts */
export function accountService(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// The signed-in caller and the permissions the API grants them' + (shared ? ' in the selected tenant' : '') + '. Display hints only.',
    "import { HttpClient } from '@angular/common/http';",
    "import { Injectable, computed, inject, signal } from '@angular/core';",
    "import { firstValueFrom } from 'rxjs';",
    `import { ACCOUNT_PATH, type Account, type FieldAccess } from '${contractsModule(m)}';`,
    '',
    "@Injectable({ providedIn: 'root' })",
    'export class AccountService {',
    '  private readonly http = inject(HttpClient);',
    '  private readonly current = signal<Account | null>(null);',
    '  private loading: Promise<void> | undefined;',
    '  readonly account = this.current.asReadonly();',
    '  private readonly granted = computed(() => new Set(this.current()?.permissions ?? []));',
    '',
    '  can(permission: string): boolean {',
    '    return this.granted().has(permission);',
    '  }',
    '',
    '  /** Field policies for one entity: which fields to hide and which to show read-only. */',
    '  fieldAccess(entity: string): FieldAccess {',
    '    return this.current()?.fields[entity] ?? { hidden: [], readOnly: [] };',
    '  }',
    '',
    '  ensureLoaded(): Promise<void> {',
    '    if (this.current()) return Promise.resolve();',
    '    this.loading ??= this.reload().finally(() => { this.loading = undefined; });',
    '    return this.loading;',
    '  }',
    '',
    '  async reload(): Promise<void> {',
    '    this.current.set(await firstValueFrom(this.http.get<Account>(ACCOUNT_PATH)));',
    '  }',
    '',
    '  clear(): void {',
    '    this.current.set(null);',
    '  }',
    '}',
  ));
}

/** core/tenancy/tenant.service.generated.ts (shared tenancy) */
export function tenantService(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// The tenant the user works in. Chosen from the tenants the API says they belong to; the id is sent in ${m.tenancy.header}
// and checked by the API on every request (it is a selector, never proof of access).
import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ACCOUNT_TENANTS_PATH, type TenantMembership } from '${contractsModule(m)}';

const STORAGE_KEY = 'stackfoundry.tenant';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable({ providedIn: 'root' })
export class TenantService {
  private readonly http = inject(HttpClient);
  readonly memberships = signal<readonly TenantMembership[]>([]);
  readonly selectedId = signal<string | null>(null);
  private loaded: Promise<void> | undefined;

  ensureLoaded(): Promise<void> {
    this.loaded ??= this.reload().catch(error => { this.loaded = undefined; throw error; });
    return this.loaded;
  }

  async reload(): Promise<void> {
    const list = await firstValueFrom(this.http.get<TenantMembership[]>(ACCOUNT_TENANTS_PATH));
    this.memberships.set(list);
    const remembered = sessionStorage.getItem(STORAGE_KEY);
    const keep = [this.selectedId(), remembered].find(id => id !== null && UUID.test(id) && list.some(t => t.id === id));
    this.select(keep ?? list[0]?.id ?? null);
  }

  select(id: string | null): void {
    if (id !== null && !this.memberships().some(t => t.id === id)) return;
    this.selectedId.set(id);
    if (id) sessionStorage.setItem(STORAGE_KEY, id); else sessionStorage.removeItem(STORAGE_KEY);
  }

  clear(): void {
    this.loaded = undefined;
    this.memberships.set([]);
    this.selectedId.set(null);
    sessionStorage.removeItem(STORAGE_KEY);
  }
}
`);
}

/** core/tenancy/tenant-switcher.component.generated.ts (shared tenancy) */
export function tenantSwitcher(): string {
  return file(`${GENERATED_TS}
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { AccountService } from '../account/account.service.generated';
import { TenantService } from './tenant.service.generated';

@Component({
  selector: 'app-tenant-switcher',
  imports: [MatFormFieldModule, MatSelectModule],
  template: \`
    @if (tenants.memberships().length > 1) {
      <mat-form-field appearance="outline" subscriptSizing="dynamic" class="tenant-switcher">
        <mat-label>Tenant</mat-label>
        <mat-select [value]="tenants.selectedId()" (valueChange)="switchTo($event)">
          @for (tenant of tenants.memberships(); track tenant.id) {
            <mat-option [value]="tenant.id">{{ tenant.name }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
    } @else if (tenants.memberships().length === 1) {
      <span class="tenant-name">{{ tenants.memberships()[0]?.name }}</span>
    }
  \`,
  styles: ':host { display: inline-flex; align-items: center; } .tenant-switcher { width: 220px; } .tenant-name { padding: 0 12px; }',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TenantSwitcherComponent {
  protected readonly tenants = inject(TenantService);
  private readonly account = inject(AccountService);
  private readonly router = inject(Router);

  protected async switchTo(id: string): Promise<void> {
    this.tenants.select(id);
    await this.account.reload();
    // Leave pages that show the previous tenant's data.
    await this.router.navigateByUrl('/');
  }
}
`);
}
