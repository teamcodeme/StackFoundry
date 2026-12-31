/** The generator of a project's API, by the language its config names. The capability check has refused every other one. */
import type { ProjectConfig } from '@teamcodeme/stackfoundry-compiler';
import { GO } from '@teamcodeme/stackfoundry-generator-go';
import { NEST, type Backend } from '@teamcodeme/stackfoundry-generator-nest';

export const backendOf = (config: ProjectConfig): Backend => (config.backend.language === 'golang' ? GO : NEST);
