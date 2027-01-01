// A stand-in for the services that own records which this one points at (ADR 0035). The id says what it answers: a made-up
// one belongs to a record that exists, and answering(404) is an id that nobody knows.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createSecondServer } from 'node:http2';

/** The id of a record for which the owner answers with this HTTP status, or with what it means in gRPC. */
export const answering = status => `a5ca0${status}${randomUUID().slice(8)}`;
const statusOf = id => Number(/^a5ca0(\d{3})-/.exec(id)?.[1] ?? 200);
const GRPC = { 200: 0, 400: 3, 401: 16, 403: 7, 404: 5, 500: 13, 503: 14 };

/** The settings that send the checks to the stand-in on this port. */
export const ownerSettings = (remote, port) => ({
  ...Object.fromEntries(remote.owners.flatMap(o => [[o.url, `http://127.0.0.1:${port}`], [o.address, `127.0.0.1:${port}`]])),
  REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK: 'true',
});

/** Starts it. The next port tells what it was asked since the last time: [{ path, id, headers }]. */
export async function startOwner(remote, port) {
  let asked = [];
  const note = (path, id, { authorization, traceparent, 'x-request-id': requestId }) => {
    asked.push({ path, id, headers: { authorization, traceparent, requestId } });
    return statusOf(id);
  };
  const rest = (request, response) => {
    const at = request.url.lastIndexOf('/');
    response.writeHead(note(request.url.slice(0, at), request.url.slice(at + 1), request.headers), { 'content-type': 'application/json' }).end('{}');
  };
  const rpc = (stream, headers) => {
    const parts = [];
    stream.on('error', () => undefined).on('data', part => parts.push(part)).on('end', () => {
      const frame = Buffer.concat(parts);
      // The request is one frame of five bytes and a message with one short text, whose own two bytes come first.
      const status = GRPC[note(headers[':path'], frame.subarray(7).toString('utf8'), headers)];
      stream.respond({ ':status': 200, 'content-type': 'application/grpc+proto' }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status) }));
      // The answer is a record of which only the id, its first field, is told.
      stream.end(status === 0 ? frame : undefined);
    });
  };
  const sessions = new Set();
  const owner = remote.grpc ? createSecondServer().on('stream', rpc).on('session', session => {
    sessions.add(session);
    session.on('error', () => undefined).on('close', () => sessions.delete(session));
  }) : createServer(rest);
  const log = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json').end(JSON.stringify(asked));
    asked = [];
  });
  const close = () => {
    for (const server of [owner, log]) server.close();
    for (const session of sessions) session.destroy();
    owner.closeAllConnections?.();
    log.closeAllConnections();
  };
  try {
    for (const [server, on] of [[owner, port], [log, port + 1]]) await new Promise((resolve, reject) => { server.once('error', reject).listen(on, '127.0.0.1', resolve); });
  } catch (error) {
    close();
    throw error;
  }
  return close;
}
