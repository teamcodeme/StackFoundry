/**
 * @teamcodeme/stackfoundry-generator-java: the native Java backend (ADR 0100). It works on the same model as the NestJS one and shares
 * every file that does not depend on the language. Pure: IR + config in, files out.
 */
import type { ProjectConfig, SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import { generateWith, type Generation, type ModelOptions, type RegenerationOptions } from '@teamcodeme/stackfoundry-generator-nest';
import { JAVA } from './java-backend.js';

export { JAVA } from './java-backend.js';

export const generateJava = (input: SchemaIR, config: ProjectConfig, options: ModelOptions & RegenerationOptions): Generation => generateWith(JAVA, input, config, options);
