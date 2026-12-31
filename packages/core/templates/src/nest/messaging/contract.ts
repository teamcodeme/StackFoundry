/** Live events in the API contract (ADR 0031, 0038, 0041). The messages themselves are in the AsyncAPI document. */
import type { ProjectModel } from '../model.js';
import { type ContractPart, denied, json, object, problem } from '../contracts/openapi-parts.js';

export function liveEventsContract(m: ProjectModel): ContractPart {
  if (!m.messaging) return { paths: {}, schemas: {} };
  const tags = ['Events'];
  const errors = { ...denied, '429': problem('Too many open streams'), '503': problem('Live events are not available') };
  return {
    schemas: { EventTicket: object({ ticket: { type: 'string' }, expiresInSeconds: { type: 'integer' } }) },
    paths: {
      '/api/events': { get: {
        tags, operationId: 'streamEvents', description: 'Changes of the resources that the caller may read, as they happen.',
        parameters: [{ name: 'Last-Event-ID', in: 'header', schema: { type: 'string' }, description: 'The id of the last event received: missed events come first' }],
        responses: { '200': { description: 'Events; the type resync means that some are missing', content: { 'text/event-stream': { schema: { type: 'string' } } } }, ...errors },
      } },
      '/api/events/tickets': { post: {
        tags, operationId: 'createEventTicket', description: 'A ticket for one WebSocket at /api/events/ws, because browsers cannot send a token there.',
        responses: { '201': { description: 'The ticket; it works once', content: json('EventTicket') }, ...errors },
      } },
    },
  };
}
