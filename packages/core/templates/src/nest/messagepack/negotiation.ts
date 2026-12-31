import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/common/messagepack/negotiation.generated.ts */
export function messagePackNegotiation(): string {
  return file(`${GENERATED_TS}
// MessagePack next to JSON (ADR 0075): \`Content-Type: application/msgpack\` for a request body, \`Accept: application/msgpack\`
// for the answer. Handlers, validation and permissions never notice. Problems, files and streams keep their own format.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { decodeMessagePack, encodeMessagePack } from './codec.generated.js';

/** The usual name and the registered one. */
const MEDIA_TYPES = ['application/msgpack', 'application/vnd.msgpack'];

/** The name under which the caller prefers MessagePack to JSON, or undefined. Between equals, the first one named wins. */
export function messagePackFor(accept: string | undefined): string | undefined {
  if (accept === undefined || !accept.includes('msgpack')) return undefined;
  let best: { type: string; quality: number } | undefined;
  let wildcard = 0;
  for (const part of accept.split(',')) {
    const [name = '', ...parameters] = part.split(';').map(text => text.trim().toLowerCase());
    const given = parameters.find(text => text.startsWith('q='));
    const quality = given === undefined ? 1 : Number(given.slice(2));
    if (!(quality > 0)) continue;
    if (name === '*/*' || name === 'application/*') wildcard = Math.max(wildcard, quality);
    else if ((name === 'application/json' || MEDIA_TYPES.includes(name)) && quality > (best?.quality ?? 0)) best = { type: name, quality };
  }
  return best && best.type !== 'application/json' && best.quality >= wildcard ? best.type : undefined;
}

/** \`isFile\`: requests whose body is a file to keep as it is. */
export function useMessagePack(fastify: FastifyInstance, isFile: (request: FastifyRequest) => boolean = () => false): void {
  // The body limit of the server applies before this runs, and the validation of the handlers after it.
  fastify.addContentTypeParser(MEDIA_TYPES, { parseAs: 'buffer' }, (request, body, done) => {
    const bytes = body as Buffer;
    if (isFile(request)) { done(null, bytes); return; }
    let value: unknown;
    try {
      value = decodeMessagePack(bytes);
    } catch (error) {
      done(Object.assign(error instanceof Error ? error : new Error('Invalid MessagePack'), { statusCode: 400 }), undefined);
      return;
    }
    done(null, value);
  });
  // Called for values only, not for text, files and streams.
  fastify.addHook('preSerialization', (request, reply, payload, done) => {
    if (/^application\\/json\\b/.test(String(reply.getHeader('content-type') ?? ''))) {
      const vary = reply.getHeader('vary');
      void reply.header('vary', vary === undefined ? 'Accept' : \`\${String(vary)}, Accept\`);
      const type = messagePackFor(request.headers.accept);
      if (type !== undefined) {
        void reply.header('content-type', type);
        // Fastify sends a Buffer as it is; its type names text only.
        void reply.serializer((value: unknown) => Buffer.from(encodeMessagePack(value).buffer) as unknown as string);
      }
    }
    done(null, payload);
  });
}
`);
}
