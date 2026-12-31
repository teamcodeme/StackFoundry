// A small client for Redis and Valkey, to look into the cache of the service from outside.
import { connect } from 'node:net';

/** One reply that starts at `at`: [value, where the next one starts]. */
function parse(bytes, at) {
  const end = bytes.indexOf('\r\n', at);
  if (end < 0) throw new Error('The reply is cut off.');
  const kind = String.fromCharCode(bytes[at]);
  const line = bytes.toString('utf8', at + 1, end);
  const next = end + 2;
  if (kind === '-') throw new Error(line);
  if (kind === '$') return line === '-1' ? [null, next] : [bytes.toString('utf8', next, next + Number(line)), next + Number(line) + 2];
  if (kind !== '*') return [kind === ':' ? Number(line) : line, next];
  const items = [];
  let position = next;
  for (let i = 0; i < Number(line); i += 1) {
    const [item, after] = parse(bytes, position);
    items.push(item);
    position = after;
  }
  return [items, position];
}

/** Sends commands to the server of a redis:// address and returns their replies. */
export async function ask(address, ...commands) {
  const { hostname, port, username, password, pathname } = new URL(address);
  const first = [];
  if (password) first.push(['AUTH', ...(username ? [decodeURIComponent(username)] : []), decodeURIComponent(password)]);
  if (pathname.length > 1) first.push(['SELECT', pathname.slice(1)]);
  const all = [...first, ...commands, ['QUIT']];
  const socket = connect(Number(port || 6379), hostname);
  socket.setTimeout(10_000, () => socket.destroy(new Error('The cache does not answer.')));
  socket.write(all.map(words => `*${words.length}\r\n${words.map(word => `$${Buffer.byteLength(word)}\r\n${word}\r\n`).join('')}`).join(''));
  const chunks = [];
  for await (const chunk of socket) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const replies = [];
  for (let at = 0; replies.length < all.length;) {
    const [reply, next] = parse(bytes, at);
    replies.push(reply);
    at = next;
  }
  return replies.slice(first.length, -1);
}
