/** What a backend language adds to the generator. Everything else is shared (ADR 0078). */
import type { conformance, nest } from '@teamcodeme/stackfoundry-templates';
import type { RenderedFile } from './render/files.js';

/** How a language writes the planned steps of a migration. */
export interface MigrationFormat {
  readonly directory: string;
  fileName(record: nest.MigrationRecord): string;
  file(record: nest.MigrationRecord, steps: readonly nest.MigrationStep[], tenancy: nest.DbSchema['tenancy']): string;
  /** A file that lists them, where the language needs one. */
  readonly index?: { readonly name: string; file(records: readonly nest.MigrationRecord[]): string } | undefined;
}

export interface Backend {
  readonly language: NonNullable<nest.ProjectModel['language']>;
  readonly migrations: MigrationFormat;
  /** What this language cannot do with a model that is otherwise fine. */
  check?(m: nest.ProjectModel): readonly string[];
  /** How the conformance suites start the service. */
  commands(m: nest.ProjectModel): conformance.ServiceCommands;
  /** The files of the API. The migrations are planned already. */
  files(m: nest.ProjectModel, migrations: readonly RenderedFile[]): readonly RenderedFile[];
}
