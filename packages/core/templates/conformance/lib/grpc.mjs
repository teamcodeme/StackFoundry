// A small gRPC client (ADR 0037): protobuf messages as the model describes them, over HTTP/2 or as gRPC-Web (ADR 0051).
import { connect, constants } from 'node:http2';
import { model } from './api.mjs';

export const STATUS = { OK: 0, INVALID_ARGUMENT: 3, NOT_FOUND: 5, PERMISSION_DENIED: 7, RESOURCE_EXHAUSTED: 8, UNIMPLEMENTED: 12, UNAUTHENTICATED: 16 };
export const HEALTH = 'grpc.health.v1.Health';

const messages = {
  ...model.grpc?.messages,
  HealthCheckRequest: [{ name: 'service', type: 'string', id: 1 }],
  HealthCheckResponse: [{ name: 'status', type: 'int32', id: 1 }],
};
const methods = new Map([
  ...(model.grpc?.methods ?? []).map(m => [`/${model.grpc.service}/${m.name}`, m]),
  [`/${HEALTH}/Check`, { request: 'HealthCheckRequest', response: 'HealthCheckResponse' }],
]);

function varint(value) {
  const bytes = [];
  let rest = BigInt.asUintN(64, BigInt(value));
  for (; rest > 127n; rest >>= 7n) bytes.push(Number(rest & 127n) | 128);
  return Buffer.from([...bytes, Number(rest)]);
}

/** The bytes of a request, whose fields are texts and whole numbers. */
export function encode(type, message) {
  return Buffer.concat(messages[type].filter(f => message[f.name] !== undefined).flatMap(f => {
    if (f.type !== 'string') return [varint(f.id << 3), varint(message[f.name])];
    const text = Buffer.from(message[f.name]);
    return [varint((f.id << 3) | 2), varint(text.length), text];
  }));
}

/** A message with the fields that its bytes have. Lists are always there, and 64-bit numbers are plain ones. */
export function decode(type, bytes) {
  const fields = messages[type];
  const out = Object.fromEntries(fields.filter(f => f.repeated).map(f => [f.name, []]));
  let at = 0;
  const number = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error(`${type} is cut off`);
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = Number(number());
    const field = fields.find(f => f.id === tag >>> 3);
    if (!field) throw new Error(`${type} has no field ${tag >>> 3}`);
    const value = { 0: number, 1: () => bytes.subarray(at, at += 8).readDoubleLE(), 2: () => { const size = Number(number()); return bytes.subarray(at, at += size); } }[tag & 7]();
    const read = {
      string: () => value.toString('utf8'), double: () => value, bool: () => value === 1n,
      int32: () => Number(BigInt.asIntN(32, value)), int64: () => Number(BigInt.asIntN(64, value)),
    }[field.type] ?? (() => decode(field.type, value));
    if (field.repeated) out[field.name].push(read());
    else out[field.name] = read();
  }
  return out;
}

export function frame(payload, flag = 0) {
  const head = Buffer.alloc(5);
  head[0] = flag;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** Every frame of a body: [flag, bytes]. */
function framesOf(body) {
  const frames = [];
  for (let at = 0; at < body.length;) {
    const end = at + 5 + body.readUInt32BE(at + 1);
    frames.push([body[at], body.subarray(at + 5, end)]);
    at = end;
  }
  return frames;
}

const requestOf = (path, message) => frame(Buffer.isBuffer(message) ? message : encode(methods.get(path)?.request ?? 'HealthCheckRequest', message));
const answerOf = (path, status, details, bytes) => ({ status: Number(status), details: Number(status) === STATUS.OK ? '' : decodeURIComponent(details ?? ''), message: bytes && decode(methods.get(path).response, bytes) });

/** Calls methods on one connection: { status, details, message }. */
export class Channel {
  constructor(url = process.env.CONFORMANCE_GRPC_URL) {
    this.session = connect(url);
    // A failure reaches the call that it belongs to.
    this.session.on('error', () => undefined);
  }

  call(path, message = {}, metadata = {}) {
    return new Promise((resolve, reject) => {
      const stream = this.session.request({ ':method': 'POST', ':path': path, 'content-type': 'application/grpc+proto', te: 'trailers', ...metadata });
      const parts = [];
      let ended = {};
      const note = headers => { if (headers['grpc-status'] !== undefined) ended = headers; };
      stream.on('response', note).on('trailers', note).on('data', part => parts.push(part));
      stream.on('error', error => { if (ended['grpc-status'] === undefined) reject(error); });
      stream.on('close', () => {
        if (ended['grpc-status'] === undefined) return reject(new Error(`${path} ended without a status`));
        return resolve(answerOf(path, ended['grpc-status'], ended['grpc-message'], framesOf(Buffer.concat(parts))[0]?.[1]));
      });
      stream.end(requestOf(path, message));
    });
  }

  close() {
    this.session.close();
    this.session.destroy(undefined, constants.NGHTTP2_NO_ERROR);
  }
}

/** The same call from a browser: { http, type, status, details, message }. `body` is sent instead of the message. */
export async function callWeb(path, message = {}, metadata = {}, { text = false, body } = {}) {
  const type = `application/grpc-web${text ? '-text' : ''}+proto`;
  const sent = body ?? requestOf(path, message);
  const answer = await fetch(`${process.env.CONFORMANCE_URL}/api/grpc-web${path}`, { method: 'POST', headers: { 'content-type': type, ...metadata }, body: text ? sent.toString('base64') : sent });
  const bytes = Buffer.from(await answer.arrayBuffer());
  const about = { http: answer.status, type: answer.headers.get('content-type') };
  if (!about.type?.startsWith('application/grpc-web')) return about;
  const frames = framesOf(text ? Buffer.from(bytes.toString('ascii'), 'base64') : bytes);
  const end = Object.fromEntries(frames.find(([flag]) => flag === 0x80)[1].toString('utf8').split('\r\n').filter(Boolean).map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
  return { ...about, ...answerOf(path, end['grpc-status'], end['grpc-message'], frames.find(([flag]) => flag === 0)?.[1]) };
}
