/**
 * Next.js-only pieces of apps/web/src/core: the request proxy (per-request CSP nonce, same-origin /api forwarding),
 * the runtime-config endpoint, the start gate (runtime config before the app renders) and the auth gate (the React
 * target's route loader, as a layout component).
 *
 * The serving rules are the nginx target's (ADR 0018): the same CSP, the same security headers, /api on the same
 * origin, runtime config from the container's environment and never secrets in it.
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines } from '../../nest/shared/code.js';

/** core/security/proxy.generated.ts */
export function proxyGenerated(m: ProjectModel): string {
  const oidc = m.auth.mode !== 'jwt';
  return file(`${GENERATED_TS}
// Runs before every request (src/proxy.ts). Pages get a fresh CSP nonce, which Next.js puts on its own script tags;
// /api/* is forwarded to the API on the same origin, so the browser never talks to another origin for data and the
// refresh cookie stays SameSite=Strict.
import { NextResponse, type NextRequest } from 'next/server';

/** Where /api/* goes. Set API_UPSTREAM (http or https, origin only) in the container; the default is the local API. */
export function apiUpstream(value: string | undefined = process.env['API_UPSTREAM']): URL {
  const url = new URL(value || 'http://127.0.0.1:3000');
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('API_UPSTREAM must be an http(s) origin, for example http://api:3000');
  }
  return url;
}
${oidc ? `
/** The identity provider's origin, allowed for connect-src and form-action (token and sign-in endpoints). */
export function issuerOrigin(value: string | undefined = process.env['WEB_OIDC_ISSUER_URL']): string {
  if (!value) return '';
  const url = new URL(value);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', 'keycloak'].includes(url.hostname) ? url.origin : '';
}
` : ''}
/** A random nonce for one response: 128 bits, hex (no characters that need escaping anywhere). */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Strict CSP: scripts and styles only from this origin or with this response's nonce, Trusted Types enforced (Next.js
 * loads its chunks through its own nextjs#bundler policy), no plugins, no framing, no other origins${oidc ? ' except the identity provider' : ''}.
 */
export function contentSecurityPolicy(nonce: string${oidc ? ", issuer = ''" : ''}): string {
  const extra = ${oidc ? "issuer ? ' ' + issuer : ''" : "''"};
  return [
    "default-src 'self'",
    \`script-src 'self' 'nonce-\${nonce}'\`,
    \`style-src 'self' 'nonce-\${nonce}'\`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'" + extra,
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'" + extra,
    "manifest-src 'self'",
    "worker-src 'self'",
    "require-trusted-types-for 'script'",
    'trusted-types nextjs nextjs#bundler',
  ].join('; ');
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

export function handleRequest(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  if (isApiPath(pathname)) {
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', request.headers.get('host') ?? '');
    headers.set('x-forwarded-proto', request.nextUrl.protocol.replace(':', ''));
    headers.set('x-request-id', crypto.randomUUID());
    return NextResponse.rewrite(new URL(pathname + search, apiUpstream()), { request: { headers } });
  }
  const nonce = createNonce();
  const csp = contentSecurityPolicy(nonce${oidc ? ', issuerOrigin()' : ''});
  // Next.js reads the nonce from the request's CSP header and adds it to the scripts it renders.
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  return response;
}
`);
}

/** core/security/proxy.generated.spec.ts */
export function proxySpec(m: ProjectModel): string {
  const oidc = m.auth.mode !== 'jwt';
  return file(`${GENERATED_TS}
import { describe, expect, it } from 'vitest';
import { apiUpstream, contentSecurityPolicy, createNonce, isApiPath${oidc ? ', issuerOrigin' : ''} } from './proxy.generated';

describe('request proxy', () => {
  it('builds a strict CSP around the nonce', () => {
    const csp = contentSecurityPolicy('abc');
    expect(csp).toContain("script-src 'self' 'nonce-abc'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
  });

  it('makes a different nonce every time', () => {
    expect(createNonce()).not.toBe(createNonce());
    expect(createNonce()).toMatch(/^[0-9a-f]{32}$/);
  });

  it('forwards only /api paths', () => {
    expect(isApiPath('/api/products')).toBe(true);
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/apiary')).toBe(false);
    expect(isApiPath('/products')).toBe(false);
  });

  it('accepts only an http(s) origin as the API upstream', () => {
    expect(apiUpstream('http://api:3000').origin).toBe('http://api:3000');
    expect(apiUpstream(undefined).origin).toBe('http://127.0.0.1:3000');
    for (const bad of ['ftp://api', 'http://user:pw@api:3000', 'http://api:3000/other', 'javascript:alert(1)']) {
      expect(() => apiUpstream(bad), bad).toThrow();
    }
  });
${oidc ? `
  it('allows the identity provider only over https (or a local one)', () => {
    expect(issuerOrigin('https://sso.example.com/realms/x')).toBe('https://sso.example.com');
    expect(issuerOrigin('http://evil.example.com')).toBe('');
    expect(contentSecurityPolicy('n', 'https://sso.example.com')).toContain("connect-src 'self' https://sso.example.com");
  });
` : ''}});
`);
}

