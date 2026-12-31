/**
 * What the previous generation left in .stackfoundry/: the manifest, the snapshots (IR, schema, API contract,
 * security posture, migration history) and the baselines. Everything a plan compares against.
 */
import type { SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import {
  MANIFEST_PATH, baselinePath, isContractSurface, isSecurityPosture, sha256,
  type ContractSurface, type Manifest, type SecurityPosture,
} from '@teamcodeme/stackfoundry-generator-core';
import type { ExistingMigration, MigrationFormat } from '@teamcodeme/stackfoundry-generator-nest';
import { nest } from '@teamcodeme/stackfoundry-templates';
import { UsageError } from '../utils/result.js';
import type { ProjectFs } from '../utils/write-files.js';

export const SNAPSHOT = {
  ir: '.stackfoundry/snapshots/ir.json',
  schema: '.stackfoundry/snapshots/schema.json',
  contract: '.stackfoundry/snapshots/contract.json',
  security: '.stackfoundry/snapshots/security.json',
  migrations: '.stackfoundry/snapshots/migrations.json',
} as const;
export const CHANGELOG_DIR = '.stackfoundry/changelog';
export const BACKUPS_DIR = '.stackfoundry/backups';

export interface MigrationHistory {
  readonly historyVersion: 1;
  readonly migrations: readonly { readonly seq: number; readonly slug: string; readonly file: string; readonly sha256: string }[];
}

export interface PreviousState {
  readonly manifest?: Manifest;
  /** Raw manifest text (part of the plan fingerprint). */
  readonly manifestText?: string;
  readonly ir?: SchemaIR;
  readonly schema?: nest.DbSchema;
  readonly contract?: ContractSurface;
  readonly security?: SecurityPosture;
  readonly migrations: readonly ExistingMigration[];
  /** Problems that block a plan (an applied migration was edited or deleted). */
  readonly errors: readonly string[];
  readBaseline(hash: string): string | undefined;
}

function json<T>(fs: ProjectFs, path: string, check: (v: unknown) => v is T): T | undefined {
  const text = fs.read(path);
  if (text === undefined) return undefined;
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!check(value)) throw new UsageError(`${path} is not a StackFoundry snapshot; restore it from version control (it is part of the project).`);
  return value;
}

const isManifest = (v: unknown): v is Manifest => {
  const m = v as Manifest | undefined;
  return typeof m === 'object' && m !== null && (m.manifestVersion === 1 || m.manifestVersion === 2) && typeof m.files === 'object' && m.files !== null;
};
const isHistory = (v: unknown): v is MigrationHistory => typeof v === 'object' && v !== null && (v as MigrationHistory).historyVersion === 1 && Array.isArray((v as MigrationHistory).migrations);
const isIr = (v: unknown): v is SchemaIR => typeof v === 'object' && v !== null && Array.isArray((v as SchemaIR).entities);

export function readPrevious(fs: ProjectFs, format: MigrationFormat): PreviousState {
  const readBaseline = (hash: string) => (/^[0-9a-f]{64}$/.test(hash) ? fs.read(baselinePath(hash)) : undefined);
  const manifestText = fs.read(MANIFEST_PATH);
  if (manifestText === undefined) return { migrations: [], errors: [], readBaseline };
  let manifest: Manifest;
  try {
    const parsed: unknown = JSON.parse(manifestText);
    if (!isManifest(parsed)) throw new Error('shape');
    manifest = parsed;
  } catch {
    throw new UsageError(`${MANIFEST_PATH} is not a StackFoundry manifest; restore it from version control or delete it to start over.`);
  }
  const errors: string[] = [];
  const migrations: ExistingMigration[] = [];
  const history = json(fs, SNAPSHOT.migrations, isHistory);
  const initial = format.fileName({ seq: 1, slug: 'initial-schema' });
  const first = manifest.files[format.directory + initial];
  // Projects generated before P3 have one initial migration and no history file.
  const recorded = history?.migrations ?? (first ? [{ seq: 1, slug: 'initial-schema', file: initial, sha256: first.sha256 }] : []);
  if (recorded.some(r => r.file !== format.fileName(r))) {
    throw new UsageError('This project was generated with another backend language. Its migrations are part of its history, so generate the new backend into an empty folder and move your data to it.');
  }
  for (const r of recorded) {
    const path = format.directory + r.file;
    const content = fs.read(path);
    if (content === undefined) errors.push(`${path}: applied migrations are immutable but this one was deleted; restore it from version control`);
    else if (sha256(content) !== r.sha256) errors.push(`${path}: applied migrations are immutable but this one was edited; restore it from version control and put the change in the model (a new migration is planned for it)`);
    // Kept in the history either way (the numbering must not shift); the errors above block the plan.
    migrations.push({ seq: r.seq, slug: r.slug, content: content ?? '' });
  }
  const schema = json(fs, SNAPSHOT.schema, nest.isDbSchema);
  const ir = json(fs, SNAPSHOT.ir, isIr);
  if (!schema && !ir && migrations.length) errors.push(`${SNAPSHOT.schema} and ${SNAPSHOT.ir} are missing: the previous schema is unknown, so no migration can be planned; restore them from version control`);
  return {
    manifest, manifestText, migrations, errors, readBaseline,
    ...(ir ? { ir } : {}),
    ...(schema ? { schema } : {}),
    ...(json(fs, SNAPSHOT.contract, isContractSurface) ? { contract: json(fs, SNAPSHOT.contract, isContractSurface)! } : {}),
    ...(json(fs, SNAPSHOT.security, isSecurityPosture) ? { security: json(fs, SNAPSHOT.security, isSecurityPosture)! } : {}),
  };
}
