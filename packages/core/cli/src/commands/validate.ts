import { relative } from 'node:path';
import { parseArgs } from 'node:util';
import { compareDiagnostics } from '@teamcodeme/stackfoundry-compiler';
import { COMMON, load } from '../utils/load.js';
import { diagText, format, hasErrors, result, summary, type CommandResult, type Host } from '../utils/result.js';

export function validate(args: readonly string[], host: Host): CommandResult {
  const { values, positionals } = parseArgs({ args: [...args], options: COMMON, allowPositionals: true, strict: true });
  const fmt = format(values.format, ['human', 'json'], 'human');
  const l = load(positionals, values, host);
  const ok = !hasErrors(l.diagnostics) && l.ir !== undefined;
  if (fmt === 'json') {
    const body = {
      ok,
      files: l.files.map(f => relative(host.cwd, f)),
      diagnostics: [...l.diagnostics].sort(compareDiagnostics),
      ...(l.ir ? { summary: { entities: l.ir.entities.length, enums: l.ir.enums.length, relationships: l.ir.relationships.length } } : {}),
      ...(l.capabilities ? { generationReady: l.capabilities.generationReady } : {}),
    };
    return result(ok ? 0 : 1, `${JSON.stringify(body, null, 2)}\n`.trimEnd());
  }
  if (!ok) return result(1, '', diagText(l.diagnostics));
  return result(0, summary(l), diagText(l.diagnostics));
}
