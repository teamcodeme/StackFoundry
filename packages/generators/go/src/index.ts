/**
 * @teamcodeme/stackfoundry-generator-go: the native Go backend (ADR 0078). It works on the same model as the NestJS one and shares
 * every file that does not depend on the language. Pure: IR + config in, files out.
 */
import type { ProjectConfig, SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import { generateWith, type Generation, type ModelOptions, type RegenerationOptions } from '@teamcodeme/stackfoundry-generator-nest';
import { GO } from './go-backend.js';

export { GO } from './go-backend.js';

export const generateGo = (input: SchemaIR, config: ProjectConfig, options: ModelOptions & RegenerationOptions): Generation => generateWith(GO, input, config, options);
