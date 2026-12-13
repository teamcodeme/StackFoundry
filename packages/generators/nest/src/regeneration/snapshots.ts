/** Stack-neutral snapshots of a NestJS generation: its API surface and its security/DR posture (P3 plans diff them). */
import type { ContractField, ContractResource, ContractSurface, SecurityPosture } from '@teamcodeme/stackfoundry-generator-core';
import type { nest } from '@teamcodeme/stackfoundry-templates';

type ProjectModel = nest.ProjectModel;

export function contractSurface(m: ProjectModel): ContractSurface {
  const resources: Record<string, ContractResource> = {};
  for (const e of m.entities) {
    const type = (f: nest.FieldModel) => (f.enumName ? `enum:${f.enumName}` : f.kind);
    const request: Record<string, ContractField> = {};
    const response: Record<string, ContractField> = { id: { type: 'uuid', required: true } };
    for (const f of e.fields) {
      response[f.name] = { type: type(f), required: f.required || f.version };
      if (!f.version) request[f.name] = { type: type(f), required: f.required && f.sqlDefault === undefined };
    }
    for (const r of e.relations.filter(x => x.writable && x.dtoProperty)) {
      const many = r.side.startsWith('many-to-many');
      request[r.dtoProperty!] = { type: many ? 'uuid[]' : 'uuid', required: r.required };
      response[r.dtoProperty!] = { type: many ? 'uuid[]' : 'uuid', required: r.required };
    }
    const operations = e.actions.flatMap(a => (a === 'read' ? ['list', 'get'] : [a]));
    resources[e.name] = {
      path: `/${e.resource}`,
      operations,
      request: e.actions.includes('create') ? request : {},
      response,
      filters: e.fields.flatMap(f => f.filters.map(op => `${f.name}.${op}`)),
    };
  }
  const enums = Object.fromEntries(m.enums.map(en => [en.name, en.values.map(v => v.name)]));
  return { contractVersion: 1, resources, enums };
}

export function securityPosture(m: ProjectModel): SecurityPosture {
  const s = m.security; const d = m.dr;
  return {
    postureVersion: 1,
    level: s.level,
    authMode: m.auth.mode,
    tenancy: m.tenancy.mode,
    encryptionAtRest: s.encryptionAtRest,
    auditLog: s.auditLog,
    rateLimiting: s.rateLimiting,
    rateLimitPerMinute: s.rateLimitPerMinute,
    maxPageSize: s.maxPageSize,
    corsOrigins: [...s.corsOrigins].sort(),
    secretsProvider: s.secretsProvider,
    disasterRecovery: {
      tier: d.tier, rpoMinutes: d.rpoMinutes, rtoMinutes: d.rtoMinutes, retentionDays: d.retentionDays,
      pointInTimeRecovery: d.pointInTimeRecovery, offsite: d.offsite, immutable: d.immutable, restoreDrill: d.restoreDrill, standby: d.standby,
    },
  };
}
