/**
 * Gateway topologies (P5, ADR 0028). When the schema declares gateway/microservice application blocks (ADR 0027),
 * every service is generated as a complete StackFoundry project in `services/<service>/` (its own plan, manifest,
 * migrations, security baseline and DR), and the project root holds the gateway, the edge network, the topology
 * script, the routing document and the CI workflows. One `plan`/`apply` covers all of it.
 */
import { join } from 'node:path';
import { canonicalize, type Application, type Entity, type FieldType, type ProjectConfig, type SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import { PROJECT_LAYOUT_VERSION, planWrites, sha256, type GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { CATALOG, KUBERNETES_IN_CONFIG, buildModel } from '@teamcodeme/stackfoundry-generator-nest';
import { composer as cmp, gateway as gw, kubernetes as k8s, nest } from '@teamcodeme/stackfoundry-templates';
import { COMPOSER, composerReads, gatewayCatalog, loadCompositions, managedEntity } from './compositions.js';
import { ProjectFs } from '../utils/write-files.js';
import { CONFIG_IN_PROJECT, GenerationError, planRegeneration, type PlanInput, type RegenerationPlan } from './pipeline.js';
import { backendOf } from './backend.js';
import { SNAPSHOT, readPrevious } from './state.js';

// Same pins as the NestJS services (one dependency catalog).
const COMPOSER_VERSIONS = { fastify: CATALOG['fastify']!, jose: CATALOG['jose']! };
const STORE_VERSIONS = { pg: CATALOG['pg']! };

/** apps/composer/: the composition gateway (ADR 0046 build 3). */
function composerFiles(c: cmp.ComposerModel): GeneratedFile[] {
  const at = (path: string, content: string): GeneratedFile => ({ path: `apps/composer/${path}`, ownership: 'generated', content });
  const management = c.catalog !== undefined;
  return [
    at('package.json', cmp.composerPackage(c.project, { ...COMPOSER_VERSIONS, ...(management ? STORE_VERSIONS : {}) })),
    at('Dockerfile.generated', cmp.composerDockerfile(management)),
    at('src/compositions.generated.json', json({ compositions: c.compositions })),
    at('src/engine.generated.mjs', cmp.composerEngine()),
    at('src/server.generated.mjs', cmp.composerServer(c.authMode, management)),
    at('src/config.generated.mjs', cmp.composerConfig(c.services, c.project, c.authMode, management)),
    at('src/main.generated.mjs', cmp.composerMain()),
    at('tests/compositions.test.generated.mjs', cmp.composerTest(JSON.stringify(c.compositions), management)),
    at('README.generated.md', cmp.composerReadme(c.compositions.map(x => ({ name: x.name, path: x.path.replace(/:([A-Za-z0-9]+)/g, '{$1}'), role: x.role, steps: x.steps.length })), management)),
    ...(c.catalog ? [
      at('src/catalog.generated.json', json(c.catalog)),
      ...cmp.managementModules().map(f => at(f.path, f.content)),
      ...cmp.consoleFiles(c.project).map(f => at(f.path, f.content)),
      at('tests/management.test.generated.mjs', cmp.managementTest()),
    ] : []),
  ];
}

/** The gateway store (ADR 0059): the role it runs with, and its backups, restore, drill and runbook. */
function storeFiles(project: string, dr: nest.DisasterRecoveryModel): GeneratedFile[] {
  return [
    { path: 'infrastructure/docker/composer-db-init.generated.sh', ownership: 'generated', content: nest.postgresInit(), executable: true },
    ...cmp.storeRecoveryFiles(project, dr).map(f => ({ ...f, ownership: 'generated' as const })),
  ];
}

export interface ServicePart {
  readonly name: string;
  /** Relative to the project root, e.g. services/store. */
  readonly where: string;
  readonly fs: ProjectFs;
  readonly plan: RegenerationPlan;
}

export interface TopologyPlan {
  readonly root: RegenerationPlan;
  readonly services: readonly ServicePart[];
}

/** The role a service account needs to read an entity of another service (ADR 0046). */
export const serviceReadRole = (kebab: string): string => `service:${kebab}:read`;

/** The applications that become services: every microservice, and the gateway when it owns entities. */
export function topologyServices(ir: SchemaIR): { gateway: Application; services: Application[] } | undefined {
  // `microservice A with store` without application blocks: one microservice per named service.
  const named = [...new Set(ir.entities.map(e => e.service).filter((s): s is string => s !== undefined))].sort();
  const apps: readonly Application[] = ir.applications?.length
    ? ir.applications
    : named.map(name => ({ name, type: 'microservice' as const, entities: ir.entities.filter(e => e.service === name).map(e => e.name), config: {} }));
  const gateway = apps.find(a => a.type === 'gateway');
  if (!apps.some(a => a.type === 'microservice') && !gateway) return undefined;
  const owners = new Set(ir.entities.map(e => e.service).filter((s): s is string => s !== undefined));
  const services = apps.filter(a => a.type === 'microservice' || (a.type === 'gateway' && owners.has(a.name)));
  // A topology without a gateway block still gets one, named after the project (see planTopology).
  return { gateway: gateway ?? { name: '', type: 'gateway', entities: [], config: {} }, services };
}

function enumsOf(t: FieldType, out: Set<string>) {
  if (t.kind === 'enum') out.add(t.enum);
  else if (t.kind === 'list') enumsOf(t.element, out);
  else if (t.kind === 'object') for (const f of t.fields) enumsOf(f.type, out);
}

/**
 * References to entities of other services (ADR 0035): the one-way ManyToOne/OneToOne relationships the compiler let
 * cross services. The owning entity stores the id (`<field>Id`, a uuid with no foreign key) and checks it against
 * the other service's API.
 */
export interface CrossReference {
  readonly entity: string;
  /** Request/response property and IR field: `productId`. */
  readonly property: string;
  readonly target: string;
  readonly targetService: string;
  readonly required: boolean;
}

export function crossReferences(ir: SchemaIR, service: string): CrossReference[] {
  const svc = (name: string) => ir.entities.find(e => e.name === name)?.service;
  const out: CrossReference[] = [];
  for (const r of ir.relationships) {
    if (r.kind !== 'ManyToOne' && r.kind !== 'OneToOne') continue;
    const from = svc(r.from.entity);
    const to = svc(r.to.entity);
    if (from !== service || to === undefined || to === service) continue;
    const field = r.from.field ?? r.to.entity.charAt(0).toLowerCase() + r.to.entity.slice(1);
    out.push({ entity: r.from.entity, property: field + 'Id', target: r.to.entity, targetService: to, required: r.from.required });
  }
  return out.sort((a, b) => (a.entity + a.property < b.entity + b.property ? -1 : 1));
}

/** The part of the IR one service owns: its entities, the enums they use and the relationships between them. */
export function serviceIr(ir: SchemaIR, service: string): SchemaIR {
  const refs = crossReferences(ir, service);
  const entities: Entity[] = ir.entities.filter(e => e.service === service).map(({ service: _s, ...e }) => {
    const own = refs.filter(r => r.entity === e.name);
    if (!own.length) return e;
    // A reference to another service is stored as a plain uuid field; the generated service checks it remotely.
    return { ...e, fields: [...e.fields, ...own.map(r => ({
      name: r.property, type: { kind: 'scalar' as const, scalar: 'uuid' as const }, required: r.required, unique: false, version: false, constraints: {},
      doc: `Id of a ${r.target} in the ${r.targetService} service (checked through its API on every write).`,
    }))] };
  });
  const names = new Set(entities.map(e => e.name));
  const used = new Set<string>();
  for (const e of entities) for (const f of e.fields) enumsOf(f.type, used);
  return {
    irVersion: 1,
    sources: ir.sources,
    enums: ir.enums.filter(en => used.has(en.name)),
    entities,
    relationships: ir.relationships.filter(r => names.has(r.from.entity) && names.has(r.to.entity)),
  };
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
const RESERVED_RESOURCES = new Set(['services', 'health', 'admin', 'docs', 'account', 'platform', 'compose']);

const MAX_CATALOG_BYTES = 200_000;

export function planTopology(input: PlanInput & { readonly outDir: string }): TopologyPlan {
  const topo = topologyServices(input.ir)!;
  const { config } = input;
  const errors: string[] = [];
  if (config.mode !== 'api') errors.push('a gateway topology is API-only for now (mode: api); a web frontend in front of the gateway comes later in Phase 5');
  if (config.auth.mode !== 'keycloak' && config.auth.mode !== 'oidc') errors.push(`a gateway topology needs auth.mode keycloak or oidc (one identity provider for every service); '${config.auth.mode}' would share a signing secret between services`);
  if (config.tenancy.mode !== 'single') errors.push(`a gateway topology supports tenancy.mode single for now; '${config.tenancy.mode}' across services comes with federation later in Phase 5`);
  if (config.integrations.apiManager) errors.push('integrations.apiManager (ADR 0057) publishes one API; a gateway topology already has its own gateway');
  if (config.mobile) errors.push('mobile (ADR 0056) adds app origins to one API; a gateway topology sets CORS at the gateway, which does not support it yet');
  if (config.offline) errors.push('offline (ADR 0077) adds GET /api/sync to one API; a gateway topology does not route it yet');
  if (config.ai) errors.push('ai (ADR 0076) adds POST /api/ask to one API; a gateway topology does not route it yet');
  if (config.deployment.serverless) errors.push('deployment.serverless (ADR 0054) deploys one API; a gateway topology runs on Docker Compose or Kubernetes');
  if (!topo.services.length) errors.push('the topology has no service that owns entities');
  if (errors.length) throw new GenerationError(errors);

  const project = config.project.name;
  const gatewayName = topo.gateway.name || project;
  const edgeNetwork = `${project}-edge`;
  const services: ServicePart[] = [];
  const routes: gw.GatewayServiceModel[] = [];
  const seen = new Map<string, string>();
  const unused: Set<string>[] = [];
  const models: NonNullable<ReturnType<typeof buildModel>['model']>[] = [];
  // First every service's model (resource paths), then the plans: a service's references name other services' paths.
  // Service accounts (ADR 0046 build 2): a service that references another one's entities gets a role per entity,
  // service:<entity>:read, which the owning service accepts for reads (and across row owners). Nothing else.
  const readers = new Map<string, Set<string>>();
  for (const app of topo.services) {
    for (const r of crossReferences(input.ir, app.name)) {
      const set = readers.get(r.target) ?? new Set<string>();
      set.add(app.name.toLowerCase());
      readers.set(r.target, set);
    }
  }
  // The composer's own account reads what its as: service steps and open APIs call (build 4).
  const composerReading = composerReads(input.fs);
  // The managed gateway (ADR 0059) may also read every entity its catalog offers.
  const managed = config.gateway.management ? { exclude: config.gateway.exclude } : undefined;
  for (const e of config.gateway.exclude) if (!input.ir.entities.some(x => x.name === e)) errors.push(`gateway.exclude: there is no entity ${e}`);
  // A gateway of another project may find these services (ADR 0068): they accept the same read roles.
  const offered = config.gateway.discoverableBy.length > 0;
  const build = (ir: SchemaIR, svcConfig: ProjectConfig, name: string) => {
    const built = buildModel(ir, svcConfig, { generatorVersion: input.version });
    if (!built.model) throw new GenerationError(built.errors.map(e => `services/${name}: ${e}`));
    return built.model;
  };
  const prepared = topo.services.map((app, i) => {
    const name = app.name.toLowerCase();
    const port = app.port ?? 8081 + i;
    const ir = serviceIr(input.ir, app.name);
    const own = new Set(ir.entities.map(e => e.name));
    // Access policies (ADR 0021) go to the service that owns each entity.
    const policies = Object.fromEntries(Object.entries(config.security.policies ?? {}).filter(([entity]) => own.has(entity)));
    let svcConfig: ProjectConfig = { ...config, project: { ...config.project, name }, security: { ...config.security, policies } };
    let model = build(ir, svcConfig, name);
    const serviceRoles: { entity: string; role: string; services: string[] }[] = [];
    const extended = { ...policies };
    for (const e of model.entities) {
      const callers = new Set(readers.get(e.name) ?? []);
      if (composerReading.some(r => r.service === name && r.resource === e.resource) || (managed && managedEntity(e, managed.exclude))) callers.add(COMPOSER);
      if ((!callers.size && !(offered && managedEntity(e, config.gateway.exclude))) || !e.actions.includes('read') || e.publicActions.includes('read')) continue;
      const role = serviceReadRole(e.kebab);
      serviceRoles.push({ entity: e.name, role, services: [...callers].sort() });
      const current = extended[e.name] ?? {};
      extended[e.name] = {
        ...current,
        read: [...new Set([...(e.policy.roles['read'] ?? []), role])].sort(),
        ...(e.policy.rows === 'owner' ? { rowsBypass: [...new Set([...e.policy.rowsBypass, role])].sort() } : {}),
      };
    }
    if (serviceRoles.length) {
      svcConfig = { ...svcConfig, security: { ...svcConfig.security, policies: extended } };
      model = build(ir, svcConfig, name);
    }
    return { app, name, port, ir, svcConfig, model, serviceRoles };
  });
  const resourceOf = new Map(prepared.flatMap(p => p.model.entities.map(e => [e.name, e.resource] as const)));
  for (const { app, name, port, ir, svcConfig, model: built } of prepared) {
    const resources = built.entities.map(e => e.resource);
    for (const r of resources) {
      if (RESERVED_RESOURCES.has(r) || (managed && r === 'gateway')) errors.push(`services/${name}: the resource path /api/${r} is reserved by the gateway; rename the entity or give it another table name`);
      const other = seen.get(r);
      if (other) errors.push(`/api/${r} would be served by both ${other} and ${name}`);
      seen.set(r, name);
    }
    const references = crossReferences(input.ir, app.name).map(r => {
      const own = input.ir.entities.find(e => e.name === r.entity)!;
      if (own.fields.some(f => f.name === r.property)) errors.push(`services/${name}: ${r.entity}.${r.property} is both a field and the reference to ${r.target}; rename one of them`);
      // With api.grpc every service serves its read API over gRPC too (ADR 0046): the check uses Get<Target> there.
      const targetModel = prepared.find(p => p.name === r.targetService.toLowerCase())?.model;
      const rpc = config.api.grpc && targetModel ? { package: nest.grpcPackage(targetModel), service: nest.grpcService(targetModel), method: `Get${r.target}` } : undefined;
      return { entity: r.entity, property: r.property, target: r.target, service: r.targetService.toLowerCase(), resource: resourceOf.get(r.target)!, required: r.required, ...(rpc ? { rpc } : {}) };
    });
    const where = `services/${name}`;
    const fs = new ProjectFs(join(input.outDir, where));
    const configText = `# Service '${name}' of the ${project} gateway topology: regenerated from the project root config.\n${input.configText}`;
    const topology = { service: name, gateway: gatewayName, project, edgeNetwork, port, references };
    models.push({ ...built, topology });
    const own = `services/${name}/`;
    const reset = (input.reset ?? []).filter(r => r.startsWith(own) || own.startsWith(r)).map(r => (r.startsWith(own) ? r.slice(own.length) || '' : ''));
    const plan = planRegeneration({ ...input, ir, config: svcConfig, configText, fs, topology, reset: reset.includes('') ? [''] : reset });
    services.push({ name, where, fs, plan: { ...plan, unusedApprovals: [] } });
    unused.push(new Set(plan.unusedApprovals));
    routes.push({ name, port, resources });
  }
  const kubernetes = config.deployment.kubernetes;
  if ((input.ir.deployments ?? []).some(d => d.type === 'kubernetes') && !kubernetes) errors.push(KUBERNETES_IN_CONFIG);
  // Kubernetes names (Services, labels, Secrets) are DNS labels: <service>-api must be one.
  if (kubernetes) for (const s of services) if (!/^[a-z]([a-z0-9-]{0,45}[a-z0-9])?$/.test(s.name)) errors.push(`services/${s.name}: on Kubernetes a service name must be lower-case letters, digits and '-' (it names the Service ${s.name}-api)`);
  // What the services offer to gateways of other projects: an annotation, which Kubernetes limits to 256 KiB for all of them.
  const offers = offered ? Object.entries(gatewayCatalog(models.map(m => ({ name: m.topology!.service, model: m })), config.gateway.exclude).services).map(([name, resources]) => ({
    name,
    catalog: JSON.stringify(resources),
    roles: prepared.find(p => p.name === name)!.serviceRoles.filter(r => Object.values(resources).some(x => x.entity === r.entity)).map(r => r.role).sort(),
  })) : [];
  for (const o of offers) if (Buffer.byteLength(o.catalog) > MAX_CATALOG_BYTES) errors.push(`services/${o.name}: it offers too much for discovery (${Buffer.byteLength(o.catalog)} of ${MAX_CATALOG_BYTES} bytes); leave entities out with gateway.exclude`);
  // Composed APIs (ADR 0046 build 3): checked against the services' models before anything is written.
  const composed = loadCompositions(input.fs, models.map(m => ({ name: m.topology!.service, model: m })), config.auth.mode, errors, managed);
  if (errors.length) throw new GenerationError(errors);

  // Keycloak (ADR 0046 build 2): the realm import with audience clients, service accounts and every policy role.
  const policyRoles = (m: (typeof prepared)[number]['model']) => [...new Set(m.entities.flatMap(e => [
    ...Object.values(e.policy.roles).flat(), ...e.policy.rowsBypass,
    ...e.fields.flatMap(f => [...(f.access?.read ?? []), ...(f.access?.write ?? [])]),
  ]))].sort();
  const realm: gw.RealmModel | undefined = config.auth.mode === 'keycloak' ? {
    realm: project,
    ownAccount: nest.stackOf(prepared[0]!.model).ownAccount,
    services: prepared.map(p => ({
      name: p.name,
      roles: policyRoles(p.model),
      calls: [...new Set(crossReferences(input.ir, p.app.name).map(r => r.targetService.toLowerCase()))].sort().map(service => ({
        service,
        roles: prepared.find(t => t.name === service)!.serviceRoles.filter(x => x.services.includes(p.name)).map(x => x.role),
      })).filter(c => c.roles.length > 0),
    })),
    ...(composed ? { composer: {
      roles: composed.compositions.filter(c => c.exposure !== 'open').map(c => c.role),
      // The composer's own account: only the read roles its service steps need, the audience of each service it calls.
      account: prepared.flatMap(p => p.serviceRoles.filter(x => x.services.includes(COMPOSER)).map(x => ({ service: p.name, role: x.role }))),
      clients: [...new Set(composed.compositions.flatMap(c => c.clients))].sort().map(clientId => ({
        clientId, roles: composed.compositions.filter(c => c.clients.includes(clientId)).map(c => c.role).sort(),
      })),
      management: managed !== undefined,
      discovery: config.gateway.discover.length > 0,
    } } : {}),
  } : undefined;
  const rateLimitPerMinute = config.security.level === 'high' ? 300 : 600;
  const model: gw.GatewayModel = {
    name: project,
    title: project.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(''),
    edgeNetwork,
    authMode: config.auth.mode,
    rateLimitPerMinute,
    bodyLimitBytes: 1_048_576,
    services: routes,
    ...(realm ? { realm } : {}),
    ...(composed ? { composer: {
      services: composed.services,
      routes: composed.compositions.map(c => ({ name: c.name, path: cmp.routePrefix(c) + c.path.replace(/:[A-Za-z0-9]+/g, gw.SAMPLE_ID), open: c.exposure === 'open' })),
      // Open APIs made at runtime have their own limits too; the edge allows them what it allows every client.
      openRateLimitPerMinute: Math.max(managed ? rateLimitPerMinute : 1, ...composed.compositions.filter(c => c.exposure === 'open').map(c => c.rateLimitPerMinute)),
      management: managed !== undefined,
      discover: config.gateway.discover,
    } } : {}),
    ...(offered ? { offers: { to: config.gateway.discoverableBy, catalogs: Object.fromEntries(offers.map(o => [o.name, o.catalog])) } } : {}),
  };
  const workflows = services.flatMap(s => s.plan.workflows.map(f => ({
    ...f, path: `.github/workflows/${s.name}-${f.path.slice('.github/workflows/'.length)}`, content: gw.serviceWorkflow(f.content, s.name),
  })));
  const irJson = json(canonicalize(input.ir));
  const files: GeneratedFile[] = [
    { path: 'apps/gateway/Dockerfile.generated', ownership: 'generated', content: gw.gatewayDockerfile(model) },
    { path: 'apps/gateway/nginx/gateway.generated.conf.template', ownership: 'generated', content: gw.gatewayNginxTemplate(model) },
    { path: 'apps/gateway/nginx/security-headers.generated.conf', ownership: 'generated', content: gw.gatewaySecurityHeaders() },
    { path: 'apps/gateway/nginx/proxy.generated.conf', ownership: 'generated', content: gw.gatewayProxyConf() },
    { path: 'infrastructure/docker/compose.generated.yaml', ownership: 'generated', content: gw.gatewayCompose(model) },
    { path: 'infrastructure/docker/topology.generated.sh', ownership: 'generated', content: gw.topologyScript(model), executable: true },
    { path: 'tests/generated/gateway/smoke.generated.sh', ownership: 'generated', content: gw.gatewaySmokeTest(model), executable: true },
    { path: 'tests/generated/gateway/partial-failure.generated.sh', ownership: 'generated', content: gw.gatewayPartialFailureTest(model), executable: true },
    ...(realm ? [{ path: 'infrastructure/keycloak/realm.generated.json', ownership: 'generated' as const, content: gw.realmImport(realm) }] : []),
    ...(offers.length ? [{ path: 'infrastructure/keycloak/allow-gateway.generated.sh', ownership: 'generated' as const, content: gw.allowGatewayScript(project, offers), executable: true }] : []),
    ...(composed ? composerFiles(composed) : []),
    ...(composed && managed ? storeFiles(project, prepared[0]!.model.dr) : []),
    ...(composed ? [
      { path: '.env.example', ownership: 'generated' as const, content: gw.composerEnvExample(model) },
      // Shared (three-way merged): the root .env holds the composer's client secret and must never be committed.
      { path: '.gitignore', ownership: 'shared' as const, content: '.env\nnode_modules/\n' },
    ] : []),
    { path: 'docs/topology.generated.md', ownership: 'generated', content: gw.topologyDoc(model) },
    { path: '.github/workflows/gateway.generated.yml', ownership: 'generated', content: gw.gatewayWorkflow(model) },
    ...workflows,
    // Kubernetes (ADR 0029): one chart for the gateway and every service, at the project root.
    ...(kubernetes
      ? k8s.kubernetesFiles(k8s.kubernetesForTopology(model, models)).map(f => ({ path: f.path, ownership: 'generated' as const, content: f.content, ...(f.executable ? { executable: true } : {}) }))
      : []),
    { path: CONFIG_IN_PROJECT, ownership: 'custom', content: input.configText },
    { path: SNAPSHOT.ir, ownership: 'state', content: irJson },
  ];
  const previous = readPrevious(input.fs, backendOf(input.config).migrations);
  const writes = planWrites(files, p => input.fs.read(p), previous.manifest, {
    layoutVersion: PROJECT_LAYOUT_VERSION,
    generator: { name: 'stackfoundry', version: input.version },
    inputs: { irSha256: sha256(irJson), configSha256: sha256(input.configText) },
  }, { force: input.force, readBaseline: previous.readBaseline, ...(input.reset?.length ? { reset: input.reset.filter(r => !r.startsWith('services/')) } : {}) });
  const manifestText = json(writes.manifest);
  const fingerprint = sha256(JSON.stringify({
    manifest: previous.manifestText ?? null,
    inputs: writes.manifest.inputs,
    writes: writes.writes.map(w => [w.path, w.action, w.content === undefined ? null : sha256(w.content), w.overwritten === undefined ? null : sha256(w.overwritten)]),
    services: services.map(s => [s.name, s.plan.fingerprint]),
  }));
  const root: RegenerationPlan = {
    writes,
    migration: { steps: [], errors: [], hints: [], records: [] },
    security: [], securityAccepted: config.security.acceptReducedSecurity, contract: [], approvals: [],
    // An --approve is unused only if no service used it.
    unusedApprovals: [...new Set(input.approve)].filter(a => unused.every(u => u.has(a))).sort(),
    errors: previous.errors, hints: [],
    firstGeneration: previous.manifest === undefined,
    fingerprint, manifestText, manifestChanged: previous.manifestText !== manifestText,
    workflows: [],
  };
  return { root, services };
}
