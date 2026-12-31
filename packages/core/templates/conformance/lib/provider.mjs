// A stand-in for the provider of a language model (ADR 0076). It keeps what the service sends, and answers what a test says.
import { createServer } from 'node:http';

const message = (content, stop) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });
const completion = (content, stop = 'stop') => ({ model: 'stand-in', choices: [{ finish_reason: stop, message: { role: 'assistant', ...content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

/** How each provider is asked, and how it words its answers. */
const WORDINGS = {
  anthropic: {
    base: '', path: '/v1/messages',
    told: body => [...body.system.map(part => part.text), body.messages.at(-1).content].map(part => (Array.isArray(part) ? part.map(block => block.text).join('') : part)),
    schema: body => body.output_config.format.schema,
    says: text => message([{ type: 'text', text }], 'end_turn'),
    declined: message([], 'refusal'),
    cut: message([{ type: 'text', text: '{' }], 'max_tokens'),
  },
  'openai-compatible': {
    base: '/v1', path: '/v1/chat/completions',
    told: body => body.messages.map(({ content }) => content),
    schema: body => body.response_format.json_schema.schema,
    says: text => completion({ content: text }),
    declined: completion({ content: null, refusal: 'No.' }),
    cut: completion({ content: '{' }, 'length'),
  },
};

export const KEY = 'conformance-key';

/** The settings with which the service asks the stand-in on this port. */
export const providerSettings = (provider, port) => ({ AI_BASE_URL: `http://127.0.0.1:${port}${WORDINGS[provider].base}`, AI_API_KEY: KEY, AI_MODEL: 'stand-in', AI_TIMEOUT_MS: '1500', AI_CONCURRENCY: '2', AI_REQUESTS_PER_MINUTE: '1000' });

export class Provider {
  constructor(name) {
    this.wording = WORDINGS[name];
    this.reset();
    this.server = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(text);
      this.asked.push({ path: request.url.split('?')[0], headers: request.headers, text, told: this.wording.told(body), schema: this.wording.schema(body) });
      const next = this.next.shift() ?? { status: 500, text: '{}' };
      if (next.silent) return;
      response.writeHead(next.status ?? 200, { 'content-type': 'application/json', ...next.headers }).end(next.text);
    });
  }

  listen(port) {
    return new Promise((resolve, reject) => { this.server.once('error', reject).listen(port, '127.0.0.1', resolve); });
  }

  close() {
    this.server.closeAllConnections();
    return new Promise(resolve => { this.server.close(resolve); });
  }

  reset() {
    this.asked = [];
    this.next = [];
  }

  /** What the model answers next, one after the other. */
  says(...texts) {
    this.next.push(...texts.map(text => ({ text: JSON.stringify(this.wording.says(text)) })));
  }

  /** Answers over HTTP, whatever a provider would really say. */
  answers(...answers) {
    this.next.push(...answers);
  }

  get declined() { return { text: JSON.stringify(this.wording.declined) }; }
  get cut() { return { text: JSON.stringify(this.wording.cut) }; }
}
