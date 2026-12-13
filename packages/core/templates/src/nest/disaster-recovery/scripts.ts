import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, file } from '../shared/code.js';
import { pgName } from '../api/migrations.js';

/** Tables a restore must bring back (entity tables, join tables, audit log, migration history). */
export function expectedTables(m: ProjectModel): string[] {
  const t = new Set<string>(['audit_log', 'migrations']);
  for (const e of m.entities) {
    t.add(pgName(e.table));
    for (const r of e.relations) if (r.joinTable) t.add(pgName(r.joinTable.name));
  }
  return [...t].sort();
}

const header = (what: string) => `#!/usr/bin/env bash
${GENERATED_HASH}
# ${what}
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
DR_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="\${BACKUP_DIR:-$DR_DIR/backups}"
PG_DUMP="\${PG_DUMP:-pg_dump}"
PG_RESTORE="\${PG_RESTORE:-pg_restore}"
PSQL="\${PSQL:-psql}"
PG_BASEBACKUP="\${PG_BASEBACKUP:-pg_basebackup}"
log() { printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required"; }
`;

/** disaster-recovery/backup/backup.generated.sh */
export function backupScript(m: ProjectModel): string {
  const tables = m.entities.map(e => pgName(e.table));
  return file(`${header(`Encrypted backup of the ${m.name} database (disaster recovery tier ${m.dr.tier}, RPO ${m.dr.rpo}).`)}
# Usage: backup.generated.sh            logical backup (pg_dump custom format), the default
#        BACKUP_MODE=base backup.generated.sh   physical base backup for point-in-time recovery (with archived WAL)
# Env:   DATABASE_URL (a role that can read everything), BACKUP_AGE_RECIPIENT (age public key; the private key stays offline)
#        BACKUP_S3_URI=s3://bucket/prefix for the offsite immutable copy (S3 Object Lock, COMPLIANCE mode)
: "\${DATABASE_URL:?DATABASE_URL is required}"
: "\${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required: backups are always encrypted}"
RETENTION_DAYS="\${BACKUP_RETENTION_DAYS:-${m.dr.retentionDays}}"
OFFSITE_REQUIRED="${m.dr.offsite ? 'true' : 'false'}" # disasterRecovery.backups.offsite
MODE="\${BACKUP_MODE:-logical}"
need age
need sha256sum
mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${m.name}-$MODE-$stamp"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
started=$(date +%s)

case "$MODE" in
  logical)
    need "$PG_DUMP"
    log "pg_dump -> $name"
    "$PG_DUMP" --dbname="$DATABASE_URL" --format=custom --compress=6 --no-owner --no-privileges --file="$work/payload"
    ;;
  base)
    need "$PG_BASEBACKUP"
    log "pg_basebackup -> $name"
    "$PG_BASEBACKUP" --dbname="$DATABASE_URL" --pgdata="$work/base" --format=tar --gzip --wal-method=stream --checkpoint=fast
    tar -C "$work/base" -cf "$work/payload" .
    ;;
  *) die "BACKUP_MODE must be logical or base" ;;
esac

counts="{}"
if [ "$MODE" = logical ]; then
  need "$PSQL"
  counts="$("$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "SELECT json_object_agg(t, n) FROM (${tables.length ? tables.map(t => `SELECT '${t}' AS t, count(*) AS n FROM \\"${t}\\"`).join(' UNION ALL ') : "SELECT 'audit_log' AS t, count(*) AS n FROM \\\"audit_log\\\""}) s")"
fi

age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$BACKUP_DIR/$name.age" "$work/payload"
sum="$(sha256sum "$BACKUP_DIR/$name.age" | cut -d' ' -f1)"
bytes="$(wc -c < "$BACKUP_DIR/$name.age" | tr -d ' ')"
finished=$(date +%s)
cat > "$BACKUP_DIR/$name.json" <<JSON
{"name":"$name","mode":"$MODE","createdAt":"$(date -u -d "@$started" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u +%Y-%m-%dT%H:%M:%SZ)","createdAtEpoch":$started,"encryption":"age","sha256":"$sum","bytes":$bytes,"durationSeconds":$((finished - started)),"rowCounts":$counts}
JSON
log "encrypted backup written: $BACKUP_DIR/$name.age ($bytes bytes)"

if [ -n "\${BACKUP_S3_URI:-}" ]; then
  need aws
  bucket="\${BACKUP_S3_URI#s3://}"; prefix="\${bucket#*/}"; bucket="\${bucket%%/*}"
  [ "$prefix" = "\${BACKUP_S3_URI#s3://}" ] && prefix=""
  retain="$(date -u -d "+$RETENTION_DAYS days" +%Y-%m-%dT%H:%M:%SZ)"
  for f in "$name.age" "$name.json"; do
    aws s3api put-object --bucket "$bucket" --key "\${prefix:+$prefix/}$f" --body "$BACKUP_DIR/$f" \\
      --object-lock-mode COMPLIANCE --object-lock-retain-until-date "$retain" --checksum-algorithm SHA256 >/dev/null
  done
  log "offsite immutable copy stored until $retain"
elif [ "$OFFSITE_REQUIRED" = true ] && [ "\${BACKUP_REQUIRE_OFFSITE:-true}" = true ]; then
  die "offsite copy required (disasterRecovery.backups.offsite): set BACKUP_S3_URI, or BACKUP_REQUIRE_OFFSITE=false for local drills only"
fi

# Local retention. Offsite copies expire through the bucket's Object Lock and lifecycle rules.
find "$BACKUP_DIR" -maxdepth 1 -type f \\( -name '${m.name}-*.age' -o -name '${m.name}-*.json' \\) -mtime +"$RETENTION_DAYS" -delete

# Metrics for the node_exporter textfile collector (alert when the last success is older than the RPO).
cat > "$BACKUP_DIR/backup.prom" <<PROM
stackfoundry_backup_last_success_timestamp_seconds{project="${m.name}",mode="$MODE"} $finished
stackfoundry_backup_size_bytes{project="${m.name}",mode="$MODE"} $bytes
stackfoundry_backup_duration_seconds{project="${m.name}",mode="$MODE"} $((finished - started))
stackfoundry_backup_rpo_seconds{project="${m.name}"} ${m.dr.rpoMinutes * 60}
PROM
echo "$BACKUP_DIR/$name.age"
`);
}

