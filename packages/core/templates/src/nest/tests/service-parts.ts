import type { ProjectModel } from '../model.js';
import { stackOf } from '../shared/stack.js';

/** Lines that the suites for a service that is one program share (see service-suites.ts). */

/** The imports of a suite that starts the service with two tenants. */
export const SUPPORT = "import { capable } from '../support/service-database.ts';\nimport { startTenantService, type TenantService } from '../support/tenant-service.ts';";
/** The option that skips a test where something is missing: the programs it calls, and how to name them. */
export const needs = (programs: string, names: readonly string[]) => `skip: capable(${programs}) ? false : 'needs DATABASE_URL (CREATEDB, CREATEROLE), ${['psql', ...names].join(', ')} and a built API (npm run build)'`;

/** The first two arguments of a call such as spawnSync: they run the program of the service with these arguments. */
export function programCall(m: ProjectModel, ...args: readonly string[]): string {
  const [command, ...before] = [...(stackOf(m).launcher ?? []).map(word => `'${word}'`), 'program'];
  return `${command}, [${[...before, ...args].join(', ')}]`;
}
