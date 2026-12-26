import type { EnumDef, Field, FieldType } from '@teamcodeme/stackfoundry-compiler';
import type { nest } from '@teamcodeme/stackfoundry-templates';
import { snake } from './naming.js';

type FieldModel = nest.FieldModel;
type FilterOp = nest.FilterOp;

const POOL = 50;
const DEFAULT_BLOB_MAX = 1_048_576;
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

const FILTERS: Readonly<Record<string, readonly FilterOp[]>> = {
  string: ['equals', 'notEquals', 'in', 'contains', 'specified'],
  text: ['contains', 'specified'],
  integer: ['equals', 'notEquals', 'in', 'gt', 'gte', 'lt', 'lte', 'specified'],
  boolean: ['equals', 'specified'],
  uuid: ['equals', 'notEquals', 'in', 'specified'],
  enum: ['equals', 'notEquals', 'in', 'specified'],
  duration: ['equals', 'specified'],
};
const ORDERED = FILTERS['integer']!;

export class FieldError extends Error {}

/** Map one IR field to the view model. Throws FieldError for types this generator cannot produce yet. */
export function mapField(f: Field, enums: readonly EnumDef[]): FieldModel {
  const t = f.type;
  const c = f.constraints;
  const base = {
    name: f.name,
    column: snake(f.name),
    required: f.required,
    unique: f.unique,
    version: f.version,
    minLength: c.minLength,
    maxLength: c.maxLength,
    min: c.min,
    max: c.max,
    minBytes: c.minBytes,
    maxBytes: c.maxBytes,
    pattern: c.pattern,
    doc: f.doc,
  };
  if (t.kind === 'object') throw new FieldError(`${f.name}: nested object fields need document storage (planned for P5)`);
  if (t.kind === 'list') {
    const el = t.element;
    if (el.kind !== 'scalar' && el.kind !== 'enum') throw new FieldError(`${f.name}: lists of ${el.kind} are not supported by the NestJS generator yet`);
    const elTs = el.kind === 'enum' ? el.enum : ({ string: 'string', text: 'string', boolean: 'boolean', integer: 'number', long: 'number', float: 'number', double: 'number' } as Record<string, string>)[el.scalar];
    if (!elTs) throw new FieldError(`${f.name}: lists of ${el.kind === 'scalar' ? el.scalar : el.kind} are not supported yet`);
    const sample = el.kind === 'enum' ? lit(enums.find(e => e.name === el.enum)!.values[0]!.name) : elTs === 'string' ? "'a'" : elTs === 'boolean' ? 'true' : '1';
    const items = el.kind === 'enum' ? { type: 'string', enum: enums.find(e => e.name === el.enum)!.values.map(v => v.name) } : { type: elTs === 'number' ? 'number' : elTs };
    return { ...base, kind: 'list', tsType: `${elTs}[]`, dbType: 'jsonb', enumName: el.kind === 'enum' ? el.enum : undefined, filters: [], sortable: false, sqlDefault: undefined, tsDefault: undefined,
      openapi: { type: 'array', maxItems: 1000, items }, examples: [`[${sample}]`, '[]'], example: `[${sample}]`, example2: '[]' };
  }
  const kind = t.kind === 'enum' ? 'enum' : t.scalar;
  const en = t.kind === 'enum' ? enums.find(e => e.name === t.enum) : undefined;
  if (t.kind === 'enum' && !en) throw new FieldError(`${f.name}: unknown enum ${t.enum}`);
  const spec = SCALARS[kind as keyof typeof SCALARS];
  const examples = examplesFor(kind, f, en);
  const defaults = defaultsFor(f, kind);
  const filters = FILTERS[kind] ?? (spec.ordered ? ORDERED : []);
  return {
    ...base,
    kind: kind as FieldModel['kind'],
    tsType: kind === 'enum' ? en!.name : spec.ts,
    dbType: kind === 'string' ? `varchar(${c.maxLength ?? 255})` : spec.db,
    enumName: en?.name,
    filters: f.version ? [] : filters,
    sortable: !f.version && spec.sortable,
    sqlDefault: defaults.sql,
    tsDefault: defaults.ts,
    openapi: openapiFor(kind, f, en),
    examples,
    example: examples[0],
    example2: examples[1],
  };
}

