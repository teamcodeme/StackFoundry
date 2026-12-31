/**
 * The regeneration pipeline (P3). `generate`, `plan` and `apply` all run it: a first generation is a plan against
 * an empty project. It is pure apart from reading the project: nothing is written here.
 *
 * A plan holds the file writes (with 3-way merges), the database migration planned from the schema diff, the
 * security diff and the API contract diff, and what blocks it: conflicts, errors, unapproved destructive or
 * breaking changes, and security weakenings the config does not accept.
 */
import { canonicalize, type ProjectConfig, type SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import {
  PROJECT_LAYOUT_VERSION, diffContract, diffSecurity, planWrites, sha256,
  type ContractChange, type GeneratedFile, type Renames, type SecurityChange, type WritePlan,
} from '@teamcodeme/stackfoundry-generator-core';
import { generateWith, type MigrationPlan } from '@teamcodeme/stackfoundry-generator-nest';
import { renderAngularApp } from '@teamcodeme/stackfoundry-generator-angular';
import { renderNextApp, renderReactApp } from '@teamcodeme/stackfoundry-generator-react';
import { nest } from '@teamcodeme/stackfoundry-templates';
import { UsageError } from '../utils/result.js';
import type { ProjectFs } from '../utils/write-files.js';
import { backendOf } from './backend.js';
import { SNAPSHOT, readPrevious, type MigrationHistory } from './state.js';

export const CONFIG_IN_PROJECT = 'config/stackfoundry.config.yaml';

/** Something that needs an explicit `--approve` (by id, by kind, or by category) before it is applied. */
export interface Approval {
  readonly id: string;
  readonly kind: string;
  readonly category: 'destructive' | 'breaking-api' | 'layout-move' | 'access';
  readonly message: string;
  readonly approved: boolean;
}

export interface RegenerationPlan {
  readonly writes: WritePlan;
  readonly migration: MigrationPlan;
  readonly security: readonly SecurityChange[];
  /** true when the config accepts reduced security (`security.acceptReducedSecurity: true`). */
  readonly securityAccepted: boolean;
  readonly contract: readonly ContractChange[];
  readonly approvals: readonly Approval[];
  /** Approvals given that match nothing in this plan. */
  readonly unusedApprovals: readonly string[];
  /** Problems no flag can approve away (besides conflicts, which --force resolves). */
  readonly errors: readonly string[];
  readonly hints: readonly string[];
  readonly firstGeneration: boolean;
  /** Hash of everything the plan decided: `apply --plan` refuses a plan whose project or inputs changed since. */
  readonly fingerprint: string;
  readonly manifestText: string;
  readonly manifestChanged: boolean;
  /** Microservice mode: the service's GitHub workflows, moved to the repository root by the topology plan. */
  readonly workflows: readonly GeneratedFile[];
}

export interface PlanInput {
  readonly ir: SchemaIR;
  readonly config: ProjectConfig;
  readonly configText: string;
  readonly fs: ProjectFs;
  readonly version: string;
  /** Set when this project is one service of a gateway topology (P5, ADR 0028). */
  readonly topology?: nest.TopologyModel | undefined;
  readonly force: boolean;
  /** stackfoundry reset: paths to put back as generated (see PlanOptions.reset). */
  readonly reset?: readonly string[] | undefined;
  readonly renames: readonly string[];
  readonly approve: readonly string[];
}

/** `--rename Old=New` (entity) and `--rename Entity.old=new` (field or relation; Entity is the new name). */
export function parseRenames(values: readonly string[]): { schema: nest.SchemaRenames; contract: Renames } {
  const tables: Record<string, string> = {};
  const columns: Record<string, Record<string, string>> = {};
  for (const v of values) {
    const m = /^([A-Za-z][A-Za-z0-9_]*)(?:\.([A-Za-z][A-Za-z0-9_]*))?=([A-Za-z][A-Za-z0-9_]*)$/.exec(v);
    if (!m) throw new UsageError(`--rename must look like Old=New (entity) or Entity.old=new (field or relation), not '${v}'.`);
    const [, a, b, to] = m;
    if (b) (columns[a!] ??= {})[b] = to!;
    else tables[a!] = to!;
  }
  return { schema: { tables, columns }, contract: { entities: tables, fields: columns } };
}

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

export function planRegeneration(input: PlanInput): RegenerationPlan {
  const { fs, config } = input;
  if (config.gateway.management && !input.topology) throw new GenerationError(['gateway.management (ADR 0059) manages the gateway of a topology; declare the services with application blocks, or remove it']);
  if (config.gateway.discoverableBy.length && !input.topology) throw new GenerationError(['gateway.discoverableBy (ADR 0068) offers the services of a topology to another gateway; declare the services with application blocks, or remove it']);
  const backend = backendOf(config);
  const previous = readPrevious(fs, backend.migrations);
  const renames = parseRenames(input.renames);
  const generated = generateWith(backend, input.ir, config, {
    generatorVersion: input.version,
    previous: previous.manifest ? { schema: previous.schema, ir: previous.ir, migrations: previous.migrations } : undefined,
    renames: renames.schema,
    ...(input.topology ? { topology: input.topology } : {}),
  });
  if (!generated.ok) throw new GenerationError(generated.errors);
  const irJson = json(canonicalize(input.ir));
  const immutable = generated.files.filter(f => f.immutable && f.path.startsWith(backend.migrations.directory));
  const history: MigrationHistory = {
    historyVersion: 1,
    migrations: generated.migrations.records.map(r => {
      const file = backend.migrations.fileName(r);
      return { seq: r.seq, slug: r.slug, file, sha256: sha256(immutable.find(f => f.path === backend.migrations.directory + file)!.content) };
    }),
  };
  // Full-stack mode: the web app is rendered from the same model, so API, contracts and UI always agree.
  const framework = generated.model.frontend?.framework;
  const web = framework === 'angular' ? renderAngularApp(generated.model) : framework === 'react' ? renderReactApp(generated.model) : framework === 'nextjs' ? renderNextApp(generated.model) : [];
  // GitHub reads workflows only at the repository root: a service's workflows move there (topology plan).
  const workflows = input.topology ? generated.files.filter(f => f.path.startsWith('.github/')) : [];
  const files: GeneratedFile[] = [
    ...generated.files.filter(f => !workflows.includes(f)),
    ...web,
    { path: CONFIG_IN_PROJECT, ownership: 'custom', content: input.configText },
    { path: SNAPSHOT.ir, ownership: 'state', content: irJson },
    { path: SNAPSHOT.schema, ownership: 'state', content: json(generated.snapshots.schema) },
    { path: SNAPSHOT.contract, ownership: 'state', content: json(generated.snapshots.contract) },
    { path: SNAPSHOT.security, ownership: 'state', content: json(generated.snapshots.security) },
    { path: SNAPSHOT.migrations, ownership: 'state', content: json(history) },
  ];
  const writes = planWrites(files, p => fs.read(p), previous.manifest, {
    layoutVersion: PROJECT_LAYOUT_VERSION,
    generator: { name: 'stackfoundry', version: input.version },
    inputs: { irSha256: sha256(irJson), configSha256: sha256(input.configText) },
  }, { force: input.force, readBaseline: previous.readBaseline, ...(input.reset?.length ? { reset: input.reset } : {}) });

  const security = diffSecurity(previous.security, generated.snapshots.security);
  const securityAccepted = config.security.acceptReducedSecurity;
  const contract = diffContract(previous.contract, generated.snapshots.contract, renames.contract);

  const given = new Set(input.approve);
  const used = new Set<string>();
  const approvals: Approval[] = [];
  const need = (a: Omit<Approval, 'approved'>) => {
    const match = [a.id, a.kind, a.category].find(x => given.has(x));
    if (match) used.add(match);
    approvals.push({ ...a, approved: match !== undefined });
  };
  for (const s of generated.migrations.steps.filter(x => x.safety === 'destructive')) need({ id: s.id, kind: s.kind, category: 'destructive', message: s.summary });
  for (const c of contract.filter(x => x.breaking)) need({ id: c.id, kind: 'breaking-api', category: 'breaking-api', message: c.message });
  if (previous.manifest && previous.manifest.layoutVersion !== PROJECT_LAYOUT_VERSION) {
    need({ id: `layout-move:${previous.manifest.layoutVersion}`, kind: 'layout-move', category: 'layout-move', message: `project layout moves from ${previous.manifest.layoutVersion} to ${PROJECT_LAYOUT_VERSION}; review the file moves in this plan` });
  }

  // Wider access (ADR 0021) is a reviewed decision: it needs --approve access (or the change's own id).
  for (const s of security.filter(x => x.effect === 'weaker' && x.approval)) need({ id: s.approval!, kind: 'access-widened', category: 'access', message: `${s.setting}: ${JSON.stringify(s.from)} -> ${JSON.stringify(s.to)}` });
  const errors = [...previous.errors, ...generated.migrations.errors];
  const weaker = security.filter(s => s.effect === 'weaker' && !s.approval);
  if (weaker.length && !securityAccepted) {
    errors.push(`this change weakens security (${weaker.map(s => s.setting).join(', ')}); StackFoundry never lowers a security setting silently: revert it, or accept it explicitly with security.acceptReducedSecurity: true in the config`);
  }
  const manifestText = json(writes.manifest);
  const fingerprint = sha256(JSON.stringify({
    manifest: previous.manifestText ?? null,
    inputs: writes.manifest.inputs,
    renames: [...input.renames].sort(),
    writes: writes.writes.map(w => [w.path, w.action, w.content === undefined ? null : sha256(w.content), w.overwritten === undefined ? null : sha256(w.overwritten)]),
    approvalsNeeded: approvals.map(a => a.id),
    security,
  }));
  return {
    writes, migration: generated.migrations, security, securityAccepted, contract, approvals,
    unusedApprovals: [...given].filter(x => !used.has(x)).sort(),
    errors, hints: generated.migrations.hints,
    firstGeneration: previous.manifest === undefined,
    fingerprint, manifestText,
    manifestChanged: previous.manifestText !== manifestText,
    workflows,
  };
}

export class GenerationError extends Error {
  constructor(readonly errors: readonly string[]) { super(errors.join('\n')); }
}

export const pendingApprovals = (p: RegenerationPlan) => p.approvals.filter(a => !a.approved);
/** Nothing may be written: conflicts, errors or approvals still missing. */
export const isBlocked = (p: RegenerationPlan) => p.writes.conflicts.length > 0 || p.errors.length > 0 || pendingApprovals(p).length > 0;
