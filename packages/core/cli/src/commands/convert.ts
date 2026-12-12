import { writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { emitSchema } from '@teamcodeme/stackfoundry-compiler';
import { load } from '../utils/load.js';
import { UsageError, diagText, hasErrors, result, type CommandResult, type Host } from '../utils/result.js';

export function convert(args: readonly string[], host: Host): CommandResult {
  const { values, positionals } = parseArgs({
    args: [...args], allowPositionals: true, strict: true,
    options: { to: { type: 'string' }, out: { type: 'string' }, 'allow-loss': { type: 'boolean' } },
  });
  if (positionals.length === 0) throw new UsageError('convert needs at least one schema file.');
  if (values.to !== 'jdl' && values.to !== 'gdl') throw new UsageError('convert needs --to jdl or --to gdl.');
  const l = load(positionals, { 'no-config': true }, host);
  if (hasErrors(l.diagnostics) || !l.ir) return result(1, '', diagText(l.diagnostics));
  const from = [...new Set(l.ir.sources.map(s => s.dialect.toUpperCase()))].join('+');
  const emitted = emitSchema(l.ir, values.to, { allowLoss: values['allow-loss'] === true, header: `Converted from ${from} by stackfoundry convert` });
  const all = [...l.diagnostics, ...emitted.diagnostics];
  if (!emitted.ok) return result(1, '', `${diagText(all)}\nNothing was written. Re-run with --allow-loss to drop these constructs.`);
  if (values.out !== undefined) {
    const out = resolve(host.cwd, values.out);
    if (l.files.includes(out)) throw new UsageError('--out must not overwrite an input file.');
    writeFileSync(out, emitted.text);
    return result(0, `Wrote ${relative(host.cwd, out)}.`, diagText(all));
  }
  return result(0, emitted.text.trimEnd(), diagText(all));
}
