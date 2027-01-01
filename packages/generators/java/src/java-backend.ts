import type { Backend } from '@teamcodeme/stackfoundry-generator-nest';
import { java } from '@teamcodeme/stackfoundry-templates';
import { problemsOf } from './check.js';
import { javaFiles } from './java-files.js';

const PROGRAM = ['java', '-jar', 'target/api.jar'] as const;

export const JAVA: Backend = {
  language: 'java',
  migrations: { directory: 'apps/api/src/main/resources/db/migrations/', fileName: java.migrationFileName, file: java.migrationFile },
  check: problemsOf,
  commands: m => ({
    directory: 'apps/api', start: [...PROGRAM], provision: m.tenancy.mode === 'database' ? [...PROGRAM, 'tenants', 'provision'] : undefined,
    files: m.storage ? [...PROGRAM, 'files'] : undefined,
  }),
  files: javaFiles,
};
