import { convert } from './commands/convert.js';
import { inspect } from './commands/inspect.js';
import { validate } from './commands/validate.js';
import { UsageError, result, usage, type CommandResult, type Host } from './utils/result.js';

export type { CommandResult, Host } from './utils/result.js';

export const HELP = [
  'StackFoundry — One blueprint. Every stack.',
  '',
  'Usage:',
  '  stackfoundry validate [schema...] [--config file] [--format human|json]',
  '  stackfoundry inspect  [schema...] [--config file] [--format json|human] [--canonical]',
  '  stackfoundry convert  <schema> --to jdl|gdl [--out file] [--allow-loss]',
  '  stackfoundry --help | --version',
  '',
  'Schemas are .jdl or .gdl files or directories. Without schema arguments, the files listed in',
  'stackfoundry.config.yaml (or .yml/.json) in the current directory are used. --no-config skips the config.',
  'Every project is checked for its security baseline and disaster recovery plan (backups, RPO/RTO, drills).',
  '',
  'Exit codes: 0 success, 1 the schema or config has errors, 2 usage error.',
  'Phase 1: application generation is not implemented yet.',
].join('\n');

export function run(args: readonly string[], version: string, host: Host = { cwd: process.cwd() }): CommandResult {
  if (args.length === 0 || (args.length === 1 && ['--help', '-h'].includes(args[0]!))) return result(0, HELP);
  if (args.length === 1 && ['--version', '-v'].includes(args[0]!)) return result(0, version);
  const [command, ...rest] = args;
  try {
    switch (command) {
      case 'validate': return validate(rest, host);
      case 'inspect': return inspect(rest, host);
      case 'convert': return convert(rest, host);
      default: return usage(`Unsupported command '${command}' in Phase 1.`);
    }
  } catch (e) {
    if (e instanceof UsageError) return usage(e.message);
    if (e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('ERR_PARSE_ARGS')) return usage(e.message);
    throw e;
  }
}
