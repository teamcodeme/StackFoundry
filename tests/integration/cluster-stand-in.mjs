// Answers the one Kubernetes call the managed gateway makes (ADR 0068), with the Services a generated Helm chart would
// create: node cluster-stand-in.mjs <port> <values.yaml> <namespace> [<component>=<port>...]
// It writes token and ca.crt to KUBERNETES_TOKEN_DIR and refuses calls without that token. The real call runs in the kind job.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { parse } from 'yaml';

const [port, values, namespace, ...ports] = process.argv.slice(2);
const folder = process.env.KUBERNETES_TOKEN_DIR;
const token = randomBytes(24).toString('hex');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'token'), token);
writeFileSync(join(folder, 'ca.crt'), '');

const listenOn = new Map(ports.map(p => p.split('=')));
const items = Object.entries(parse(readFileSync(values, 'utf8')).components).filter(([, c]) => c.gatewayCatalog).map(([name, c]) => ({
  metadata: { name, labels: { 'app.kubernetes.io/part-of': namespace }, annotations: { 'stackfoundry.io/gateway-catalog': c.gatewayCatalog } },
  spec: { type: 'ClusterIP', clusterIP: '127.0.0.1', ports: [{ name: 'http', port: Number(listenOn.get(name) ?? c.port) }] },
}));

createServer((req, res) => {
  const known = req.headers.authorization === `Bearer ${token}`;
  const found = req.url.startsWith(`/api/v1/namespaces/${namespace}/services?`);
  res.writeHead(known ? (found ? 200 : 403) : 401, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ metadata: {}, items: known && found ? items : [] }));
}).listen(Number(port), '127.0.0.1', () => console.log(`${items.length} services in ${namespace}`));