/** disaster-recovery/restore/restore-database.generated.sh */
export function restoreDatabaseScript(m: ProjectModel): string {
  return file(`${header(`Restore one logical backup of the ${m.name} database into a target database.`)}
# Usage: restore-database.generated.sh <backup.age> <target-database-url>
# Env:   BACKUP_AGE_IDENTITY (path to the age private key file)
#        RESTORE_CONFIRM must equal the target database name when the target is not empty (protects production).
[ $# -eq 2 ] || die "usage: $0 <backup.age> <target-database-url>"
backup="$1"; target="$2"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
need age
need sha256sum
need "$PG_RESTORE"
need "$PSQL"
[ -f "$backup" ] || die "backup not found: $backup"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  actual="$(sha256sum "$backup" | cut -d' ' -f1)"
  [ "$expected" = "$actual" ] || die "checksum mismatch: the backup is corrupt or was tampered with"
  grep -q '"mode":"logical"' "$meta" || die "not a logical backup; use restore-full.generated.sh for base backups"
else
  log "WARNING: no metadata next to $backup; checksum not verified"
fi
dbname="$("$PSQL" "$target" -AtX -c 'SELECT current_database()')"
tables="$("$PSQL" "$target" -AtX -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
if [ "$tables" != 0 ] && [ "\${RESTORE_CONFIRM:-}" != "$dbname" ]; then
  die "target database $dbname is not empty; set RESTORE_CONFIRM=$dbname to overwrite it"
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
started=$(date +%s)
"$PG_RESTORE" --dbname="$target" --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error "$work/payload"
log "restored $backup into $dbname in $(( $(date +%s) - started ))s"
`);
}

