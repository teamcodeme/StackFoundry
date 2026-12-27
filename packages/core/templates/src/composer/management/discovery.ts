import { GENERATED_JS } from './header.js';

/** Service label (its value is the format of the annotation) and annotation the charts write and the composer reads (ADR 0068). */
export const DISCOVERY_LABEL = 'stackfoundry.io/gateway-catalog';
export const DISCOVERY_ENVIRONMENT = 'stackfoundry.io/environment';

/** apps/composer/src/management/discovery.generated.mjs: looks for services of other projects in the cluster. */
export const discoveryModule = (): string => GENERATED_JS + String.raw`// Discovery in Kubernetes (ADR 0068): looks in the configured namespaces for services that offer their resources to this
// gateway. Finding a service gives it nothing: an administrator connects it, and Keycloak decides what may be read.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';

const LABEL = '${DISCOVERY_LABEL}';
const ENVIRONMENT = '${DISCOVERY_ENVIRONMENT}';
const DNS = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const RESOURCE = /^[a-z][a-z0-9-]{0,99}$/;
const ENTITY = /^[A-Za-z][A-Za-z0-9]{0,99}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;
const OPERATORS = ['equals', 'notEquals', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'specified'];
const MAX_ANSWER = 32 * 1024 * 1024;
const MAX_PAGES = 20;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** <service>.<namespace>: the name an API definition uses. A dot cannot be part of the name of a generated service. */
export const SERVICE_ID = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;

/** The annotation of a service, written by another team: only what the gateway knows is taken over, anything odd refuses it. */
export function readCatalog(text) {
  const bad = why => { throw new Error('its catalog cannot be read: ' + why); };
  let given;
  try { given = JSON.parse(text); } catch { return bad('not JSON'); }
  if (!isObject(given) || !Object.keys(given).length || Object.keys(given).length > 500) return bad('expected 1 to 500 resources');
  const out = {};
  for (const [resource, r] of Object.entries(given)) {
    if (!RESOURCE.test(resource)) bad('a resource has an odd name');
    if (!isObject(r) || !ENTITY.test(r.entity) || !isObject(r.fields) || !Object.keys(r.fields).length || Object.keys(r.fields).length > 500) bad(resource + ' has no entity or fields');
    const fields = {};
    for (const [name, f] of Object.entries(r.fields)) {
      if (!FIELD.test(name) || !isObject(f) || !Array.isArray(f.filters) || f.filters.some(o => !OPERATORS.includes(o)) || (f.parameter !== undefined && !(typeof f.parameter === 'string' && FIELD.test(f.parameter)))) bad('a field of ' + resource + ' is odd');
      fields[name] = Object.assign({ filters: f.filters, sortable: f.sortable === true }, f.parameter === undefined ? {} : { parameter: f.parameter });
    }
    out[resource] = { entity: r.entity, fields };
  }
  return out;
}

/** GET on the Kubernetes API with the pod's own short-lived token, read again each time because it is renewed. */
async function kubernetes(config, path) {
  const [token, ca] = await Promise.all([readFile(config.tokenFile, 'utf8'), readFile(config.caFile)]);
  const url = new URL(config.apiUrl + path);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, { ca, headers: { authorization: 'Bearer ' + token.trim(), accept: 'application/json' }, signal: AbortSignal.timeout(10000) }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', c => { size += c.length; if (size > MAX_ANSWER) req.destroy(new Error('the answer is too large')); else chunks.push(c); });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error(res.statusCode === 403 ? 'this gateway may not list its services' : 'Kubernetes answered ' + res.statusCode)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new Error('Kubernetes sent no JSON')); }
      });
    });
    req.on('error', reject);
  });
}

function read(service, namespace, domain) {
  const { name, labels = {}, annotations = {} } = service.metadata || {};
  const { type, clusterIP, ports = [] } = service.spec || {};
  // An ExternalName could send the gateway, and its token, out of the cluster.
  if (typeof name !== 'string' || !DNS.test(name) || type === 'ExternalName' || !clusterIP) return undefined;
  const found = { id: name + '.' + namespace, name, namespace, project: String(labels['app.kubernetes.io/part-of'] || '').slice(0, 63) };
  const port = ports.find(p => p.name === 'http') || ports[0];
  if (!port || !Number.isInteger(port.port)) return Object.assign(found, { problem: 'it has no port' });
  try {
    return Object.assign(found, { url: 'http://' + name + '.' + namespace + '.svc.' + domain + ':' + port.port, resources: readCatalog(annotations[LABEL]) });
  } catch (err) {
    return Object.assign(found, { problem: err.message });
  }
}

export function createDiscovery({ config, environment, log }) {
  /** namespace -> { services, problem }: when a namespace cannot be read, what was found there before stays. */
  const seen = new Map(config.namespaces.map(n => [n, { services: [], problem: 'not looked at yet' }]));
  let lookedAt = null;
  let looking;
  let closed = false;

  async function lookAt(namespace) {
    const before = seen.get(namespace);
    try {
      const services = [];
      let next = '';
      for (let page = 0; page === 0 || next; page++) {
        if (page === MAX_PAGES) throw new Error('it has too many services');
        const selector = encodeURIComponent(LABEL + '=v1,' + ENVIRONMENT + '=' + environment);
        const answer = await kubernetes(config, '/api/v1/namespaces/' + namespace + '/services?limit=100&labelSelector=' + selector + (next ? '&continue=' + encodeURIComponent(next) : ''));
        services.push(...(Array.isArray(answer.items) ? answer.items : []).map(s => read(s, namespace, config.domain)).filter(Boolean));
        next = answer.metadata?.continue || '';
      }
      const names = list => list.map(s => s.name).sort().join(', ');
      if (before.problem || names(before.services) !== names(services)) log.info({ namespace, services: names(services) }, 'services found in the cluster');
      seen.set(namespace, { services });
    } catch (err) {
      if (closed) return;
      if (before.problem !== err.message) log.warn({ namespace, err: err.message }, 'the cluster could not be searched');
      seen.set(namespace, { services: before.services, problem: err.message });
    }
  }

  function look() {
    if (!looking) looking = Promise.all(config.namespaces.map(lookAt)).then(() => { lookedAt = new Date(); }).finally(() => { looking = undefined; });
    return looking;
  }

  // Not awaited: the gateway serves its APIs also when the cluster's API does not answer.
  const first = look();
  const timer = setInterval(look, config.everyMs);
  timer.unref();
  return {
    look,
    first,
    all: () => [...seen.values()].flatMap(n => n.services),
    namespaces: () => [...seen].map(([name, n]) => ({ name, problem: n.problem || null })),
    lookedAt: () => lookedAt,
    close: async () => { closed = true; clearInterval(timer); await looking; },
  };
}
`;
