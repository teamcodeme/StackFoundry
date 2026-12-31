/**
 * The conformance suites (ADR 0063): one set of tests, from the outside, for a service in any language. They are plain Node
 * programs without dependencies in packages/core/templates/conformance/, the same for every project; the model and the
 * contract next to them say what this project has.
 */
import type { ProjectModel } from '../nest/model.js';
import { openapiDocument } from '../nest/contracts/contracts.js';
import { GENERATED_TS, file } from '../nest/shared/code.js';
import { CONFORMANCE_FILES } from './embedded.js';
import { type ServiceCommands, conformanceModel } from './model.js';

export type { ServiceCommands } from './model.js';

const FOLDER = 'tests/conformance';
const json = (value: unknown): string => file(JSON.stringify(value, null, 2));

export function conformanceFiles(m: ProjectModel, service: ServiceCommands): Readonly<Record<string, string>> {
  return {
    ...Object.fromEntries(Object.entries(CONFORMANCE_FILES).map(([name, text]) => [`${FOLDER}/${name}`, `${GENERATED_TS}\n${text}`])),
    // The OpenAPI document once more, because Node reads no YAML.
    [`${FOLDER}/contract.generated.json`]: json(openapiDocument(m)),
    [`${FOLDER}/model.generated.json`]: json(conformanceModel(m, service)),
  };
}
