import { nest } from '@teamcodeme/stackfoundry-templates';
import type { ProjectConfig, SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import type { Backend } from './backend.js';
import { generateWith, type Generation, type RegenerationOptions } from './generate.js';
import type { ModelOptions } from './model/build-model.js';
import { nestFiles } from './render/nest-files.js';

export const NEST: Backend = {
  language: 'nodejs',
  migrations: {
    directory: 'apps/api/src/database/migrations/',
    fileName: nest.migrationFileName,
    file: (record, steps, tenancy) => nest.migrationFile(record, steps, tenancy === 'database' || tenancy === 'hybrid' ? tenancy : 'schema'),
    index: { name: 'index.generated.ts', file: nest.migrationsIndex },
  },
  commands: m => ({
    directory: 'apps/api', start: ['node', 'dist/main.js'], provision: m.tenancy.mode === 'database' ? ['node', 'dist/database/tenants.generated.js', 'provision'] : undefined,
    users: m.identity ? ['node', 'dist/identity/manage-users.generated.js'] : undefined,
    files: m.storage ? ['node', '../../disaster-recovery/storage/check-objects.generated.mjs'] : undefined,
  }),
  files: nestFiles,
};

export const generateNest = (input: SchemaIR, config: ProjectConfig, options: ModelOptions & RegenerationOptions): Generation => generateWith(NEST, input, config, options);
