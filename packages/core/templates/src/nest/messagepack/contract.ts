/** The MessagePack side of the OpenAPI document (ADR 0075): the same schema under a second media type. */
type Content = Record<string, unknown>;
interface Operation { readonly requestBody?: { content?: Content }; readonly responses?: Record<string, { content?: Content }> }

export const MESSAGE_PACK = 'application/msgpack';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

const both = (content: Content): Content => ('application/json' in content ? { ...content, [MESSAGE_PACK]: content['application/json'] } : content);

/** Names MessagePack wherever a route takes or answers JSON. Problems stay problem+json. */
export function addMessagePack(paths: Record<string, unknown>): void {
  for (const path of Object.values(paths) as Record<string, Operation | undefined>[]) {
    for (const method of METHODS) {
      const operation = path[method];
      if (!operation) continue;
      for (const part of [operation.requestBody, ...Object.values(operation.responses ?? {})]) if (part?.content) part.content = both(part.content);
    }
  }
}
