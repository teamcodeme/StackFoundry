import { parseArgs } from 'node:util';
import { canonicalize, recoveryTargets, type SchemaIR } from '@teamcodeme/stackfoundry-compiler';
import { COMMON, load } from '../utils/load.js';
import { diagText, format, hasErrors, result, summary, type CommandResult, type Host } from '../utils/result.js';

export function inspect(args: readonly string[], host: Host): CommandResult {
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
