# ADR 0030 — Standby databases and cluster-loss recovery (Phase 5, part 4)

Status: proposed, 2026-12-17 (Phase 5). Builds on ADRs 0010 (disaster recovery baseline), 0016 (point-in-time
recovery) and 0029 (Kubernetes). Closes issue #41.

## Context
The roadmap promises warm and hot standby, multi-region and cluster-loss recovery for Phase 5, and the critical tier
(RPO 5m, RTO 30m) already requires `disasterRecovery.standby: warm | hot` in the config, but nothing was generated for
it. Restoring from backups alone cannot meet a 30 minute RTO for larger databases, and a Kubernetes cluster can be lost
as a whole (control plane, etcd, a region).

## Decision
1. **Streaming replication, one physical slot.** With a standby the primary gets `wal_level=replica`, WAL senders, a
   replication slot `standby_1` and `max_slot_wal_keep_size=4GB` (a standby that is down for long is invalidated rather
   than filling the primary disk). `infrastructure/docker/postgres-standby-init.generated.sh` (idempotent, mounted as a
   second init script and runnable by hand on an existing database) creates `replicator` with `REPLICATION` only and a
   `host replication replicator all scram-sha-256` rule; `REPLICATION_PASSWORD` is required when a standby is
   configured. The kind test databases do not run it, so they hold no unused slot.
2. **`postgres-standby` compose service.** On an empty volume it runs `pg_basebackup -X stream -S standby_1` and
   writes `standby.signal`; the connection string (with the password) goes into `standby.conf` in the 0700 data
   directory, included from `postgresql.auto.conf`, never into the process arguments or the compose file. It starts
   with the primary's server settings (pg_basebackup does not copy command-line settings) and the same WAL archive, so
   after a promotion it archives WAL on the new timeline and point-in-time recovery keeps working. Warm means
   `hot_standby=off` (no queries; healthy while it refuses connections), hot means read-only queries. Production runs
   it on another host or zone; the files are the same.
3. **Operational scripts, refusals by default.** `standby-status.generated.sh` reads `pg_stat_replication` on the
   primary and prints one JSON line; it exits 1 when the standby is missing, not streaming or behind the RPO, so it
   works as a monitoring check. `promote-standby.generated.sh` refuses without `CONFIRM_PROMOTE=yes` (the operator must
   fence the old primary first; two primaries diverge), promotes a data directory or the compose service, and prints
   the next steps. Runbook `failover.md`; `region-loss.md` links it.
4. **Tested, not documented only.** Generated `tests/generated/disaster-recovery/standby.test.ts` creates a primary and
   a standby with the configured mode from `PG_BIN`, runs the status script (lag within the RPO), kills the primary
   with an immediate stop, checks that the promote script refuses without confirmation, promotes, and checks that all
   committed rows are there, the server takes writes, and the failover time is within the RTO. CI already requires
   every DR test to run (`# skipped 0`), so the demo-store fixture (`standby: warm`) proves it on every change. With
   `standby: none` the test checks that the scripts say so instead of pretending.
5. **Cluster loss on Kubernetes.** The cluster holds no state of its own (ADR 0029): recovery is a new cluster, the
   namespace and chart from Git, Secrets from the store, and the databases. `deploy/kind/cluster-loss-drill.generated.sh`
   rehearses it: marker rows, age-encrypted `pg_dump` of every database to the host, `kind delete cluster`, the normal
   `up` script, `pg_restore`, marker and smoke checks, and the achieved RTO against the tier (fails above it). The
   generated workflow and the StackFoundry CI job `generated-kubernetes` run it after the kind deploy.
6. **Velero optional, zones by default.** `backup.velero.enabled=true` renders a Velero `Schedule` for the namespace
   objects on the backup cron with the retention as TTL (Secrets excluded when they are synced from an external
   store). Workloads spread across `topology.kubernetes.io/zone` before hostnames. Multi-region is the same chart in a
   second cluster plus the promoted standby; the guide and runbooks describe the order.

## Consequences
- Critical-tier projects get a standby that is exercised in CI, and the posture diff already treats removing it as a
  weakening that needs `security.acceptReducedSecurity`.
- The compose WAL archive volume was root-owned, so archiving never succeeded in compose (the generated PITR test uses
  its own directories and did not see it). The primary now creates it as postgres, mode 0700.
- The cluster-loss drill dumps tenant databases too (database tenancy, `--create`) and checks a marker in each.
- Out of scope: automatic failover (Patroni or a managed service's own HA is the right tool), cascading replicas,
  synchronous replication, and MongoDB standby (with the MongoDB store, later in Phase 5).

## STRIDE
| Threat | Mitigation |
|---|---|
| Spoofing a replica to read all data | Dedicated REPLICATION-only role, scram-sha-256, separate password; no trust rules |
| Tampering by a second primary (split brain) | Promotion only with `CONFIRM_PROMOTE=yes`; runbook requires fencing; old primary rebuilt as standby |
| Repudiation | Promotion prints timings for the incident record; runbook asks for achieved RPO/RTO |
| Information disclosure | Replication password only in the 0700 data directory and env; drill backups age-encrypted, temp dir 0700 and removed |
| Denial of service (disk full from a dead standby) | `max_slot_wal_keep_size=4GB` bounds retained WAL |
| Elevation of privilege | `replicator` has no superuser, createdb or createrole; Velero schedule excludes externally synced Secrets |
