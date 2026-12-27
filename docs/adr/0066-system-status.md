# ADR 0066: Live system status for administrators

- Status: Accepted (Diya asked for the features in the go-duck summary to be covered, 2026-12-27)
- Date: 2026-12-27
- Phase: P5
- Extends: [ADR 0032](0032-observability-metrics.md)

## Decision

1. **One answer, or a stream of it.** `GET /api/admin/status` returns the load of the instance, its requests of the last
   minute and the state of each service it depends on. `GET /api/admin/status/stream` sends the same every two seconds as
   server-sent events of type `status`.
2. **With tenants it is `/api/platform/status`**, for the platform role only. The infrastructure is shared, so its load
   would tell one tenant's administrator about the others.
3. **It describes the instance that answers**, named by a random `instance`. History, all instances together and alerts
   stay with Prometheus. This API is for looking at a running system without a monitoring stack.
4. **Asking is cheap.** The services are asked at most once every two seconds, however many people watch, and get two
   seconds to answer. Nothing is asked while nobody watches.
5. **Health probes do not change.** A dead cache makes the status `degraded`, but must not make Kubernetes restart the API.
6. **The fields are the same in every language.** `longestPauseMs` is the longest time the process answered nobody: the
   event loop delay in Node.js, the garbage collector pause elsewhere.
7. **Not on serverless targets**, where an instance is frozen between requests and its load says nothing.

## Security

| Threat | Control |
| --- | --- |
| Elevation: a user or tenant administrator reads it | Own permission `admin:status` or `platform:status`, denied by default, refusals audited, tested |
| Information disclosure: reconnaissance from the answer | No addresses, versions, credentials, error texts, users or tenants; a failing service is only `down` |
| Denial of service: many streams | At most 20 streams for each instance, and one shared look at the services |
| A role that was taken away keeps its stream | A stream ends after 15 minutes or when the token expires, whichever is first |

It stores nothing, so there is nothing to back up.
