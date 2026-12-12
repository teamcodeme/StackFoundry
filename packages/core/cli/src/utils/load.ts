import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import {
  CONFIG_FILE_NAMES, checkCapabilities, compile, parseConfig,
  type CapabilityReport, type Diagnostic, type ProjectConfig, type SchemaIR, type SourceInput,
} from '@teamcodeme/stackfoundry-compiler';
import { UsageError, type Host } from './result.js';

export interface Loaded {
  readonly diagnostics: Diagnostic[];
  readonly ir?: SchemaIR;
  readonly config?: ProjectConfig;
  /** Absolute path of the config file that was used. */
  readonly configPath?: string;
  readonly capabilities?: CapabilityReport;
  readonly files: string[];
}

export const COMMON = {
  config: { type: 'string' },
  'no-config': { type: 'boolean' },
  format: { type: 'string' },
} as const;

export function load(positionals: readonly string[], values: { config?: string | undefined; 'no-config'?: boolean | undefined }, host: Host): Loaded {
  const diagnostics: Diagnostic[] = [];
  const display = (p: string) => relative(host.cwd, p) || '.';
  let config: ProjectConfig | undefined;
  let configPath: string | undefined;
  let configDir = host.cwd;
  if (values.config !== undefined && values['no-config']) throw new UsageError('Use either --config or --no-config.');
  if (!values['no-config']) {
    // The project layout keeps the config in config/; a config next to the schemas also works.
    const path = values.config !== undefined ? resolve(host.cwd, values.config) : [host.cwd, join(host.cwd, 'config')].flatMap(d => CONFIG_FILE_NAMES.map(n => join(d, n))).find(p => existsSync(p));
    if (path !== undefined) {
      if (!existsSync(path)) {
        diagnostics.push({ code: 'NK5003', severity: 'error', message: `Config file '${display(path)}' does not exist.` });
        return { diagnostics, files: [] };
      }
      const parsed = parseConfig(readFileSync(path, 'utf8'), display(path));
      diagnostics.push(...parsed.diagnostics);
      if (!parsed.ok) return { diagnostics, files: [] };
      config = parsed.config;
      configPath = path;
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
  const withConfig = config && configPath ? { config, configPath } : {};
  if (!compiled.ok) return { diagnostics, files: unique, ...withConfig };
  let capabilities: CapabilityReport | undefined;
  if (config) {
    capabilities = checkCapabilities(compiled.ir, config);
    diagnostics.push(...capabilities.diagnostics);
  }
  return { diagnostics, files: unique, ir: compiled.ir, ...withConfig, ...(capabilities ? { capabilities } : {}) };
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

