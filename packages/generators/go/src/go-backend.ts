import type { Backend } from '@teamcodeme/stackfoundry-generator-nest';
import { go } from '@teamcodeme/stackfoundry-templates';
import { problemsOf } from './check.js';
import { goFiles } from './go-files.js';

const DIRECTORY = 'apps/api/internal/database/migrations/';

export const GO: Backend = {
  language: 'golang',
  migrations: {
    directory: DIRECTORY,
    fileName: go.migrationFileName,
    file: go.migrationFile,
    index: { name: 'migrations.generated.go', file: go.migrationsPackage },
  },
  check: problemsOf,
  commands: m => ({
    directory: 'apps/api', start: ['./bin/api'], provision: m.tenancy.mode === 'database' ? ['./bin/api', 'tenants', 'provision'] : undefined,
    users: m.identity ? ['./bin/api', 'users'] : undefined, files: m.storage ? ['./bin/api', 'files'] : undefined,
  }),
  files: goFiles,
};