const SCALARS = {
  string: { ts: 'string', db: 'varchar', sortable: true, ordered: false },
  text: { ts: 'string', db: 'text', sortable: false, ordered: false },
  integer: { ts: 'number', db: 'integer', sortable: true, ordered: true },
  long: { ts: 'number', db: 'bigint', sortable: true, ordered: true },
  float: { ts: 'number', db: 'real', sortable: true, ordered: true },
  double: { ts: 'number', db: 'double precision', sortable: true, ordered: true },
  decimal: { ts: 'string', db: 'numeric', sortable: true, ordered: true },
  boolean: { ts: 'boolean', db: 'boolean', sortable: true, ordered: false },
  date: { ts: 'string', db: 'date', sortable: true, ordered: true },
  time: { ts: 'string', db: 'time', sortable: true, ordered: true },
  instant: { ts: 'Date', db: 'timestamptz', sortable: true, ordered: true },
  zonedDateTime: { ts: 'Date', db: 'timestamptz', sortable: true, ordered: true },
  duration: { ts: 'string', db: 'varchar(64)', sortable: false, ordered: false },
  uuid: { ts: 'string', db: 'uuid', sortable: true, ordered: false },
  json: { ts: 'Record<string, unknown> | unknown[]', db: 'jsonb', sortable: false, ordered: false },
  blob: { ts: 'Buffer', db: 'bytea', sortable: false, ordered: false },
  imageBlob: { ts: 'Buffer', db: 'bytea', sortable: false, ordered: false },
  enum: { ts: 'string', db: '', sortable: true, ordered: false },
} as const;

function openapiFor(kind: string, f: Field, en: EnumDef | undefined): Record<string, unknown> {
  const c = f.constraints;
  const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
  const o: Record<string, unknown> = {};
  switch (kind) {
    case 'string': case 'text':
      o['type'] = 'string';
      if (c.minLength !== undefined) o['minLength'] = c.minLength;
      o['maxLength'] = c.maxLength ?? (kind === 'text' ? 1_000_000 : 255);
      if (c.pattern !== undefined) o['pattern'] = c.pattern;
      break;
    case 'integer': o['type'] = 'integer'; o['format'] = 'int32'; break;
    case 'long': o['type'] = 'integer'; o['format'] = 'int64'; break;
    case 'float': o['type'] = 'number'; o['format'] = 'float'; break;
    case 'double': o['type'] = 'number'; o['format'] = 'double'; break;
    case 'decimal': o['type'] = 'string'; o['format'] = 'decimal'; o['pattern'] = '^-?\\d{1,30}(\\.\\d{1,30})?$'; break;
    case 'boolean': o['type'] = 'boolean'; break;
    case 'date': o['type'] = 'string'; o['format'] = 'date'; break;
    case 'time': o['type'] = 'string'; o['format'] = 'time'; break;
    case 'instant': case 'zonedDateTime': o['type'] = 'string'; o['format'] = 'date-time'; break;
    case 'duration': o['type'] = 'string'; o['format'] = 'duration'; break;
    case 'uuid': o['type'] = 'string'; o['format'] = 'uuid'; break;
    case 'json': o['type'] = 'object'; break;
    case 'blob': case 'imageBlob': o['type'] = 'string'; o['format'] = 'byte'; o['maxLength'] = Math.ceil((c.maxBytes ?? DEFAULT_BLOB_MAX) / 3) * 4; break;
    case 'enum': o['type'] = 'string'; o['enum'] = en!.values.map(v => v.name); break;
  }
  if ((kind === 'integer' || kind === 'long' || kind === 'float' || kind === 'double') && c.min !== undefined) o['minimum'] = num(c.min);
  if ((kind === 'integer' || kind === 'long' || kind === 'float' || kind === 'double') && c.max !== undefined) o['maximum'] = num(c.max);
  return o;
}

function defaultsFor(f: Field, kind: string): { sql?: string; ts?: string } {
  const d = f.default;
  if (!d) return {};
  switch (d.kind) {
    case 'boolean': return { sql: String(d.value), ts: String(d.value) };
    case 'number': return kind === 'decimal' ? { sql: d.value, ts: lit(d.value) } : { sql: d.value, ts: d.value };
    case 'enum': return { sql: `'${d.value}'`, ts: lit(d.value) };
    case 'string': return { sql: `'${d.value.replace(/'/g, "''")}'`, ts: lit(d.value) };
  }
}

