/** Work for a tenant outside a request: which columns of the registry decide whether the tenant can be served now. */
import type { ProjectModel } from '../model.js';

/**
 * The method `tenant(id, roles)` of a class that works for a tenant without a request (jobs, broadcasts). It needs the control
 * database as `this.dataSource`, and with dedicated databases the import of TENANT_SCHEMA_VERSION.
 */
export function tenantLookup(m: ProjectModel): string {
  const { mode } = m.tenancy;
  if (mode === 'single') return '';
  const versioned = mode === 'database' || mode === 'hybrid';
  const ready = mode === 'hybrid' ? "row.placement === 'shared' || (row.placement === 'dedicated' && row.schema_version === TENANT_SCHEMA_VERSION)" : 'row.schema_version === TENANT_SCHEMA_VERSION';
  return `
  /** The tenant as the tenant guard would select it; undefined when the tenant is gone or suspended. */
  private async tenant(id: string, roles: readonly string[]): Promise<TenantSelection | undefined> {
    const [row] = await this.dataSource.query(
      'SELECT status, quotas${versioned ? ', schema_version' : ''}${mode === 'hybrid' ? ', placement' : ''} FROM tenant WHERE id = $1', [id],
    ) as { status: string; quotas: Record<string, number>${versioned ? '; schema_version: number' : ''}${mode === 'hybrid' ? "; placement: 'shared' | 'dedicated' | 'moving'" : ''} }[];
    if (row?.status !== 'active') return undefined;${versioned ? `
    if (!(${ready})) throw new Error('The tenant is being ${mode === 'hybrid' ? 'moved or ' : ''}upgraded.');` : ''}
    return { id, roles, quotas: { ...row.quotas }${mode === 'hybrid' ? ", placement: row.placement === 'dedicated' ? 'dedicated' : 'shared'" : ''} };
  }
`;
}