/** disaster-recovery/restore/restore-full.generated.sh — point-in-time recovery from a base backup and archived WAL. */
export function restoreFullScript(m: ProjectModel): string {
  return file(`${header(`Full restore of the ${m.name} PostgreSQL cluster from a base backup, optionally to a point in time.`)}
# Usage: restore-full.generated.sh <base-backup.age> <empty-data-dir> [<target-time, e.g. 2026-01-31T10:15:00Z>]
# Env:   BACKUP_AGE_IDENTITY (age private key file), WAL_ARCHIVE_DIR (archived WAL, default /wal-archive)
# Then start PostgreSQL on <empty-data-dir>; it replays WAL up to the target time and promotes.
# Follow disaster-recovery/runbooks/full-restore.md: stop the API first and verify before reopening traffic.
[ $# -ge 2 ] || die "usage: $0 <base-backup.age> <empty-data-dir> [target-time]"
backup="$1"; datadir="$2"; target_time="\${3:-}"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
WAL_ARCHIVE_DIR="\${WAL_ARCHIVE_DIR:-/wal-archive}"
need age
need tar
[ -f "$backup" ] || die "backup not found: $backup"
[ -d "$datadir" ] || mkdir -p "$datadir"
[ -z "$(ls -A "$datadir")" ] || die "$datadir must be empty"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  [ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "checksum mismatch"
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
tar -C "$work" -xf "$work/payload"
tar -C "$datadir" -xzf "$work/base.tar.gz"
mkdir -p "$datadir/pg_wal"
[ -f "$work/pg_wal.tar.gz" ] && tar -C "$datadir/pg_wal" -xzf "$work/pg_wal.tar.gz"
{
  echo "restore_command = 'cp $WAL_ARCHIVE_DIR/%f %p'"
  if [ -n "$target_time" ]; then
    echo "recovery_target_time = '$target_time'"
    echo "recovery_target_action = 'promote'"
  fi
} >> "$datadir/postgresql.auto.conf"
touch "$datadir/recovery.signal"
chmod 700 "$datadir"
log "data directory prepared at $datadir\${target_time:+ (target time $target_time)}; start PostgreSQL on it to replay WAL"
`);
}