/** Distinct valid example literals for a field (empty when no value satisfies its constraints). */
function examplesFor(kind: string, f: Field, en: EnumDef | undefined): string[] {
  const c = f.constraints;
  const lo = c.min !== undefined ? Number(c.min) : undefined;
  const hi = c.max !== undefined ? Number(c.max) : undefined;
  const inRange = (n: number) => (lo === undefined || n >= lo) && (hi === undefined || n <= hi);
  const out = new Set<string>();
  switch (kind) {
    case 'string': case 'text': {
      const min = c.minLength ?? 0;
      const max = c.maxLength ?? (kind === 'text' ? 1_000_000 : 255);
      const fits = (s: string) => s.length >= min && s.length <= max;
      if (c.pattern !== undefined) {
        let re: RegExp;
        try { re = new RegExp(c.pattern); } catch { return []; }
        // A fixed list of common shapes first, then strings built from the pattern itself (e.g. /^[0-9]{13}$/).
        const built = Array.from({ length: POOL * 2 }, (_, v) => samplePattern(c.pattern!, v)).filter((x): x is string => x !== undefined);
        for (const s of [...patternCandidates(), ...built]) if (fits(s) && re.test(s)) { out.add(lit(s)); if (out.size >= POOL) break; }
      } else {
        const seed = `Sample ${f.name}`;
        for (let i = 0; out.size < POOL && i < POOL * 2; i++) {
          let s = i === 0 ? seed : `${seed} ${i}`;
          while (s.length < min) s += 'x';
          s = s.slice(0, max);
          if (fits(s)) out.add(lit(s));
        }
      }
      break;
    }
    case 'integer': case 'long': {
      const start = lo !== undefined ? Math.ceil(lo) : hi !== undefined ? Math.floor(hi) - 60 : 42;
      for (let n = start; out.size < POOL && n < start + POOL * 2; n++) if (inRange(n)) out.add(String(n));
      break;
    }
    case 'float': case 'double': case 'decimal': {
      const start = lo !== undefined ? lo : hi !== undefined ? hi - 60 : 12;
      for (let i = 0; out.size < POOL && i < POOL * 2; i++) {
        const n = start + i + 0.5;
        if (inRange(n)) out.add(kind === 'decimal' ? lit(String(n)) : String(n));
      }
      break;
    }
    case 'boolean': out.add('true'); out.add('false'); break;
    case 'date': for (let i = 0; i < POOL; i++) out.add(lit(new Date(Date.UTC(2024, 0, 15 + i)).toISOString().slice(0, 10))); break;
    case 'time': for (let i = 0; i < POOL; i++) out.add(lit(`${String(8 + Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}:00`)); break;
    case 'instant': case 'zonedDateTime': for (let i = 0; i < POOL; i++) out.add(lit(new Date(Date.UTC(2024, 0, 15, 10, 30 + i)).toISOString())); break;
    case 'duration': for (let i = 1; i <= POOL; i++) out.add(lit(`PT${i}H`)); break;
    case 'uuid': for (let i = 1; i <= POOL; i++) out.add(lit(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)); break;
    case 'json': out.add("{ sample: 'value' }"); out.add("{ sample: 'other' }"); break;
    case 'blob': case 'imageBlob': {
      const max = c.maxBytes ?? DEFAULT_BLOB_MAX;
      const min = c.minBytes ?? 0;
      const candidates = kind === 'imageBlob' ? [PNG_1PX] : [Buffer.from('hello').toString('base64'), Buffer.from('world!').toString('base64')];
      for (const b of candidates) { const n = Buffer.byteLength(b, 'base64'); if (n >= min && n <= max) out.add(lit(b)); }
      if (out.size === 0 && min <= max) out.add(lit(Buffer.alloc(min, 97).toString('base64')));
      break;
    }
    case 'enum': for (const v of en!.values) out.add(lit(v.name)); break;
  }
  return [...out];
}

