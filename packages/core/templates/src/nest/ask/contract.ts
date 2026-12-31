/** POST /api/ask in the API contract (ADR 0076). */
import type { ProjectModel } from '../model.js';
import { type ContractPart, body, denied, json, object, problem } from '../contracts/openapi-parts.js';
import { ASK_ACTIONS, MAX_QUESTION_LENGTH } from './model.js';

export function askContract(m: ProjectModel): ContractPart {
  if (!m.ask) return { paths: {}, schemas: {} };
  const text = { type: 'string' };
  return {
    schemas: {
      AskRequest: object({
        question: { ...text, minLength: 1, maxLength: MAX_QUESTION_LENGTH, example: `How many ${m.entities.find(e => e.actions.includes('read'))!.resource.replace(/-/g, ' ')} are there?` },
        timeZone: { ...text, description: 'Time zone of the person who asks', example: 'Asia/Colombo' },
      }, ['question']),
      AskAnswer: object({
        answerable: { type: 'boolean' },
        note: { ...text, description: 'How the question was understood, or why it cannot be answered. Written by a model: show it, do not run it.' },
        action: { ...text, enum: ASK_ACTIONS, nullable: true },
        request: { ...object({ method: { ...text, enum: ['GET'] }, url: text }), nullable: true, description: 'The request that gives the same result without a model' },
        result: { nullable: true, description: 'What that request answers' },
      }),
    },
    paths: { '/api/ask': { post: {
      tags: ['Ask'], operationId: 'ask', description: 'A question in plain language, answered with a list or a report the caller may read.', requestBody: body('AskRequest'),
      responses: {
        '200': { description: 'The answer, or answerable: false', content: json('AskAnswer') }, '400': problem('Invalid input'), ...denied,
        '422': problem('The question could not be turned into a request'), '429': problem('Too many requests'), '503': problem('No model is set up, or it did not answer'),
      },
    } } },
  };
}
