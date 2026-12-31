import type { nest } from '@teamcodeme/stackfoundry-templates';

/** The entities offline clients keep (ADR 0077): those of the config that the API lets somebody read. */
export function offlineEntities(names: 'all' | readonly string[], entities: readonly nest.EntityModel[], documents: readonly string[], errors: string[]): string[] {
  const readable = entities.filter(e => e.actions.includes('read')).map(e => e.name);
  if (names === 'all') {
    if (readable.length === 0) errors.push('offline.entities: there is no entity in PostgreSQL that a device could keep');
    return readable;
  }
  for (const name of names) {
    if (documents.includes(name)) errors.push(`offline.entities: ${name} is stored in MongoDB, which is not supported yet`);
    else if (!readable.includes(name)) errors.push(`offline.entities: there is no entity ${name} that the API can read`);
  }
  return readable.filter(name => names.includes(name));
}