/** Common shapes tried against a field's pattern (SKUs, codes, e-mails, slugs, numbers, ...). */
function patternCandidates(): string[] {
  const bases = ['ABC-123', 'abc', 'ABC', 'abc123', 'Abc', 'A1', 'user@example.com', 'test', '123', 'a', 'AB', 'ab-12', 'foo_bar',
    'https://example.com', 'Sample', 'sample-slug', 'X9', '+15551234567', '2024-01-15', 'AB12CD', 'a.b'];
  const out: string[] = [...bases];
  const A = (n: number) => String.fromCharCode(65 + n);
  for (let a = 0; a < 26; a++) for (let b = 0; b < 26; b++) out.push(A(a) + A(b), (A(a) + A(b)).toLowerCase());
  for (let i = 0; i < 200; i++) out.push(A(i % 26) + A(Math.floor(i / 26) % 26) + A((i * 7) % 26), String(i).padStart(3, '0'));
  for (let i = 0; i < 60; i++) {
    out.push(`ABC-${100 + i}`, `abc${i}`, `user${i}@example.com`, `A${i}`, `sample-${i}`, `${1000 + i}`, `X${i}`, `AB${i}CD`, `Abc${i}`, `+1555123${String(4000 + i)}`);
  }
  return out;
}

/**
 * Builds strings that match a regular expression, for examples of fields with `pattern(...)`. Handles the usual
 * constructs (anchors, literals, escapes \d \w \s, classes with ranges, groups, alternation, ? * + {n} {n,m});
 * anything else gives up (undefined). `variant` picks different characters so unique fields get distinct values.
 */
export function samplePattern(pattern: string, variant: number): string | undefined {
  let i = 0;
  let pos = 0;
  const DIGITS = '0123456789';
  const WORD = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_';
  const pick = (chars: string) => chars[(variant * 7 + pos++) % chars.length]!;
  const fail = (): never => { throw new Error('unsupported'); };
  const escapeSet = (c: string): string => c === 'd' ? DIGITS : c === 'w' ? WORD : c === 's' ? ' ' : /[a-zA-Z]/.test(c) ? fail() : c;
  const klass = (): string => {
    // after '['
    if (pattern[i] === '^') fail();
    let set = '';
    while (i < pattern.length && pattern[i] !== ']') {
      let c = pattern[i++]!;
      if (c === '\\') { set += escapeSet(pattern[i++] ?? fail()); continue; }
      if (pattern[i] === '-' && pattern[i + 1] !== undefined && pattern[i + 1] !== ']') {
        const end = pattern[i + 1]!;
        i += 2;
        for (let k = c.charCodeAt(0); k <= end.charCodeAt(0); k++) set += String.fromCharCode(k);
      } else set += c;
    }
    if (pattern[i++] !== ']' || !set) fail();
    return set;
  };
  const alternation = (): string => {
    // The first branch is used; the others are parsed and skipped.
    const first = sequence();
    while (pattern[i] === '|') { i++; sequence(); }
    return first;
  };
  const sequence = (): string => {
    let out = '';
    while (i < pattern.length && pattern[i] !== '|' && pattern[i] !== ')') {
      const c = pattern[i]!;
      if (c === '^' || c === '$') { i++; continue; }
      let atom: () => string;
      if (c === '(') {
        i++;
        if (pattern[i] === '?') { if (pattern[i + 1] === ':') i += 2; else fail(); }
        const start = i;
        alternation();
        if (pattern[i++] !== ')') fail();
        atom = () => { const save = i; i = start; const s = alternation(); i = save; return s; };
      } else if (c === '[') { i++; const set = klass(); atom = () => pick(set); }
      else if (c === '\\') { const e = pattern[i + 1] ?? fail(); i += 2; const set = escapeSet(e); atom = () => set.length === 1 ? set : pick(set); }
      else if (c === '.') { i++; atom = () => pick('abc'); }
      else if ('*+?{'.includes(c)) atom = fail;
      else { i++; atom = () => c; }
      let min = 1; let max = 1;
      const q = pattern[i];
      if (q === '?') { min = 0; max = 1; i++; }
      else if (q === '*') { min = 0; max = 3; i++; }
      else if (q === '+') { min = 1; max = 3; i++; }
      else if (q === '{') {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i)) ?? fail();
        min = Number(m[1]); max = m[2] ? (m[3] ? Number(m[3]) : min + 3) : min; i += m[0].length;
      }
      if (pattern[i] === '?') i++; // lazy
      const n = Math.min(max, Math.max(min, min + (variant % 2)));
      if (n > 1000) fail();
      for (let k = 0; k < n; k++) out += atom();
    }
    return out;
  };
  try {
    const s = alternation();
    if (i !== pattern.length) return undefined;
    return s;
  } catch {
    return undefined;
  }
}
