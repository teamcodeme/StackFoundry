import type { ProjectModel } from '../model.js';
import { q } from './code.js';

/** The `extra` option of a TypeORM data source: what the pool of the pg driver needs. `max` is code. */
export const poolOptions = (m: ProjectModel, max: string): readonly string[] => [
  '    extra: {',
  `      max: ${max},`,
  '      statement_timeout: database.statementTimeoutMs,',
  `      application_name: ${q(m.name + '-api')},`,
  '      // A connection that breaks before its first statement must not end the process: that statement reports it.',
  "      onConnect: (client: NodeJS.EventEmitter) => { client.on('error', () => undefined); },",
  '    },',
];
