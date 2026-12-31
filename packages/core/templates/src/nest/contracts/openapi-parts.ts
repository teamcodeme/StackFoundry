/** Building blocks of the OpenAPI document that several features share. */
export type Schema = Record<string, unknown>;
export interface ContractPart { readonly paths: Record<string, Record<string, unknown>>; readonly schemas: Record<string, Schema> }

const ref = (schema: string): Schema => ({ $ref: `#/components/schemas/${schema}` });
export const uuid: Schema = { type: 'string', format: 'uuid' };
export const instant: Schema = { type: 'string', format: 'date-time' };
export const object = (properties: Record<string, Schema>, required: readonly string[] = Object.keys(properties)): Schema =>
  ({ type: 'object', ...(required.length ? { required } : {}), properties });

export const problem = (description: string) => ({ description, content: { 'application/problem+json': { schema: ref('Problem') } } });
export const json = (schema: string) => ({ 'application/json': { schema: ref(schema) } });
export const jsonList = (schema: string) => ({ 'application/json': { schema: { type: 'array', items: ref(schema) } } });
export const body = (schema: string) => ({ required: true, content: json(schema) });
export const idParam = { name: 'id', in: 'path', required: true, schema: uuid };
export const query = (name: string, schema: Schema, description?: string) => ({ name, in: 'query', schema, ...(description === undefined ? {} : { description }) });
/** Answers of every route that needs a signed-in caller. */
export const denied = { '401': problem('Missing or invalid token'), '403': problem('Not allowed') };
