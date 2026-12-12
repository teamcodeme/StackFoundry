import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  CONFIG_FILE_NAMES, canonicalize, recoveryTargets, checkCapabilities, compareDiagnostics, compile, emitSchema, formatDiagnostic, parseConfig,
  type CapabilityReport, type Diagnostic, type ProjectConfig, type SchemaIR, type SourceInput,
} from '@teamcodeme/stackfoundry-compiler';

export interface CommandResult {
  /** What the bin prints to stdout. */
  readonly stdout: string;
  /** What the bin prints to stderr. */
  readonly stderr: string;
  readonly exitCode: number;
  /** Phase 0 compatibility: stdout on success, stderr otherwise. */
  readonly output: string;
}

export interface Host {
  readonly cwd: string;
}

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

const result = (exitCode: number, stdout: string, stderr = ''): CommandResult => ({
  exitCode, stdout, stderr, output: exitCode === 0 ? stdout : stderr || stdout,
});
const usage = (message: string) => result(2, '', `${message}\nRun stackfoundry --help.`);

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

class UsageError extends Error {}

interface Loaded {
  readonly diagnostics: Diagnostic[];
  readonly ir?: SchemaIR;
  readonly config?: ProjectConfig;
  readonly capabilities?: CapabilityReport;
  readonly files: string[];
}

const COMMON = {
  config: { type: 'string' },
  'no-config': { type: 'boolean' },
  format: { type: 'string' },
} as const;

function load(positionals: readonly string[], values: { config?: string | undefined; 'no-config'?: boolean | undefined }, host: Host): Loaded {
  const diagnostics: Diagnostic[] = [];
  const display = (p: string) => relative(host.cwd, p) || '.';
  let config: ProjectConfig | undefined;
  let configDir = host.cwd;
  if (values.config !== undefined && values['no-config']) throw new UsageError('Use either --config or --no-config.');
  if (!values['no-config']) {
    const path = values.config !== undefined ? resolve(host.cwd, values.config) : CONFIG_FILE_NAMES.map(n => join(host.cwd, n)).find(p => existsSync(p));
    if (path !== undefined) {
      if (!existsSync(path)) {
        diagnostics.push({ code: 'NK5003', severity: 'error', message: `Config file '${display(path)}' does not exist.` });
        return { diagnostics, files: [] };
      }
      const parsed = parseConfig(readFileSync(path, 'utf8'), display(path));
      diagnostics.push(...parsed.diagnostics);
      if (!parsed.ok) return { diagnostics, files: [] };
      config = parsed.config;
      configDir = dirname(path);
    }
  }
  const roots = positionals.length ? positionals.map(p => resolve(host.cwd, p)) : (config?.schema ?? []).map(p => resolve(configDir, p));
  if (roots.length === 0) throw new UsageError('No schema given: pass .jdl/.gdl files or directories, or add a stackfoundry.config.yaml.');
  const files: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) {
      diagnostics.push({ code: 'NK5003', severity: 'error', message: `Schema path '${display(root)}' does not exist.` });
      continue;
    }
    if (statSync(root).isDirectory()) {
      const found = schemaFilesIn(root);
      if (found.length === 0) diagnostics.push({ code: 'NK5003', severity: 'error', message: `No .jdl or .gdl files in '${display(root)}'.` });
      files.push(...found);
    } else {
      files.push(root);
    }
  }
  const unique = [...new Set(files)];
  if (diagnostics.some(d => d.severity === 'error')) return { diagnostics, files: unique };
  const sources: SourceInput[] = unique.map(f => ({ file: display(f), source: readFileSync(f, 'utf8') }));
  const compiled = compile(sources);
  diagnostics.push(...compiled.diagnostics);
  if (!compiled.ok) return { diagnostics, files: unique, ...(config ? { config } : {}) };
  let capabilities: CapabilityReport | undefined;
  if (config) {
    capabilities = checkCapabilities(compiled.ir, config);
    diagnostics.push(...capabilities.diagnostics);
  }
  return { diagnostics, files: unique, ir: compiled.ir, ...(config ? { config } : {}), ...(capabilities ? { capabilities } : {}) };
}

function schemaFilesIn(dir: string, depth = 0): string[] {
  if (depth > 16) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...schemaFilesIn(full, depth + 1));
    else if (entry.isFile() && /^\.(jdl|gdl)$/i.test(extname(entry.name))) out.push(full);
  }
  return out;
}

function format(value: string | undefined, allowed: readonly string[], fallback: string): string {
  const f = value ?? fallback;
  if (!allowed.includes(f)) throw new UsageError(`--format must be one of: ${allowed.join(', ')}.`);
  return f;
}