/** disaster-recovery/drills/restore-drill.generated.sh — automated restore drill that measures RPO and RTO. */
export function restoreDrillScript(m: ProjectModel): string {
  const tables = expectedTables(m);
  return file(`${header(`Restore drill for ${m.name}: restores the newest backup into a scratch database, checks it and measures RPO/RTO.`)}
# Targets (tier ${m.dr.tier}): RPO ${m.dr.rpo} (${m.dr.rpoMinutes * 60}s), RTO ${m.dr.rto} (${m.dr.rtoMinutes * 60}s). Schedule: ${m.dr.restoreDrill}.
# Env:   DRILL_ADMIN_URL   a role allowed to CREATE/DROP DATABASE on an isolated server (never production data)
#        BACKUP_AGE_IDENTITY  age private key file
#        DRILL_FRESH_BACKUP=true  take a backup first (needs DATABASE_URL and BACKUP_AGE_RECIPIENT)
: "\${DRILL_ADMIN_URL:?DRILL_ADMIN_URL is required}"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY is required}"
RPO_SECONDS=${m.dr.rpoMinutes * 60}
RTO_SECONDS=${m.dr.rtoMinutes * 60}
# ${m.dr.pointInTimeRecovery ? 'With point-in-time recovery the archived WAL covers the RPO; the newest logical backup must be no older than one backup interval.' : 'Without point-in-time recovery the newest backup itself must be within the RPO.'}
MAX_BACKUP_AGE_SECONDS=${(m.dr.pointInTimeRecovery ? m.dr.backupIntervalMinutes : m.dr.rpoMinutes) * 60}
REPORT_DIR="\${DRILL_REPORT_DIR:-$DR_DIR/drills/reports}"
need "$PSQL"
mkdir -p "$REPORT_DIR"
if [ "\${DRILL_FRESH_BACKUP:-false}" = true ]; then
  BACKUP_REQUIRE_OFFSITE="\${BACKUP_REQUIRE_OFFSITE:-false}" bash "$DR_DIR/backup/backup.generated.sh" >/dev/null
fi
backup="$(ls -1t "$BACKUP_DIR"/${m.name}-logical-*.age 2>/dev/null | head -n 1 || true)"
[ -n "$backup" ] || die "no logical backup found in $BACKUP_DIR"
meta="\${backup%.age}.json"
[ -f "$meta" ] || die "backup metadata missing: $meta"
created="$(sed -n 's/.*"createdAtEpoch":\\([0-9]*\\).*/\\1/p' "$meta")"
now=$(date +%s)
backup_age=$((now - created))
scratch="drill_$(date -u +%Y%m%d%H%M%S)_$$"
admin_db_url="$DRILL_ADMIN_URL"
scratch_url="$(printf '%s' "$DRILL_ADMIN_URL" | sed -E "s#/[^/?]+(\\?|$)#/$scratch\\1#")"
cleanup() { "$PSQL" "$admin_db_url" -AtX -q -c "DROP DATABASE IF EXISTS \\"$scratch\\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT
"$PSQL" "$admin_db_url" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$scratch\\""
started=$(date +%s)
bash "$DR_DIR/restore/restore-database.generated.sh" "$backup" "$scratch_url"
restore_seconds=$(( $(date +%s) - started ))

failures=()
for t in ${tables.join(' ')}; do
  exists="$("$PSQL" "$scratch_url" -AtX -c "SELECT to_regclass('public.\\"$t\\"') IS NOT NULL")"
  [ "$exists" = t ] || failures+=("missing table $t")
done
migrations="$("$PSQL" "$scratch_url" -AtX -c 'SELECT count(*) FROM migrations' 2>/dev/null || echo 0)"
[ "$migrations" -ge 1 ] || failures+=("no migration history")
trigger="$("$PSQL" "$scratch_url" -AtX -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'audit_log_no_change'")"
[ "$trigger" = 1 ] || failures+=("audit log protection trigger missing")
expected_counts="$(sed -n 's/.*"rowCounts":\\({[^}]*}\\).*/\\1/p' "$meta")"
if [ -n "$expected_counts" ] && [ "$expected_counts" != "{}" ] && [ "$expected_counts" != "null" ]; then
  mismatch="$("$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -c "SELECT string_agg(key, ',') FROM json_each_text('$expected_counts'::json) e WHERE (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I', e.key), false, true, '')))[1]::text::bigint <> e.value::bigint")"
  # Counts are taken just after the dump, so live writes can differ slightly: reported, not failed.
  [ -z "$mismatch" ] || log "WARNING: row counts differ from the backup metadata for: $mismatch"
fi
[ "$backup_age" -le "$MAX_BACKUP_AGE_SECONDS" ] || failures+=("newest backup is \${backup_age}s old; at most \${MAX_BACKUP_AGE_SECONDS}s allowed")
[ "$restore_seconds" -le "$RTO_SECONDS" ] || failures+=("restore took \${restore_seconds}s; RTO is \${RTO_SECONDS}s")

status=passed
[ \${#failures[@]} -eq 0 ] || status=failed
report="$REPORT_DIR/drill-$(date -u +%Y%m%dT%H%M%SZ).json"
{
  printf '{"project":"${m.name}","tier":"${m.dr.tier}","status":"%s","backup":"%s",' "$status" "$(basename "$backup")"
  printf '"achievedRpoSeconds":%s,"rpoTargetSeconds":%s,"restoreSeconds":%s,"rtoTargetSeconds":%s,"failures":[' "$backup_age" "$RPO_SECONDS" "$restore_seconds" "$RTO_SECONDS"
  first=1
  for f in "\${failures[@]+"\${failures[@]}"}"; do
    [ $first -eq 1 ] || printf ','
    printf '"%s"' "$f"
    first=0
  done
  printf ']}\\n'
} > "$report"
cat > "$REPORT_DIR/drill.prom" <<PROM
stackfoundry_restore_drill_last_run_timestamp_seconds{project="${m.name}"} $(date +%s)
stackfoundry_restore_drill_success{project="${m.name}"} $([ "$status" = passed ] && echo 1 || echo 0)
stackfoundry_restore_drill_restore_seconds{project="${m.name}"} $restore_seconds
stackfoundry_restore_drill_backup_age_seconds{project="${m.name}"} $backup_age
PROM
cat "$report"
[ "$status" = passed ] || die "restore drill failed: \${failures[*]}"
log "restore drill passed: RPO \${backup_age}s/\${RPO_SECONDS}s, RTO \${restore_seconds}s/\${RTO_SECONDS}s"
`);
}

