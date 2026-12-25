# ADR 0041 — Live events over WebSocket (Phase 5)

Status: proposed, 2026-12-25 (Phase 5). Builds on ADRs 0031 (outbox, live events as SSE) and 0038 (resume). Part of
issue #38.

## Context
`GET /api/events` streams change events as server-sent events. Some clients want a WebSocket instead (one socket
next to other real-time traffic, client libraries that only speak WebSocket, proxies that buffer SSE). Browsers cannot
set an `Authorization` header on a WebSocket, and a bearer token in the URL ends up in access logs and browser history.
Nest's guards do not run for WebSocket upgrades, so the socket must not re-implement the access checks.

## Decision
1. **One feed, two transports.** The access decision (resources the caller may read in full, the tenant), the
   connection limits (`MESSAGING_SSE_MAX_*`), the hold-and-replay resume and the lifetime (`MESSAGING_SSE_MAX_SECONDS`
   or token expiry) move into `LiveFeed` (`live-feed.generated.ts`), used by the SSE controller and the socket.
2. **Single-use tickets.** `POST /api/events/tickets` (permission `events:read`, normal guards) returns a 32-byte random
   ticket valid for 30 s, carrying the feed view decided by that request. Only its SHA-256 is stored, in the platform
   table `event_ticket`, so it works on any API replica. Redeeming deletes it (`DELETE ... RETURNING` in a CTE).
3. **Socket protocol.** `wss://<host>/api/events/ws`. The client sends one JSON message within 5 s:
   `{"ticket": "...", "lastEventId": "..."}` (resume optional). The server sends `ready`, then `event` and `resync`
   messages and never reads again. Close codes: 4400 bad request, 4401 bad or used ticket, 4429 too many streams,
   4000 lifetime reached (new ticket, resume), 1013 broker unavailable or client too slow.
4. **Hardening.** Messages from the client are capped at 4 KB, compression is off, a client with more than 1 MB
   unsent is disconnected (it can resume), pings every 25 s drop dead peers, and browsers must come from
   `CORS_ORIGINS` or the same host (clients without `Origin` are allowed: the ticket is the authentication).
5. **Web front ends.** The generated nginx passes the upgrade through for `/api/events/ws`; CSP `connect-src 'self'`
   already covers same-origin `wss:`.

## Verification
The generated messaging test opens the socket against a real broker: a malformed and a reused ticket are refused
(4401), a ticket needs `events:read` (403), events reach the socket, any client message closes it (4400), a resume
from `lastEventId` replays only what came after, and a foreign `Origin` is refused before the upgrade.

## Consequences
Clients choose SSE or WebSocket with the same access rules and resume. Tickets add one small table; expired ones are
deleted when new ones are issued. Not covered: the Next.js front end (its proxy does not pass upgrades; connect to the
API host directly) and the microservice gateway, which does not route `/api/events` yet.