const hasErrors = (ds: readonly Diagnostic[]) => ds.some(d => d.severity === 'error');
const diagText = (ds: readonly Diagnostic[]) => [...ds].sort(compareDiagnostics).map(formatDiagnostic).join('\n');

function summary(l: Loaded): string {
  const ir = l.ir!;
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const warnings = l.diagnostics.filter(d => d.severity === 'warning').length;
  return `OK: ${n(ir.entities.length, 'entity').replace('entitys', 'entities')}, ${n(ir.enums.length, 'enum')}, ${n(ir.relationships.length, 'relationship')} from ${n(l.files.length, 'file')}${warnings ? `, ${n(warnings, 'warning')}` : ''}.`;
}

function validate(args: readonly string[], host: Host): CommandResult {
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

function inspect(args: readonly string[], host: Host): CommandResult {
  const { values, positionals } = parseArgs({ args: [...args], options: { ...COMMON, canonical: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const fmt = format(values.format, ['json', 'human'], 'json');
  const l = load(positionals, values, host);
  if (hasErrors(l.diagnostics) || !l.ir) return result(1, '', diagText(l.diagnostics));
  const ir = values.canonical ? canonicalize(l.ir) : l.ir;
  if (fmt === 'json') {
    const protection = l.config ? { security: l.config.security, disasterRecovery: { ...l.config.disasterRecovery, ...recoveryTargets(l.config) } } : null;
    return result(0, JSON.stringify({ ir, capabilities: l.capabilities ?? null, protection }, null, 2), diagText(l.diagnostics));
  }
  const lines: string[] = [summary(l), ''];
  for (const e of l.ir.entities) {
    const flags = [e.storage === 'document' ? 'document' : '', e.embedded ? 'embedded' : '', e.tenancy !== 'inherit' ? `tenancy=${e.tenancy}` : '',
      ...Object.entries(e.features).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => (v === true ? k : `${k}=${String(v)}`)),
      e.publicActions.length ? `open(${e.publicActions.join(',')})` : ''].filter(Boolean);
    lines.push(`entity ${e.name}${flags.length ? ` [${flags.join(', ')}]` : ''}`);
    for (const f of e.fields) lines.push(`  ${f.name}: ${typeName(f.type)}${f.required ? ' required' : ''}${f.unique ? ' unique' : ''}`);
  }
  for (const en of l.ir.enums) lines.push(`enum ${en.name}: ${en.values.map(v => v.name).join(', ')}`);
  for (const r of l.ir.relationships) lines.push(`${r.kind} ${r.from.entity}.${r.from.field ?? '-'} -> ${r.to.entity}.${r.to.field ?? '-'}`);
  if (l.config) {
    const sec = l.config.security;
    const dr = l.config.disasterRecovery;
    const t = recoveryTargets(l.config);
    const b = dr.backups;
    lines.push('', `Security: ${sec.level}${sec.level === 'standard' ? ' (reduced, accepted)' : ''}; secrets from ${sec.secrets.provider}; encryption at rest ${sec.encryptionAtRest ? 'on' : 'off'}, audit log ${sec.auditLog ? 'on' : 'off'}, rate limiting ${sec.rateLimiting ? 'on' : 'off'}`);
    lines.push(`Disaster recovery: ${t.tier} tier, RPO ${t.rpo}, RTO ${t.rto}; backups encrypted, kept ${b.retentionDays} days${b.pointInTimeRecovery ? ', point-in-time' : ''}${b.offsite ? ', offsite' : ''}${b.immutable ? ', immutable' : ''}; ${dr.restoreDrill} restore drill; standby ${dr.standby}`);
  }
  if (l.capabilities) {
    lines.push('', `Providers: ${l.capabilities.providers.map(p => `${p.id}@${p.version}${p.verified ? '' : ' (unverified)'}`).join(', ')}`);
    for (const f of l.capabilities.findings) lines.push(`  ${f.provider} ${f.capability}: ${f.status}${f.phase ? ` (${f.phase})` : ''}${f.note ? ` — ${f.note}` : ''}`);
    lines.push(`Generation ready: ${l.capabilities.generationReady ? 'yes' : 'no'}`);
  }
  return result(0, lines.join('\n'), diagText(l.diagnostics));
}

function typeName(t: SchemaIR['entities'][number]['fields'][number]['type']): string {
  switch (t.kind) {
    case 'scalar': return t.scalar;
    case 'enum': return t.enum;
    case 'list': return `list<${typeName(t.element)}>`;
    case 'object': return `{ ${t.fields.map(f => `${f.name}: ${typeName(f.type)}`).join(', ')} }`;
  }
}

function convert(args: readonly string[], host: Host): CommandResult {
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