/**
 * Tenant-owned tables in an order that satisfies their foreign keys (parents first), and whether a cycle forced the
 * fallback (session_replication_role = replica, which needs a superuser-like role).
 */
export function tenantRestoreOrder(m: ProjectModel): { tables: string[]; joins: string[]; cyclic: boolean } {
  const owned = m.entities.filter(e => e.scope === 'tenant');
  const deps = new Map(owned.map(e => [e.name, new Set(e.relations
    .filter(r => r.joinColumn && r.target !== e.name && owned.some(x => x.name === r.target))
    .map(r => r.target))]));
  const order: string[] = [];
  let cyclic = owned.some(e => e.relations.some(r => r.joinColumn && r.target === e.name));
  const left = new Set(owned.map(e => e.name));
  while (left.size) {
    const ready = [...left].filter(n => [...deps.get(n)!].every(d => !left.has(d))).sort();
    if (!ready.length) { cyclic = true; order.push(...[...left].sort()); break; }
    for (const n of ready) { order.push(n); left.delete(n); }
  }
  const table = (name: string) => pgName(owned.find(e => e.name === name)!.table);
  return { tables: order.map(table), joins: owned.flatMap(e => e.relations.filter(r => r.joinTable).map(r => pgName(r.joinTable!.name))).sort(), cyclic };
}

