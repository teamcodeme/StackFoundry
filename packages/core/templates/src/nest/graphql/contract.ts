/** The GraphQL endpoint in the API contract (ADR 0036). The types are in the GraphQL schema. */
import type { ProjectModel } from '../model.js';
import { type ContractPart, body, denied, json, object, problem } from '../contracts/openapi-parts.js';

export function graphqlContract(m: ProjectModel): ContractPart {
  if (!m.graphql) return { paths: {}, schemas: {} };
  return {
    schemas: {
      GraphqlRequest: object({ query: { type: 'string', default: '{ __typename }' }, variables: { type: 'object' }, operationName: { type: 'string' } }, ['query']),
      GraphqlResponse: object({ data: { type: 'object', nullable: true }, errors: { type: 'array', items: { type: 'object' } } }, []),
    },
    paths: { '/api/graphql': { post: {
      tags: ['GraphQL'], operationId: 'graphqlQuery', description: 'A query. GraphQL only reads.', requestBody: body('GraphqlRequest'),
      responses: { '200': { description: 'The data; errors of the query are in the answer', content: json('GraphqlResponse') }, '400': problem('Invalid input'), ...denied, '429': problem('Too many requests') },
    } } },
  };
}
