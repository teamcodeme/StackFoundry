// The API contract as a judge: every answer the suites get must be one that the OpenAPI document describes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const document = JSON.parse(readFileSync(new URL('../contract.generated.json', import.meta.url), 'utf8'));
const FORMATS = {
  uuid: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  'date-time': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
};
const TYPES = {
  string: value => typeof value === 'string',
  integer: Number.isInteger,
  number: value => typeof value === 'number',
  boolean: value => typeof value === 'boolean',
  array: Array.isArray,
  object: value => typeof value === 'object' && !Array.isArray(value),
};

/** Paths split into segments, those with the fewest parameters first: /bulk is not an id. */
const ROUTES = Object.entries(document.paths)
  .map(([path, methods]) => ({ path, methods, segments: path.split('/') }))
  .sort((a, b) => parameters(a.path) - parameters(b.path));

function parameters(path) {
  return path.split('{').length - 1;
}

/** The operation that answers a request, or undefined for a route that the contract does not have. */
export function operationOf(method, url) {
  const segments = url.split('?')[0].split('/');
  const route = ROUTES.find(r => r.methods[method.toLowerCase()] && r.segments.length === segments.length && r.segments.every((s, i) => s === segments[i] || s.startsWith('{')));
  return route?.methods[method.toLowerCase()];
}

/** Every operation as [method, path, operation]. */
export const operations = () => ROUTES.flatMap(r => Object.entries(r.methods).map(([method, operation]) => [method.toUpperCase(), r.path, operation]));

/** Whether the contract has exactly this route, such as GET /api/articles/{id}/history. */
export const has = (method, path) => document.paths[path]?.[method.toLowerCase()] !== undefined;

/** Whether a request may have this query parameter or header. */
export const accepts = (method, path, name) => document.paths[path]?.[method.toLowerCase()]?.parameters?.some(p => p.name === name) === true;

function resolve(schema) {
  return schema.$ref ? { ...document.components.schemas[schema.$ref.split('/').pop()], ...(schema.nullable ? { nullable: true } : {}) } : schema;
}

/** What is wrong with a value, as sentences; an empty list means that it fits. */
export function problemsOf(schema, value, at = 'body') {
  const s = resolve(schema);
  if (value === null) return s.nullable || !s.type ? [] : [`${at} is null`];
  if (s.oneOf) return s.oneOf.some(option => problemsOf(option, value, at).length === 0) ? [] : [`${at} fits none of its alternatives`];
  if (s.type && !TYPES[s.type](value)) return [`${at} is no ${s.type}: ${JSON.stringify(value)?.slice(0, 80)}`];
  if (s.enum && !s.enum.includes(value)) return [`${at} is not one of ${s.enum.join(', ')}: ${value}`];
  if (s.type === 'string' && FORMATS[s.format] && !FORMATS[s.format].test(value)) return [`${at} is no ${s.format}: ${value}`];
  if (s.type === 'array' && s.items) return value.flatMap((item, i) => problemsOf(s.items, item, `${at}[${i}]`));
  if (s.type !== 'object') return [];
  const known = s.properties ?? {};
  return [
    ...(s.required ?? []).filter(name => value[name] === undefined).map(name => `${at}.${name} is missing`),
    ...Object.entries(value).flatMap(([name, item]) => {
      if (Object.hasOwn(known, name)) return problemsOf(known[name], item, `${at}.${name}`);
      if (typeof s.additionalProperties === 'object') return problemsOf(s.additionalProperties, item, `${at}.${name}`);
      return s.properties && s.additionalProperties !== true ? [`${at}.${name} is not in the contract`] : [];
    }),
  ];
}

/** Fails unless the contract names this status for the request, with a body of this shape. */
export function checkAnswer(method, url, response) {
  const operation = operationOf(method, url);
  const label = `${method} ${url} answered ${response.status}`;
  if (!operation) return assert.ok([401, 404, 405].includes(response.status), `${label}, but the contract does not have this route`);
  const answer = operation.responses[response.status];
  assert.ok(answer, `${label}; the contract names only ${Object.keys(operation.responses).join(', ')}: ${JSON.stringify(response.body)?.slice(0, 300)}`);
  if (!answer.content) return undefined;
  const type = String(response.headers['content-type'] ?? '').split(';')[0];
  assert.ok(answer.content[type], `${label} as "${type}"; the contract says ${Object.keys(answer.content).join(', ')}`);
  if (type.endsWith('ndjson') || !type.endsWith('json') && type !== 'application/msgpack') return undefined;
  assert.deepEqual(problemsOf(answer.content[type].schema, response.body), [], label);
  return undefined;
}
