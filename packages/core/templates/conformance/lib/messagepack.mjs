// MessagePack for JSON values, written from the specification and not from the service, so that both must agree with it.
export const TYPE = 'application/msgpack';

/** The bytes of a value, always with the smallest header. */
export function encode(value) {
  if (value === null) return Buffer.of(0xc0);
  if (typeof value === 'boolean') return Buffer.of(value ? 0xc3 : 0xc2);
  if (typeof value === 'number') return encodeNumber(value);
  if (typeof value === 'string') {
    const text = Buffer.from(value);
    return Buffer.concat([text.length < 32 ? Buffer.of(0xa0 | text.length) : sized(text.length, [[0xd9, 1], [0xda, 2], [0xdb, 4]]), text]);
  }
  if (Array.isArray(value)) return Buffer.concat([value.length < 16 ? Buffer.of(0x90 | value.length) : sized(value.length, [[0xdc, 2], [0xdd, 4]]), ...value.map(encode)]);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return Buffer.concat([entries.length < 16 ? Buffer.of(0x80 | entries.length) : sized(entries.length, [[0xde, 2], [0xdf, 4]]), ...entries.flatMap(([key, item]) => [encode(key), encode(item)])]);
}

function sized(length, headers) {
  const [code, width] = headers.find(([, bytes]) => length < 256 ** bytes);
  const out = Buffer.alloc(1 + width, code);
  out.writeUIntBE(length, 1, width);
  return out;
}

function encodeNumber(value) {
  if (Number.isInteger(value) && value >= 0 && value < 128) return Buffer.of(value);
  if (Number.isInteger(value) && Math.abs(value) < 2 ** 31) {
    const out = Buffer.alloc(5, 0xd2);
    out.writeInt32BE(value, 1);
    return out;
  }
  const out = Buffer.alloc(9, 0xcb);
  out.writeDoubleBE(value, 1);
  return out;
}

/** The value in the bytes. Fails when there is more, or less, than one. */
export function decode(bytes) {
  let at = 0;
  const take = length => {
    if (at + length > bytes.length) throw new Error('The MessagePack answer is cut off.');
    at += length;
    return bytes.subarray(at - length, at);
  };
  const unsigned = width => (width === 8 ? Number(take(8).readBigUInt64BE()) : take(width).readUIntBE(0, width));
  const signed = width => (width === 8 ? Number(take(8).readBigInt64BE()) : take(width).readIntBE(0, width));
  const text = length => take(length).toString('utf8');
  const list = length => Array.from({ length }, () => read());
  const map = length => Object.fromEntries(Array.from({ length }, () => [read(), read()]));
  const read = () => {
    const code = unsigned(1);
    if (code < 0x80) return code;
    if (code < 0x90) return map(code & 0x0f);
    if (code < 0xa0) return list(code & 0x0f);
    if (code < 0xc0) return text(code & 0x1f);
    if (code >= 0xe0) return code - 256;
    switch (code) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xca: return take(4).readFloatBE();
      case 0xcb: return take(8).readDoubleBE();
      case 0xcc: case 0xcd: case 0xce: case 0xcf: return unsigned(2 ** (code - 0xcc));
      case 0xd0: case 0xd1: case 0xd2: case 0xd3: return signed(2 ** (code - 0xd0));
      case 0xd9: case 0xda: case 0xdb: return text(unsigned(2 ** (code - 0xd9)));
      case 0xdc: case 0xdd: return list(unsigned(2 ** (code - 0xdb)));
      case 0xde: case 0xdf: return map(unsigned(2 ** (code - 0xdd)));
      default: throw new Error(`The MessagePack answer has a value of type 0x${code.toString(16)}, which JSON does not have.`);
    }
  };
  const value = read();
  if (at !== bytes.length) throw new Error('The MessagePack answer has more than one value.');
  return value;
}
