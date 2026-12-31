/** The generator of a project's API, by the language its config names. The capability check has refused every other one. */
import type { ProjectConfig } from '@teamcodeme/stackfoundry-compiler';
import { GO } from '@teamcodeme/stackfoundry-generator-go';
import { JAVA } from '@teamcodeme/stackfoundry-generator-java';
import { NEST, type Backend } from '@teamcodeme/stackfoundry-generator-nest';

export const backendOf = (config: ProjectConfig): Backend => ({ golang: GO, java: JAVA } as Record<string, Backend>)[config.backend.language] ?? NEST;