/** core/config/runtime-config-route.generated.ts — GET /runtime-config.json from the container's environment. */
export function runtimeConfigRoute(m: ProjectModel): string {
  if (m.auth.mode === 'jwt') {
    return file(`${GENERATED_TS}
// Public, per-environment settings for the browser (the same file nginx writes for the other targets). No secrets.
export function GET(): Response {
  return Response.json({ authMode: 'jwt' }, { headers: { 'cache-control': 'no-store' } });
}
`);
  }
  return file(`${GENERATED_TS}
// Public, per-environment settings for the browser (the same file nginx writes for the other targets). No secrets:
// the issuer, the public client id and the scopes, validated like the nginx target validates them at start.
const ISSUER = /^https?:\\/\\/[A-Za-z0-9._:/@%-]+$/;
const CLIENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SCOPE = /^[A-Za-z0-9_ :.-]{1,256}$/;

export function readOidcSettings(env: Readonly<Record<string, string | undefined>> = process.env) {
  const issuer = env['WEB_OIDC_ISSUER_URL'] ?? '';
  const clientId = env['WEB_OIDC_CLIENT_ID'] || ${JSON.stringify(`${m.name}-web`)};
  const scope = env['WEB_OIDC_SCOPE'] || 'openid profile email';
  if (!ISSUER.test(issuer)) throw new Error('WEB_OIDC_ISSUER_URL must be set (e.g. https://sso.example.com/realms/${m.name})');
  const url = new URL(issuer);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', 'keycloak'].includes(url.hostname)) throw new Error('WEB_OIDC_ISSUER_URL must use https');
  if (!CLIENT_ID.test(clientId)) throw new Error('WEB_OIDC_CLIENT_ID has unexpected characters');
  if (!SCOPE.test(scope)) throw new Error('WEB_OIDC_SCOPE has unexpected characters');
  return { authMode: ${JSON.stringify(m.auth.mode)}, oidcIssuer: issuer, oidcClientId: clientId, oidcScope: scope } as const;
}

export function GET(): Response {
  return Response.json(readOidcSettings(), { headers: { 'cache-control': 'no-store' } });
}
`);
}

/** core/config/start-gate.generated.tsx — loads /runtime-config.json once, then renders the app. */
export function startGate(): string {
  return file(`${GENERATED_TS}
'use client';
import { type ReactNode, useEffect, useState } from 'react';
import { loadRuntimeConfig } from './runtime-config.generated';

let loading: Promise<unknown> | undefined;

export function StartGate({ children }: { readonly children: ReactNode }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let live = true;
    loading ??= loadRuntimeConfig();
    loading.then(() => live && setState('ready'), () => { loading = undefined; if (live) setState('failed'); });
    return () => { live = false; };
  }, []);
  if (state === 'failed') return <p className="sf-error" role="alert">The app could not start. Reload the page, or contact your administrator.</p>;
  return state === 'ready' ? <>{children}</> : null;
}
`);
}

/** core/auth/auth-gate.generated.tsx — keeps signed-out users on the sign-in page (the React target's route loader). */
export function authGate(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Wraps the signed-in pages. A convenience, not security: the API authorises every request.',
    "'use client';",
    "import { usePathname, useRouter, useSearchParams } from 'next/navigation';",
    "import { type ReactNode, useEffect, useState } from 'react';",
    "import { RouteError } from '../../views/route-error.generated';",
    "import { account } from '../account/account-store.generated';",
    "import { loginUrl, setNavigator } from '../navigation/navigator.generated';",
    shared ? "import { tenants } from '../tenancy/tenant-store.generated';" : undefined,
    "import { auth } from './auth-client.generated';",
    '',
    'export function AuthGate({ children }: { readonly children: ReactNode }) {',
    '  const router = useRouter();',
    '  const pathname = usePathname();',
    '  const query = useSearchParams();',
    "  const [state, setState] = useState<{ readonly ready: boolean; readonly error?: unknown }>({ ready: false });",
    '',
    '  // Code outside React (the API client on a lost session) navigates through the App Router.',
    '  useEffect(() => setNavigator(to => router.push(to)), [router]);',
    '',
    '  useEffect(() => {',
    '    let live = true;',
    "    const search = query?.toString() ?? '';",
    "    const here = (pathname ?? '/') + (search ? '?' + search : '');",
    '    void (async () => {',
    '      if (!auth.signedIn.get() && !(await auth.init())) {',
    '        router.replace(loginUrl(here));',
    '        return;',
    '      }',
    shared ? '      await tenants.ensureLoaded();' : undefined,
    '      await account.ensureLoaded();',
    '      if (live) setState({ ready: true });',
    '    })().catch((error: unknown) => { if (live) setState({ ready: false, error }); });',
    '    return () => { live = false; };',
    '    // Checked once when the signed-in area mounts; the API still checks every request.',
    '    // eslint-disable-next-line react-hooks/exhaustive-deps',
    '  }, []);',
    '',
    "  if (state.error !== undefined) return <RouteError error={state.error} />;",
    '  return state.ready ? <>{children}</> : <p className="sf-page" role="status">Loading…</p>;',
    '}',
  ));
}

/** views/route-error.generated.tsx (Next.js) — shown by app/(app)/error.tsx and when the start-up checks fail. */
export function routeErrorNext(m: ProjectModel): string {
  return file(`${GENERATED_TS}
'use client';
import { problemMessage } from '@${m.name}/contracts';
import { Link } from '../core/navigation/router.generated';

export function RouteError({ error }: { readonly error: unknown }) {
  return (
    <main className="sf-page">
      <h1>Something went wrong</h1>
      <p className="sf-error" role="alert">{problemMessage(error)}</p>
      <p><Link to="/" reloadDocument>Reload</Link></p>
    </main>
  );
}
`);
}
