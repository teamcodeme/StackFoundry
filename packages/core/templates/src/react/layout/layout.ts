/**
 * apps/web/src/{layout,pages,shared}/: the signed-in shell, home and error pages, and the shared building blocks the
 * entity screens use (list state in the URL, validation rules, async loading, the confirm dialog, form fields).
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines } from '../../nest/shared/code.js';

/** layout/shell.generated.tsx */
export function shellTsx(m: ProjectModel): string {
  const shared = m.tenancy.mode === 'shared';
  return file(lines(
    GENERATED_TS,
    "import type { ReactNode } from 'react';",
    "import { Link, NavLink, useNavigate } from '../core/navigation/router.generated';",
    "import { account } from '../core/account/account-store.generated';",
    "import { auth } from '../core/auth/auth-client.generated';",
    "import { useStore } from '../core/state/store.generated';",
    shared ? "import { tenants } from '../core/tenancy/tenant-store.generated';" : undefined,
    shared ? "import { TenantSwitcher } from '../core/tenancy/tenant-switcher.generated';" : undefined,
    "import { NAVIGATION } from './navigation.generated';",
    '',
    `const TITLE = ${JSON.stringify(m.title)};`,
    '',
    '/** The signed-in frame: toolbar, navigation and the current page (children). */',
    'export function Shell({ children }: { readonly children: ReactNode }) {',
    '  const me = useStore(account.current);',
    '  const navigate = useNavigate();',
    '  const items = NAVIGATION.filter(item => me?.permissions.includes(item.permission));',
    '',
    '  const signOut = async () => {',
    '    await auth.logout();',
    '    account.clear();',
    shared ? '    tenants.clear();' : undefined,
    "    navigate('/login', { replace: true });",
    '  };',
    '',
    '  return (',
    '    <div className="sf-shell">',
    '      <header className="sf-toolbar">',
    '        <Link className="sf-brand" to="/">{TITLE}</Link>',
    shared ? '        <TenantSwitcher />' : undefined,
    '        {me && <span data-testid="current-user">{me.username ?? me.subject}</span>}',
    '        <button className="sf-button" type="button" onClick={() => void signOut()}>Sign out</button>',
    '      </header>',
    '      <div className="sf-body">',
    '        {items.length > 0 && (',
    '          <nav className="sf-nav" aria-label="Main">',
    '            <ul>',
    '              {items.map(item => <li key={item.path}><NavLink to={item.path}>{item.label}</NavLink></li>)}',
    '            </ul>',
    '          </nav>',
    '        )}',
    '        <div className="sf-main" id="main">',
    '          {children}',
    '        </div>',
    '      </div>',
    '    </div>',
    '  );',
    '}',
  ));
}

/** pages/home.generated.tsx */
export function homeTsx(): string {
  return file(`${GENERATED_TS}
import { Link } from '../core/navigation/router.generated';
import { account } from '../core/account/account-store.generated';
import { useStore } from '../core/state/store.generated';
import { NAVIGATION } from '../layout/navigation.generated';
import { useTitle } from '../shared/base/use-title.generated';

export function HomePage() {
  useTitle('Home');
  const me = useStore(account.current);
  const items = NAVIGATION.filter(item => me?.permissions.includes(item.permission));
  return (
    <main className="sf-page">
      <h1>Welcome</h1>
      {items.length > 0
        ? <ul className="sf-form">{items.map(item => <li key={item.path} className="sf-card"><Link to={item.path}>{item.label}</Link></li>)}</ul>
        : <p>Your account has no access to any data yet. Ask an administrator for a role.</p>}
    </main>
  );
}
`);
}

/** pages/not-found.generated.tsx */
export function notFoundTsx(): string {
  return file(`${GENERATED_TS}
import { Link } from '../core/navigation/router.generated';
import { useTitle } from '../shared/base/use-title.generated';

export function NotFoundPage() {
  useTitle('Not found');
  return (
    <main className="sf-page">
      <h1>Page not found</h1>
      <p><Link to="/">Back to the start page</Link></p>
    </main>
  );
}
`);
}

