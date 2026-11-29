export interface CommandResult {
  readonly output: string;
  readonly exitCode: number;
}

export const HELP = [
  'Stackestra — One blueprint. Every stack.',
  '',
  'Usage: stackestra [--help | --version]',
  '',
  'Phase 0 foundation: JDL/GDL parsing and application generation are not implemented.',
].join('\n');

export function run(args: readonly string[], version: string): CommandResult {
  if (args.length === 0 || (args.length === 1 && ['--help', '-h'].includes(args[0]!))) {
    return { output: HELP, exitCode: 0 };
  }
  if (args.length === 1 && ['--version', '-v'].includes(args[0]!)) {
    return { output: version, exitCode: 0 };
  }
  return { output: 'Unsupported command in Phase 0. Run stackestra --help.', exitCode: 2 };
}
