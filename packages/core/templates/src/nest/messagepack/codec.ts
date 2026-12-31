import { GENERATED_TS, file } from '../shared/code.js';

/**
 * The MessagePack codec (ADR 0075), for the API and for the SDK. It knows exactly what JSON knows, so a value means the
 * same in both formats, and it has no dependency: apps/api/src/common/messagepack/codec.generated.ts and
 * packages/contracts/src/sdk/messagepack.generated.ts.
 */
export function messagePackCodec(): string {
  return file(`${GENERATED_TS}
// MessagePack (https://msgpack.org) limited to what JSON can say (ADR 0075): null, booleans, numbers, text, lists and maps
// with text keys. Binary data and extension types are refused, as are numbers that JavaScript would round.

/** Deepest nesting that is read. */
const MAX_DEPTH = 100;

export class MessagePackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MessagePackError';
  }
}

class Writer {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  private length = 0;
  private readonly text = new TextEncoder();

  result(): Uint8Array<ArrayBuffer> {
    return this.bytes.slice(0, this.length);
  }

  /** Writes what JSON.stringify would write for the same value. \`key\`: where the value is, for its toJSON(). */
  value(input: unknown, key: string): void {
    this.write(plain(input, key));
  }

  private write(value: unknown): void {
    switch (typeof value) {
      case 'boolean': this.byte(value ? 0xc3 : 0xc2); return;
      case 'number': this.number(value); return;
      case 'string': this.string(value); return;
      case 'object': break;
      case 'bigint': throw new TypeError('A bigint has no JSON form');
      default: this.byte(0xc0); return;
    }
    if (value === null) { this.byte(0xc0); return; }
    if (Array.isArray(value)) {
      this.size(value.length, 0x90, 0xdc);
      value.forEach((item: unknown, i) => { this.value(item, String(i)); });
      return;
    }
    const entries = Object.entries(value).map(([name, item]) => [name, plain(item, name)] as const).filter(([, item]) => written(item));
    this.size(entries.length, 0x80, 0xde);
    for (const [name, item] of entries) { this.string(name); this.write(item); }
  }

  private number(value: number): void {
    if (!Number.isFinite(value)) { this.byte(0xc0); return; }
    if (!Number.isSafeInteger(value)) { const at = this.reserve(9); this.view.setUint8(at, 0xcb); this.view.setFloat64(at + 1, value); return; }
    if (value >= 0) {
      if (value < 0x80) { this.byte(value); return; }
      if (value <= 0xff) { const at = this.reserve(2); this.view.setUint8(at, 0xcc); this.view.setUint8(at + 1, value); return; }
      if (value <= 0xffff) { const at = this.reserve(3); this.view.setUint8(at, 0xcd); this.view.setUint16(at + 1, value); return; }
      if (value <= 0xffff_ffff) { const at = this.reserve(5); this.view.setUint8(at, 0xce); this.view.setUint32(at + 1, value); return; }
      const at = this.reserve(9); this.view.setUint8(at, 0xcf); this.view.setBigUint64(at + 1, BigInt(value));
      return;
    }
    if (value >= -0x20) { this.byte(value & 0xff); return; }
    if (value >= -0x80) { const at = this.reserve(2); this.view.setUint8(at, 0xd0); this.view.setInt8(at + 1, value); return; }
    if (value >= -0x8000) { const at = this.reserve(3); this.view.setUint8(at, 0xd1); this.view.setInt16(at + 1, value); return; }
    if (value >= -0x8000_0000) { const at = this.reserve(5); this.view.setUint8(at, 0xd2); this.view.setInt32(at + 1, value); return; }
    const at = this.reserve(9); this.view.setUint8(at, 0xd3); this.view.setBigInt64(at + 1, BigInt(value));
  }

  private string(value: string): void {
    if (value.length <= 0xff && this.ascii(value)) return;
    const utf8 = this.text.encode(value);
    if (utf8.length < 0x20) this.byte(0xa0 | utf8.length);
    else if (utf8.length <= 0xff) { const at = this.reserve(2); this.view.setUint8(at, 0xd9); this.view.setUint8(at + 1, utf8.length); }
    else this.long(utf8.length, 0xda);
    const at = this.reserve(utf8.length);
    this.bytes.set(utf8, at);
  }

  /** Most text is short and plain, and then writing it here is ten times as fast as the encoder. False: nothing was written. */
  private ascii(value: string): boolean {
    const count = value.length;
    const start = this.reserve(count + (count < 0x20 ? 1 : 2));
    let at = start;
    if (count < 0x20) this.bytes[at++] = 0xa0 | count;
    else { this.bytes[at++] = 0xd9; this.bytes[at++] = count; }
    for (let i = 0; i < count; i++) {
      const code = value.charCodeAt(i);
      if (code >= 0x80) { this.length = start; return false; }
      this.bytes[at++] = code;
    }
    return true;
  }

  /** The head of a list or a map: up to 15 items in one byte. */
  private size(count: number, fixed: number, wide: number): void {
    if (count < 0x10) this.byte(fixed | count);
    else this.long(count, wide);
  }

  /** \`type\` is followed by a 16-bit length, the next type by a 32-bit one. */
  private long(count: number, type: number): void {
    if (count <= 0xffff) { const at = this.reserve(3); this.view.setUint8(at, type); this.view.setUint16(at + 1, count); return; }
    const at = this.reserve(5); this.view.setUint8(at, type + 1); this.view.setUint32(at + 1, count);
  }

  private byte(value: number): void {
    const at = this.reserve(1);
    this.view.setUint8(at, value);
  }

  /** Makes room, which can replace \`bytes\` and \`view\`: call it before using them. */
  private reserve(count: number): number {
    const at = this.length;
    this.length += count;
    if (this.length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.length, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return at;
  }
}

/** The value that JSON writes: toJSON() (dates become ISO text) and boxed values are resolved. */
function plain(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const json = (value as { toJSON?: unknown }).toJSON;
  const out: unknown = typeof json === 'function' ? (json as (this: unknown, key: string) => unknown).call(value, key) : value;
  return out instanceof Number || out instanceof String || out instanceof Boolean ? out.valueOf() : out;
}

/** JSON leaves these out of an object. */
const written = (value: unknown): boolean => value !== undefined && typeof value !== 'function' && typeof value !== 'symbol';

class Reader {
  private at = 0;
  private readonly view: DataView;
  private readonly text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  end(): void {
    if (this.at !== this.bytes.length) throw new MessagePackError('There is more after the value');
  }

  value(depth: number): unknown {
    const type = this.view.getUint8(this.take(1));
    if (type < 0x80) return type;
    if (type < 0x90) return this.map(type & 0x0f, depth);
    if (type < 0xa0) return this.list(type & 0x0f, depth);
    if (type < 0xc0) return this.string(type & 0x1f);
    if (type >= 0xe0) return type - 0x100;
    switch (type) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xca: return finite(this.view.getFloat32(this.take(4)));
      case 0xcb: return finite(this.view.getFloat64(this.take(8)));
      case 0xcc: return this.view.getUint8(this.take(1));
      case 0xcd: return this.view.getUint16(this.take(2));
      case 0xce: return this.view.getUint32(this.take(4));
      case 0xcf: return exact(this.view.getBigUint64(this.take(8)));
      case 0xd0: return this.view.getInt8(this.take(1));
      case 0xd1: return this.view.getInt16(this.take(2));
      case 0xd2: return this.view.getInt32(this.take(4));
      case 0xd3: return exact(this.view.getBigInt64(this.take(8)));
      case 0xd9: return this.string(this.view.getUint8(this.take(1)));
      case 0xda: return this.string(this.view.getUint16(this.take(2)));
      case 0xdb: return this.string(this.view.getUint32(this.take(4)));
      case 0xdc: return this.list(this.view.getUint16(this.take(2)), depth);
      case 0xdd: return this.list(this.view.getUint32(this.take(4)), depth);
      case 0xde: return this.map(this.view.getUint16(this.take(2)), depth);
      case 0xdf: return this.map(this.view.getUint32(this.take(4)), depth);
      default: throw new MessagePackError('Binary data and extension types are not supported');
    }
  }

  /** Room is never reserved for a length that a message only claims: items are added as they are read. */
  private list(count: number, depth: number): unknown[] {
    if (depth >= MAX_DEPTH) throw new MessagePackError('Nested too deeply');
    const out: unknown[] = [];
    for (let i = 0; i < count; i++) out.push(this.value(depth + 1));
    return out;
  }

  private map(count: number, depth: number): Record<string, unknown> {
    if (depth >= MAX_DEPTH) throw new MessagePackError('Nested too deeply');
    const out: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) {
      const key = this.value(depth + 1);
      if (typeof key !== 'string') throw new MessagePackError('Only text can be a key');
      const value = this.value(depth + 1);
      // The JSON parser of the server refuses the same two, because they can change objects that they are copied to.
      if (key === '__proto__' || (key === 'constructor' && typeof value === 'object' && value !== null && Object.hasOwn(value, 'prototype'))) {
        throw new MessagePackError('This key is not allowed');
      }
      out[key] = value;
    }
    return out;
  }

  private string(length: number): string {
    const at = this.take(length);
    try {
      return this.text.decode(this.bytes.subarray(at, at + length));
    } catch {
      throw new MessagePackError('Text is not valid UTF-8');
    }
  }

  private take(count: number): number {
    const at = this.at;
    if (count > this.bytes.length - at) throw new MessagePackError('The message ends too early');
    this.at += count;
    return at;
  }
}

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new MessagePackError('Not a finite number');
  return value;
}

function exact(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new MessagePackError('A number this large must be sent as text');
  return number;
}

export function encodeMessagePack(value: unknown): Uint8Array<ArrayBuffer> {
  const writer = new Writer();
  writer.value(value, '');
  return writer.result();
}

/** Reads exactly one value; throws a MessagePackError for anything else. */
export function decodeMessagePack(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes);
  const value = reader.value(0);
  reader.end();
  return value;
}
`);
}
