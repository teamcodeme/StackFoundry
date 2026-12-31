/** The tenant administration in the API contract (ADR 0016, 0024): tenants, their members and their quotas. */
import type { ProjectModel } from '../model.js';
import { type ContractPart, type Schema, body, denied, idParam, instant, json, jsonList, object, problem, uuid } from '../contracts/openapi-parts.js';

export function tenancyContract(m: ProjectModel): ContractPart {
  if (m.tenancy.mode === 'single') return { paths: {}, schemas: {} };
  const tags = ['Platform'];
  const errors = { '400': problem('Invalid input'), ...denied };
  const missing = { ...errors, '404': problem('Not found') };
  const subject = { name: 'subject', in: 'path', required: true, schema: { type: 'string', pattern: '^[A-Za-z0-9._@:|+-]{1,255}$' }, description: 'The sub of the person\'s token' };
  const name = { type: 'string', minLength: 1, maxLength: 200 };
  const statuses = m.tenancy.mode === 'database' ? ['provisioning', 'active', 'suspended', 'failed'] : ['active', 'suspended'];
  const quotas: Schema = { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 1_000_000_000 }, description: 'Most records per resource; a resource left out has no limit' };
  const roles: Schema = { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', pattern: '^ROLE_[A-Z0-9_]{1,60}$' } };
  return {
    schemas: {
      Tenant: object({ id: uuid, slug: { type: 'string' }, name: { type: 'string' }, status: { type: 'string', enum: statuses }, createdAt: instant }),
      CreateTenant: { ...object({ slug: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' }, name }), additionalProperties: false },
      UpdateTenant: { ...object({ name, status: { type: 'string', enum: ['active', 'suspended'], description: 'A suspended tenant cannot be used until it is active again' } }, []), additionalProperties: false },
      TenantQuotas: object({ quotas }),
      TenantMember: object({ tenantId: uuid, subject: { type: 'string' }, roles: { type: 'array', items: { type: 'string' } } }),
      PutTenantMember: { ...object({ roles }), additionalProperties: false },
    },
    paths: {
      '/api/platform/tenants': {
        get: { tags, operationId: 'listTenants', responses: { '200': { description: 'Every tenant', content: jsonList('Tenant') }, ...denied } },
        post: { tags, operationId: 'createTenant', requestBody: body('CreateTenant'), responses: { '201': { description: 'Created', content: json('Tenant') }, ...errors, '409': problem('The slug is taken') } },
      },
      '/api/platform/tenants/{id}': {
        get: { tags, operationId: 'getTenant', parameters: [idParam], responses: { '200': { description: 'One tenant', content: json('Tenant') }, ...missing } },
        patch: { tags, operationId: 'updateTenant', parameters: [idParam], requestBody: body('UpdateTenant'), responses: { '200': { description: 'The changed tenant', content: json('Tenant') }, ...missing, '409': problem('Not possible in the state of the tenant') } },
      },
      '/api/platform/tenants/{id}/quotas': {
        get: { tags, operationId: 'getTenantQuotas', parameters: [idParam], responses: { '200': { description: 'The limits of the tenant', content: json('TenantQuotas') }, ...missing } },
        put: { tags, operationId: 'putTenantQuotas', parameters: [idParam], description: 'Replaces every limit of the tenant.', requestBody: body('TenantQuotas'), responses: { '200': { description: 'The new limits', content: json('TenantQuotas') }, ...missing } },
      },
      '/api/platform/tenants/{id}/members': {
        get: { tags, operationId: 'listTenantMembers', parameters: [idParam], responses: { '200': { description: 'The members and their roles', content: jsonList('TenantMember') }, ...missing } },
      },
      '/api/platform/tenants/{id}/members/{subject}': {
        put: { tags, operationId: 'putTenantMember', parameters: [idParam, subject], requestBody: body('PutTenantMember'), responses: { '200': { description: 'The member with their new roles', content: json('TenantMember') }, ...missing } },
        delete: { tags, operationId: 'removeTenantMember', parameters: [idParam, subject], responses: { '204': { description: 'Removed' }, ...missing } },
      },
    },
  };
}
