/**
 * Which migration files a generation writes. A new project gets 0001-initial-schema (the diff from an empty schema).
 * Later generations keep every earlier migration byte for byte and, when the schema changed, add one migration with
 * the planned steps. The previous schema comes from .stackfoundry/snapshots/schema.json.
 */
import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';
import { nest } from '@teamcodeme/stackfoundry-templates';
import type { MigrationFormat } from '../backend.js';

export interface ExistingMigration {
  readonly seq: number;
  readonly slug: string;
  /** The file as it was generated (the CLI checks it against the manifest before passing it). */
  readonly content: string;
}

export interface MigrationInput {
  /** Schema of the previous generation; undefined for a new project. */
  readonly previousSchema?: nest.DbSchema | undefined;
  readonly existing: readonly ExistingMigration[];
  readonly renames?: nest.SchemaRenames | undefined;
}

export interface MigrationPlan {
  /** The new migration, if the schema changed. */
  readonly added?: { readonly seq: number; readonly slug: string; readonly path: string } | undefined;
  readonly steps: readonly nest.MigrationStep[];
  readonly errors: readonly string[];
  readonly hints: readonly string[];
  readonly records: readonly nest.MigrationRecord[];
  /** Entities left out because they are marked @Delete. */
  readonly markedForDeletion?: readonly string[];
}

export function planMigrations(format: MigrationFormat, schema: nest.DbSchema, input: MigrationInput): { plan: MigrationPlan; files: GeneratedFile[] } {
  const files: GeneratedFile[] = [];
  const existing = [...input.existing].sort((a, b) => a.seq - b.seq);
  existing.forEach((x, i) => { if (x.seq !== i + 1) throw new Error(`migration history has a gap before ${x.seq}`); });
  for (const x of existing) files.push({ path: format.directory + format.fileName(x), ownership: 'generated', content: x.content, immutable: true });
  const records: nest.MigrationRecord[] = existing.map(x => ({ seq: x.seq, slug: x.slug }));
  const before = input.previousSchema ?? { ...nest.EMPTY_SCHEMA, tenancy: schema.tenancy };
  if (!input.previousSchema && existing.length) throw new Error('migrations exist but there is no previous schema snapshot');
  const diff = nest.diffSchemas(before, schema, input.renames);
  let added: MigrationPlan['added'];
  if (!diff.errors.length && diff.steps.length) {
    const record = { seq: existing.length + 1, slug: existing.length ? 'schema-update' : 'initial-schema' };
    const path = format.directory + format.fileName(record);
    files.push({ path, ownership: 'generated', content: format.file(record, diff.steps, schema.tenancy), immutable: true });
    records.push(record);
    added = { ...record, path };
  }
  if (format.index) files.push({ path: format.directory + format.index.name, ownership: 'generated', content: format.index.file(records) });
  return { plan: { added, steps: diff.steps, errors: diff.errors, hints: diff.hints, records }, files };
}
