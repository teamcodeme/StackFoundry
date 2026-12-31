import type { Backend } from '@teamcodeme/stackfoundry-generator-nest';
import { java } from '@teamcodeme/stackfoundry-templates';
import { problemsOf } from './check.js';
import { javaFiles } from './java-files.js';

export const JAVA: Backend = {
  language: 'java',
  migrations: { directory: 'apps/api/src/main/resources/db/migrations/', fileName: java.migrationFileName, file: java.migrationFile },
  check: problemsOf,
  commands: () => ({ directory: 'apps/api', start: ['java', '-jar', 'target/api.jar'] }),
  files: javaFiles,
};
