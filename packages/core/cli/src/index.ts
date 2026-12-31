import { apply } from './commands/apply.js';
import { convert } from './commands/convert.js';
import { generate } from './commands/generate.js';
import { init } from './commands/init.js';
import { inspect } from './commands/inspect.js';
import { plan } from './commands/plan.js';
import { reset } from './commands/reset.js';
import { validate } from './commands/validate.js';
import { UnsafePathError } from './utils/write-files.js';
import { UsageError, result, usage, type CommandResult, type Host } from './utils/result.js';

export type { CommandResult, Host } from './utils/result.js';

export const HELP = [
  'StackFoundry — One blueprint. Every stack.',
  '',
  'Usage:',
  '  stackfoundry init     [dir] [--name name] [--frontend angular|react|nextjs] [--auth jwt|keycloak|oidc]',
  '                        [--tenancy single|shared|schema|database]',
  '  stackfoundry validate [schema...] [--config file] [--format human|json]',
  '  stackfoundry inspect  [schema...] [--config file] [--format json|human] [--canonical]',
  '  stackfoundry convert  <schema> --to jdl|gdl [--out file] [--allow-loss]',
  '  stackfoundry generate [schema...] [--config file] [--out dir] [--dry-run] [--force] [--format human|json]',
  '                        [--rename Old=New | Entity.old=new]... [--approve id|kind|destructive|breaking-api]... [--diff]',
  '  stackfoundry plan     [schema...] [same options as generate] [--save plan.json]',
  '  stackfoundry apply    [schema...] [same options as generate] [--plan plan.json]',
  '  stackfoundry reset    <file|folder/>... [--config file] [--dry-run] [--approve ...] [--diff]',
  '  stackfoundry --help | --version',
  '',
  'init writes a starter config and schema into a new or empty folder (high security and a DR plan included).',
  'reset puts the named files back exactly as generated (your files back to their scaffold); your versions are',
  'saved under .stackfoundry/backups/ first. Migrations and .stackfoundry/ are never reset.',
  '',
  'Schemas are .jdl or .gdl files or directories. Without schema arguments, the files listed in',
  'stackfoundry.config.yaml (or .yml/.json) in the current directory or its config/ folder are used.',
  '--no-config skips the config (not for generate).',
  '',
  'generate writes a NestJS or Go API project (stackfoundry-project-v1 layout). Files named *.generated.* are rewritten,',
  'your files are never overwritten, shared files keep their stackfoundry-custom zones. If you edited a generated',
  'file, nothing is written until you move the change or pass --force. --dry-run shows the plan only.',
  '',
  'Regeneration is planned: shared files are 3-way merged with your edits (baselines in .stackfoundry/baselines/),',
  'removed entities lose their unedited generated files, and a schema change becomes a new, immutable database',
  'migration. Destructive steps (drop column/table, narrowing, removed enum values) and breaking API changes need',
  '--approve. A change that weakens security is refused unless the config sets security.acceptReducedSecurity.',
  'plan --save + apply --plan refuses to apply a plan that is no longer current. Renames are declared with --rename.',
  'Every project is checked for its security baseline and disaster recovery plan (backups, RPO/RTO, drills).',
  '',
  'Exit codes: 0 success, 1 the schema or config has errors (or generation conflicts), 2 usage error.',
].join('\n');

export function run(args: readonly string[], version: string, host: Host = { cwd: process.cwd() }): CommandResult {
  if (args.length === 0 || (args.length === 1 && ['--help', '-h'].includes(args[0]!))) return result(0, HELP);
  if (args.length === 1 && ['--version', '-v'].includes(args[0]!)) return result(0, version);
  const [command, ...rest] = args;
  try {
    switch (command) {
      case 'init': return init(rest, host);
      case 'validate': return validate(rest, host);
      case 'inspect': return inspect(rest, host);
      case 'convert': return convert(rest, host);
      case 'generate': return generate(rest, host, version);
      case 'plan': return plan(rest, host, version);
      case 'apply': return apply(rest, host, version);
      case 'reset': return reset(rest, host, version);
      default: return usage(`Unsupported command '${command}'.`);
    }
  } catch (e) {
    if (e instanceof UsageError) return usage(e.message);
    if (e instanceof UnsafePathError) return result(1, '', `Refusing to write: ${e.message}.`);
    if (e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('ERR_PARSE_ARGS')) return usage(e.message);
    throw e;
  }
}