/** pages/route-error.generated.tsx — shown when a route loader fails (for example the API is down). */
export function routeErrorTsx(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { Link, useRouteError } from 'react-router';
import { problemMessage } from '@${m.name}/contracts';

export function RouteError() {
  const error = useRouteError();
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

/** shared/base/use-title.generated.ts */
export function useTitleFile(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { useEffect } from 'react';

/** Sets the browser tab title for a page. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title ? \`\${title} · ${m.title}\` : ${JSON.stringify(m.title)};
  }, [title]);
}
`);
}

/** shared/base/use-async.generated.ts */
export function useAsyncFile(): string {
  return file(`${GENERATED_TS}
import { type DependencyList, useCallback, useEffect, useState } from 'react';

export interface AsyncState<T> {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly loading: boolean;
  readonly reload: () => void;
}

/** Runs load() when deps change; stale results (from an earlier render) are dropped and the request is aborted. */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, deps: DependencyList): AsyncState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    load(controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch((err: unknown) => { if (!controller.signal.aborted) setError(err); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [...deps, version]);

  return { data, error, loading, reload };
}
`);
}

/** shared/base/list-query.generated.ts — list state lives in the URL, so lists can be bookmarked and shared. */
export function listQueryFile(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { MAX_PAGE_SIZE } from '@${m.name}/contracts';

export interface ListState {
  readonly page: number;
  readonly size: number;
  /** field,asc or field,desc */
  readonly sort?: string | undefined;
  /** field.operator -> value, e.g. name.contains -> 'abc' */
  readonly filters: Readonly<Record<string, string>>;
}

const FILTER = /^[A-Za-z][A-Za-z0-9]*\\.(equals|contains|in|gt|gte|lt|lte|specified|notEquals)$/;
const SORT = /^[A-Za-z][A-Za-z0-9]*,(asc|desc)$/;

/** Reads page, size, sort and filters from the URL; anything malformed falls back to the defaults. */
export function readListState(params: URLSearchParams, defaultSize: number, sortable: ReadonlySet<string>): ListState {
  const int = (name: string, fallback: number) => {
    const n = Number(params.get(name));
    return Number.isInteger(n) && params.get(name) !== null ? n : fallback;
  };
  const sort = params.get('sort') ?? undefined;
  const filters: Record<string, string> = {};
  for (const [key, value] of params) if (FILTER.test(key) && value.trim() !== '') filters[key] = value.trim();
  return {
    page: Math.max(0, int('page', 0)),
    size: Math.min(MAX_PAGE_SIZE, Math.max(1, int('size', defaultSize))),
    sort: sort && SORT.test(sort) && sortable.has(sort.split(',')[0] ?? '') ? sort : undefined,
    filters,
  };
}

export function writeListState(state: ListState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.page > 0) params.set('page', String(state.page));
  params.set('size', String(state.size));
  if (state.sort) params.set('sort', state.sort);
  for (const [key, value] of Object.entries(state.filters)) if (FILTER.test(key) && value.trim() !== '') params.set(key, value.trim());
  return params;
}

/** Clicking a column: ascending, then descending, then ascending again. */
export function nextSort(current: string | undefined, field: string): string {
  return current === \`\${field},asc\` ? \`\${field},desc\` : \`\${field},asc\`;
}
`);
}

export function listQuerySpec(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { describe, expect, it } from 'vitest';
import { MAX_PAGE_SIZE } from '@${m.name}/contracts';
import { nextSort, readListState, writeListState } from './list-query.generated';

describe('list state in the URL', () => {
  const sortable = new Set(['name']);

  it('clamps paging to what the API accepts', () => {
    const state = readListState(new URLSearchParams('page=-3&size=10000'), 20, sortable);
    expect(state.page).toBe(0);
    expect(state.size).toBe(MAX_PAGE_SIZE);
    expect(MAX_PAGE_SIZE).toBe(${m.security.maxPageSize});
  });

  it('keeps well-formed sort and filters and drops the rest', () => {
    const state = readListState(new URLSearchParams('sort=name,desc&name.contains=%20ab%20&name.like=x&drop.equals=%20&bad%20key.equals=y'), 20, sortable);
    expect(state.sort).toBe('name,desc');
    expect(state.filters).toEqual({ 'name.contains': 'ab' });
    expect(readListState(new URLSearchParams('sort=secret,asc'), 20, sortable).sort).toBeUndefined();
    expect(readListState(new URLSearchParams('sort=name;drop'), 20, sortable).sort).toBeUndefined();
  });

  it('round-trips through the URL', () => {
    const state = { page: 2, size: 10, sort: 'name,asc', filters: { 'name.contains': 'x' } };
    expect(readListState(writeListState(state), 20, sortable)).toEqual(state);
    expect(nextSort('name,asc', 'name')).toBe('name,desc');
    expect(nextSort('name,desc', 'name')).toBe('name,asc');
  });
});
`);
}

/** shared/base/rules.generated.ts — field checks that mirror the API's validation, for feedback before a round trip. */
export function rulesFile(): string {
  return file(`${GENERATED_TS}
/** A check on one form value: an error message, or null when the value is fine. */
export type Rule = (value: unknown) => string | null;

const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

export const required: Rule = v => (blank(v) ? 'Required.' : null);
export const minLength = (n: number): Rule => v => (blank(v) || String(v).length >= n ? null : \`At least \${n} characters.\`);
export const maxLength = (n: number): Rule => v => (blank(v) || String(v).length <= n ? null : \`At most \${n} characters.\`);
export const pattern = (re: RegExp, message = 'Invalid format.'): Rule => v => (blank(v) || re.test(String(v)) ? null : message);
export const min = (n: number): Rule => v => (blank(v) || Number(v) >= n ? null : \`At least \${n}.\`);
export const max = (n: number): Rule => v => (blank(v) || Number(v) <= n ? null : \`At most \${n}.\`);
export const integer: Rule = v => (blank(v) || Number.isInteger(v) ? null : 'A whole number.');
export const finite: Rule = v => (blank(v) || Number.isFinite(v) ? null : 'A number.');
export const decimal: Rule = pattern(/^-?\\d{1,30}(\\.\\d{1,30})?$/, 'A decimal number such as 12.50.');
export const decimalMin = (n: string): Rule => v => (blank(v) || Number(v) >= Number(n) ? null : \`At least \${n}.\`);
export const decimalMax = (n: string): Rule => v => (blank(v) || Number(v) <= Number(n) ? null : \`At most \${n}.\`);
export const json = (maxBytes: number): Rule => v => {
  if (blank(v)) return null;
  if (new TextEncoder().encode(String(v)).length > maxBytes) return \`At most \${maxBytes} bytes.\`;
  try { JSON.parse(String(v)); return null; } catch { return 'Valid JSON.'; }
};
export const maxBase64Bytes = (maxBytes: number): Rule => v => (blank(v) || Math.floor((String(v).length * 3) / 4) <= maxBytes + 2 ? null : \`At most \${maxBytes} bytes.\`);
export const maxItems = (n: number): Rule => v => (!Array.isArray(v) || v.length <= n ? null : \`At most \${n} items.\`);
export const maxLines = (n: number): Rule => v => (blank(v) || String(v).split('\\n').length <= n ? null : \`At most \${n} lines.\`);

/** Runs every rule of every field; returns the first message per field. */
export function validate<V extends object>(value: V, rules: { readonly [K in keyof V]: readonly Rule[] }): Partial<Record<keyof V, string>> {
  const errors: Partial<Record<keyof V, string>> = {};
  for (const key of Object.keys(rules) as (keyof V)[]) {
    for (const rule of rules[key]) {
      const message = rule(value[key]);
      if (message) { errors[key] = message; break; }
    }
  }
  return errors;
}
`);
}

/** shared/ui/confirm-dialog.generated.tsx */
export function confirmDialogTsx(): string {
  return file(`${GENERATED_TS}
import { useEffect, useRef } from 'react';

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  readonly onClose: (confirmed: boolean) => void;
}

/** A modal <dialog>: focus is trapped by the browser, Escape cancels. */
export function ConfirmDialog({ open, title, message, confirm, onClose }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="sf-dialog" aria-labelledby="sf-confirm-title" onCancel={event => { event.preventDefault(); onClose(false); }}>
      <h2 id="sf-confirm-title">{title}</h2>
      <p>{message}</p>
      <div className="sf-actions">
        <button className="sf-button" type="button" onClick={() => onClose(false)}>Cancel</button>
        <button className="sf-button danger" type="button" autoFocus onClick={() => onClose(true)}>{confirm}</button>
      </div>
    </dialog>
  );
}
`);
}

/** shared/ui/field.generated.tsx */
export function fieldTsx(): string {
  return file(`${GENERATED_TS}
import type { ReactNode } from 'react';

export interface FieldProps {
  readonly id: string;
  readonly label: string;
  /** Shown once the user touched the field or tried to save. */
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
  readonly wide?: boolean | undefined;
  readonly check?: boolean | undefined;
  /** Render the control; it gets the ids for aria-describedby. */
  readonly children: (a11y: { readonly id: string; readonly 'aria-invalid': boolean; readonly 'aria-describedby'?: string }) => ReactNode;
}

/** A labelled form control with its hint and error message wired up for screen readers. */
export function Field({ id, label, error, hint, wide, check, children }: FieldProps) {
  const described = [hint ? id + '-hint' : '', error ? id + '-error' : ''].filter(Boolean).join(' ');
  const control = children({ id, 'aria-invalid': Boolean(error), ...(described ? { 'aria-describedby': described } : {}) });
  return (
    <div className={['sf-field', wide ? 'wide' : '', check ? 'check' : ''].filter(Boolean).join(' ')}>
      {check ? <>{control}<label htmlFor={id}>{label}</label></> : <><label htmlFor={id}>{label}</label>{control}</>}
      {hint && <span id={id + '-hint'} className="sf-hint sf-muted">{hint}</span>}
      {error && <span id={id + '-error'} className="sf-hint sf-error">{error}</span>}
    </div>
  );
}
`);
}

/** shared/base/format.generated.ts */
export function formatFile(): string {
  return file(`${GENERATED_TS}
// Display and file helpers. Nothing here builds HTML from strings: React escapes every value it renders.

export function formatInstant(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

export function formatJson(value: unknown): string {
  return value === null || value === undefined ? '' : JSON.stringify(value, null, 2);
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A data: URL for a stored image, only for the image types the API accepts and well-formed base64. */
export function imageSrc(contentType: string | null | undefined, base64: string | null | undefined): string | undefined {
  if (!contentType || !base64 || !IMAGE_TYPES.has(contentType) || !BASE64.test(base64)) return undefined;
  return \`data:\${contentType};base64,\${base64}\`;
}

/** Reads a picked file as base64 (without the data: prefix) and its type. */
export function readBase64(file: File | undefined): Promise<{ readonly data: string; readonly type: string | null } | null> {
  if (!file) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve({ data: result.slice(result.indexOf(',') + 1), type: file.type || null });
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}
`);
}

/** shared/ui/pager.generated.tsx */
export function pagerTsx(): string {
  return file(`${GENERATED_TS}
export interface PagerProps {
  readonly page: number;
  readonly size: number;
  readonly total: number;
  readonly onPage: (page: number) => void;
}

export function Pager({ page, size, total, onPage }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (total <= size && page === 0) return null;
  return (
    <nav className="sf-pager" aria-label="Pages">
      <span className="sf-muted">{total === 0 ? 'No results' : \`\${page * size + 1}–\${Math.min(total, (page + 1) * size)} of \${total}\`}</span>
      <button className="sf-button" type="button" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {Math.min(page + 1, pages)} of {pages}</span>
      <button className="sf-button" type="button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </nav>
  );
}
`);
}