/** disaster-recovery/restore/restore-tenant.generated.sh — bring back one tenant without touching the others. */
export function restoreTenantScript(m: ProjectModel): string {
  const { tables, joins, cyclic } = tenantRestoreOrder(m);
  const all = [...tables, ...joins];
  return file(`${header(`Restore ONE tenant of ${m.name} from a logical backup; every other tenant stays exactly as it is.`)}
# Usage: restore-tenant.generated.sh <backup.age> <tenant-id> <target-database-url>
# Env:   BACKUP_AGE_IDENTITY  age private key file
#        RESTORE_CONFIRM      must equal <tenant-id> (the tenant's current rows are replaced)
# How:   the backup is restored into a scratch database on the target server (needs CREATEDB), the tenant's rows are
#        copied out table by table, and in ONE transaction on the target the tenant's current rows are deleted and
#        the backed-up rows inserted (parents first). Shared reference data is not changed: rows that point at
#        reference data that no longer exists make the transaction fail, and nothing is changed.
# Order: ${all.join(', ') || '(no tenant tables)'}${cyclic ? '\n# The foreign keys form a cycle, so the load runs with session_replication_role = replica (needs a superuser-like\n# role): foreign keys are not re-checked during the load; the rows come from one consistent backup.' : ''}
[ $# -eq 3 ] || die "usage: $0 <backup.age> <tenant-id> <target-database-url>"
backup="$1"; tenant="$2"; target="$3"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
printf '%s' "$tenant" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || die "tenant id must be a lowercase uuid"
[ "\${RESTORE_CONFIRM:-}" = "$tenant" ] || die "set RESTORE_CONFIRM=$tenant to replace this tenant's data"
need age
need sha256sum
need "$PG_RESTORE"
need "$PSQL"
[ -f "$backup" ] || die "backup not found: $backup"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  [ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "checksum mismatch: the backup is corrupt or was tampered with"
  grep -q '"mode":"logical"' "$meta" || die "tenant restore needs a logical backup"
fi
scratch="tenant_restore_$(date -u +%Y%m%d%H%M%S)_$$"
scratch_url="$(printf '%s' "$target" | sed -E "s#/[^/?]+(\\?|$)#/$scratch\\1#")"
work="$(mktemp -d)"
cleanup() { "$PSQL" "$target" -AtX -q -c "DROP DATABASE IF EXISTS \\"$scratch\\"" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
started=$(date +%s)
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$scratch\\""
"$PG_RESTORE" --dbname="$scratch_url" --no-owner --no-privileges --single-transaction --exit-on-error "$work/payload"

# Same schema on both sides, or the column-by-column copy would be wrong.
schema_of() { "$PSQL" "$1" -AtX -v ON_ERROR_STOP=1 -c "SELECT string_agg(name, ',' ORDER BY timestamp) FROM migrations"; }
[ "$(schema_of "$scratch_url")" = "$(schema_of "$target")" ] || die "the backup was taken at another schema version; restore it with restore-database first"
exists="$("$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM tenant WHERE id = '$tenant'")"
[ "$exists" = 1 ] || die "tenant $tenant is not in this backup"

# Copy the tenant's rows out of the scratch database (superuser or BYPASSRLS, or the tenant setting, sees them).
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -q -c "\\copy (SELECT * FROM tenant WHERE id = '$tenant') TO '$work/tenant.copy'"
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -q -c "\\copy (SELECT * FROM tenant_member WHERE tenant_id = '$tenant') TO '$work/tenant_member.copy'"
for table in ${all.join(' ')}; do
  "$PSQL" "$scratch_url" -AtX -q -v ON_ERROR_STOP=1 -c "BEGIN" -c "SELECT set_config('app.tenant_id', '$tenant', true)" \\
    -c "\\copy (SELECT * FROM \\"$table\\" WHERE tenant_id = '$tenant') TO '$work/$table.copy'" -c "COMMIT" >/dev/null
done

# Replace the tenant's rows on the target in one transaction.
{
  echo "\\set ON_ERROR_STOP 1"
  echo "BEGIN;"
  echo "SELECT set_config('app.tenant_id', '$tenant', true);"
${cyclic ? '  echo "SET LOCAL session_replication_role = replica;"\n' : ''}  for table in ${[...all].reverse().join(' ')}; do echo "DELETE FROM \\"$table\\" WHERE tenant_id = '$tenant';"; done
  echo "DELETE FROM tenant_member WHERE tenant_id = '$tenant';"
  echo "CREATE TEMP TABLE restore_tenant (LIKE tenant) ON COMMIT DROP;"
  echo "\\copy restore_tenant FROM '$work/tenant.copy'"
  echo "INSERT INTO tenant SELECT * FROM restore_tenant ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, status = EXCLUDED.status;"
  echo "\\copy tenant_member FROM '$work/tenant_member.copy'"
  for table in ${all.join(' ')}; do echo "\\copy \\"$table\\" FROM '$work/$table.copy'"; done
  echo "INSERT INTO audit_log (action, resource, resource_id, outcome, details${m.tenancy.mode === 'shared' ? ', tenant_id' : ''}) VALUES ('dr.tenant_restore', 'tenant', '$tenant', 'success', json_build_object('backup', '$(basename "$backup")')${m.tenancy.mode === 'shared' ? ", '$tenant'" : ''});"
  echo "COMMIT;"
} > "$work/load.sql"
"$PSQL" "$target" -X -q -f "$work/load.sql"

# Verify: the target now holds exactly the backed-up row count for this tenant in every table.
for table in ${all.join(' ')}; do
  want="$(wc -l < "$work/$table.copy" | tr -d ' ')"
  got="$("$PSQL" "$target" -AtX -q -v ON_ERROR_STOP=1 -c "BEGIN" -c "SELECT set_config('app.tenant_id', '$tenant', true)" \\
    -c "SELECT count(*) FROM \\"$table\\" WHERE tenant_id = '$tenant'" -c "COMMIT" | grep -E '^[0-9]+$' | tail -n 1)"
  [ "$want" = "$got" ] || die "$table: expected $want rows for the tenant, found $got"
done
log "tenant $tenant restored from $(basename "$backup") in $(( $(date +%s) - started ))s"
`);
}
