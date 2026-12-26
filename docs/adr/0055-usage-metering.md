# ADR 0055: Usage metering

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: hierarchical metering)

## Context

Multi-tenant products bill or limit tenants by use, and single-tenant teams want to know which callers and routes
carry the load. Prometheus metrics (ADR 0032) count requests by route, but they are not per tenant or per caller,
and they are not kept long enough to bill. go-duck has hierarchical metering. StackFoundry needs usage numbers that
are durable, cheap to collect, and safe to show to the right people only.

## Decision

`observability.metering: true` (default off) counts every API request in a `usage_counter` table, one row per
hour, tenant (multi-tenant projects), caller and route.

- **Collection.** A Fastify `onResponse` hook calls `UsageMeter.record(route, status, duration, context)`. The route is
  the route template (`GET /api/products/:id`), never the raw URL, so ids and random paths cannot grow the table;
  unmatched paths share one `unmatched` counter. Health probes are not counted.
- **What is trusted.** The caller is the subject of a verified token and the tenant is the one the guards verified
  the caller is a member of. A tenant header alone never charges that tenant: such requests count under no tenant
  (the nil UUID).
- **Cheap writes.** Counts are kept in memory and written every `METERING_FLUSH_MS` (default 10 s), on shutdown, and
  when 10,000 distinct counters are waiting, with one `INSERT ... SELECT unnest(...) ON CONFLICT DO UPDATE` that
  adds to the hour's row. A failed write keeps the counts for the next flush and logs an error. A request never waits
  for metering.
- **Retention.** Rows older than `METERING_RETENTION_DAYS` (default 400) are deleted at most once an hour.
- **Reports.** `GET /api/admin/usage?from&to&groupBy=route|subject|hour` (permission `admin:usage`, `ROLE_ADMIN`)
  returns the totals, client errors, server errors and mean duration, at most 1,000 groups, for a range of at most
  400 days (default: the last 24 hours). In multi-tenant projects it shows the selected tenant only, and
  `GET /api/platform/usage?groupBy=tenant|route|subject|hour&tenant=<id>` (permission `platform:usage`, platform role
  only) shows every tenant. Reports flush first, so they include the latest requests. Every report read is audited.
- **Contract.** Both routes and the `UsageReport` schema are in the OpenAPI contract.
- **Disaster recovery.** `usage_counter` is in the backup like every table, and restore drills check it exists.
  Counts not yet flushed when a process crashes are lost (at most one flush interval); billing should allow for that.
- **Refused** with `deployment.serverless`: frozen Lambda instances would lose the in-memory counts.

## Security (STRIDE)

| Threat | Risk | Control |
| --- | --- | --- |
| Spoofing | Charging another tenant with a forged tenant header | Only the guard-verified tenant is used; the generated test checks that a header alone charges nothing |
| Tampering | Inflating counts through crafted URLs | Route templates only; one shared counter for unmatched paths |
| Repudiation | Disputed usage | Counts per verified subject; report reads are audited |
| Information disclosure | A tenant seeing another tenant's usage | Tenant report filtered to the verified tenant; cross-tenant report needs the platform role |
| Denial of service | Memory or table growth | 10,000-counter cap with early flush, hourly buckets, retention purge, 1,000-group report limit, 400-day range limit |
| Elevation of privilege | Non-admins reading usage | `admin:usage` and `platform:usage` permissions, deny by default |

## Consequences

- Teams get per-tenant, per-caller and per-route usage without an extra service.
- Counts can lag by one flush interval and can lose that interval on a crash.
- Quotas that block requests by usage, and exports to billing systems, can build on this table later.
