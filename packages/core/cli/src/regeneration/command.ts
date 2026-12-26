/** Shared front end of generate, plan and apply: parse options, load the schema and config, run the pipeline. */
import { readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { COMMON, load, type Loaded } from '../utils/load.js';
import { UsageError, diagText, format, hasErrors, result, type CommandResult, type Host } from '../utils/result.js';
import { ProjectFs } from '../utils/write-files.js';
import { GenerationError, planRegeneration, type RegenerationPlan } from './pipeline.js';
import { planTopology, topologyServices, type ServicePart } from './topology.js';

export const REGEN_OPTIONS = {
  ...COMMON,
  out: { type: 'string' },
  force: { type: 'boolean' },
  rename: { type: 'string', multiple: true },
  approve: { type: 'string', multiple: true },
  diff: { type: 'boolean' },
} as const;

export interface Prepared {
  readonly plan: RegenerationPlan;
  readonly fs: ProjectFs;
  readonly where: string;
  readonly fmt: string;
  readonly loaded: Loaded;
  /** Gateway topology (ADR 0028): one plan per service in services/<service>/; `plan` is then the root's. */
  readonly services: readonly ServicePart[];
}

/** Either a plan, or the result to return (errors in the schema/config, an unsupported capability…). */
export function prepare(
  positionals: readonly string[],
  values: { config?: string | undefined; 'no-config'?: boolean | undefined; format?: string | undefined; out?: string | undefined; force?: boolean | undefined; rename?: readonly string[] | undefined; approve?: readonly string[] | undefined; reset?: readonly string[] | undefined },
  host: Host,
  version: string,
  command: string,
): Prepared | CommandResult {
  const fmt = format(values.format, ['human', 'json'], 'human');
  if (values['no-config']) throw new UsageError(`${command} needs a stackfoundry.config.yaml (it decides the stack, security and DR settings).`);
  const l = load(positionals, values, host);
  if (hasErrors(l.diagnostics) || !l.ir) return result(1, '', diagText(l.diagnostics));
  if (!l.config || !l.configPath) throw new UsageError(`${command} needs a stackfoundry.config.yaml: pass --config or run it in the project directory.`);
  const blocking = l.capabilities!.findings.filter(f => f.status !== 'supported' && f.status !== 'not-applicable');
  if (blocking.length) {
    const lines = blocking.map(f => `  ${f.capability}: ${f.status}${f.phase ? ` (${f.phase})` : ''}${f.note ? ` — ${f.note}` : ''} — needed by ${f.reasons[0]}`);
    return result(1, '', [diagText(l.diagnostics), 'Cannot generate yet: the selected provider does not support everything this project asks for.', ...lines].filter(Boolean).join('\n'));
  }
  const configDir = dirname(l.configPath);
  const outDir = values.out !== undefined ? resolve(host.cwd, values.out) : basename(configDir) === 'config' ? dirname(configDir) : configDir;
  const fs = new ProjectFs(outDir);
  try {
    const input = {
      ir: l.ir, config: l.config, configText: readFileSync(l.configPath, 'utf8'), fs, version,
      force: values.force === true, renames: values.rename ?? [], approve: values.approve ?? [], ...(values.reset?.length ? { reset: values.reset } : {}),
    };
    const where = relative(host.cwd, outDir) || '.';
    if (topologyServices(l.ir)) {
      const t = planTopology({ ...input, outDir });
      return { plan: t.root, services: t.services, fs, where, fmt, loaded: l };
    }
    return { plan: planRegeneration(input), services: [], fs, where, fmt, loaded: l };
  } catch (e) {
    if (e instanceof GenerationError) return result(1, '', ['Cannot generate:', ...e.errors.map(x => `  ${x}`)].join('\n'));
    throw e;
  }
}

export const isPrepared = (x: Prepared | CommandResult): x is Prepared => 'plan' in x;

export function parse<const E extends Record<string, { readonly type: 'string' } | { readonly type: 'boolean' }>>(args: readonly string[], extra: E) {
  return parseArgs({ args: [...args], options: { ...REGEN_OPTIONS, ...extra }, allowPositionals: true, strict: true });
}
