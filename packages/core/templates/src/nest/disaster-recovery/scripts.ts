import { hasBroadcast } from '../broadcast/model.js';
import { SYNC_TABLES } from '../offline/database.js';
import { auxiliaryTables, rowLevelTenancy, type ProjectModel } from '../model.js';
import { GENERATED_HASH, file } from '../shared/code.js';
import { pgName } from '../database/schema.js';
import { TENANT_DDL_LOCK } from '../database/schema-diff.js';
import { tenantCollections } from '../documents/documents.js';
import { stackOf } from '../shared/stack.js';

/** Tables a restore must bring back (entity tables, join tables, audit log, migration history). */
export function expectedTables(m: ProjectModel): string[] {
  const t = new Set<string>(['audit_log', 'migrations', ...(m.messaging ? ['outbox_event'] : []), ...(m.search ? ['search_queue'] : []), ...(m.observability.metering ? ['usage_counter'] : []), ...(m.jobs ? ['scheduled_job', 'job_run'] : []), ...(m.security.accessRules ? ['access_rule'] : []), ...(hasBroadcast(m) ? ['broadcast', 'broadcast_delivery'] : []), ...(m.offline ? SYNC_TABLES : [])]);
  for (const e of m.entities) {
    // Schema/database tenancy: tenant tables live in the tenant schemas or databases (the drill checks those separately).
    if ((m.tenancy.mode === 'schema' || m.tenancy.mode === 'database') && e.scope === 'tenant') continue;
    t.add(pgName(e.table));
    for (const x of auxiliaryTables(e)) t.add(pgName(x));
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
# The same server and credentials as a postgres URL, another database name.
db_url() { printf '%s' "$1" | sed -E "s#/[^/?]+(\\?|$)#/$2\\1#"; }
`;

/**
 * Row counts of the project's tables that exist, as one JSON object (bash-safe: no double quotes or backslashes).
 * Tables are looked up by name, so a backup taken before a migration (previous schema) works too.
 */
export function rowCountSql(m: ProjectModel): string {
  const names = [...new Set([...m.entities.map(e => pgName(e.table)), 'audit_log'])].sort();
  return "SELECT COALESCE(json_object_agg(c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', c.relname), false, true, '')))[1]::text::bigint ORDER BY c.relname), '{}') " +
    `FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname IN (${names.map(n => `'${n}'`).join(', ')})`;
}

/** disaster-recovery/backup/backup.generated.sh */
export function backupScript(m: ProjectModel): string {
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
    log "pg_dump -> $name"${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? `
    # Database tenancy: one archive holds the control database and every provisioned tenant database.
    need "$PSQL"
    need tar
    mkdir -p "$work/bundle/tenants"
    "$PG_DUMP" --dbname="$DATABASE_URL" --format=custom --compress=6 --no-owner --no-privileges --file="$work/bundle/control.dump"
    : > "$work/bundle/tenants.txt"
    # (a database before its first migration has no registry yet)
    if [ "$("$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.tenant') IS NOT NULL")" = t ]; then
      "$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "SELECT database_name FROM tenant WHERE status IN ('active', 'suspended')${m.tenancy.mode === 'hybrid' ? " AND (placement = 'dedicated' OR (placement = 'moving' AND EXISTS (SELECT 1 FROM pg_database WHERE datname = database_name)))" : ''} ORDER BY created_at, id" > "$work/bundle/tenants.txt"
    fi
    while read -r db; do
      [ -n "$db" ] || continue
      [[ "$db" =~ ^t_[0-9a-f]{32}$ ]] || die "unexpected tenant database name in the registry: $db"
      "$PG_DUMP" --dbname="$(db_url "$DATABASE_URL" "$db")" --format=custom --compress=6 --no-owner --no-privileges --file="$work/bundle/tenants/$db.dump"
    done < "$work/bundle/tenants.txt"
    tar -C "$work/bundle" -cf "$work/payload" .` : `
${m.offline ? '    # Offline clients (ADR 0077): what devices know of this database does not hold for a restored one.\n' : ''}    "$PG_DUMP" --dbname="$DATABASE_URL" --format=custom --compress=6 --no-owner --no-privileges${m.offline ? SYNC_TABLES.map(t => ` --exclude-table-data=public.${t}`).join('') : ''} --file="$work/payload"`}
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
  need "$PG_RESTORE"
  need "$PSQL"
  # The archive must be readable before it is encrypted and kept: a backup nobody can restore is no backup.
  ${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? 'for archive in "$work/bundle/control.dump" "$work"/bundle/tenants/*.dump; do [ -f "$archive" ] || continue; "$PG_RESTORE" --list "$archive" >/dev/null || die "pg_dump wrote an unreadable archive: $(basename "$archive")"; done' : '"$PG_RESTORE" --list "$work/payload" >/dev/null || die "pg_dump wrote an unreadable archive"'}
  # Row counts of the tables that exist (a pre-migration backup runs against the previous schema).
  counts="$("$PSQL" "$DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "${rowCountSql(m)}")"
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
#        RESTORE_CONFIRM must equal the target database name when the target is not empty (protects production).${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? `
#        Database tenancy: every tenant database in the backup is restored on the target's server under its own name,
#        prefixed with RESTORE_TENANT_PREFIX (required: drills and checks use one; empty for a real restore, which
#        replaces the tenant databases of that server). Needs CREATEDB. The API role
#        (TENANT_APP_ROLE, default app, if it exists) gets CONNECT and data rights, as the tenant migrator gives them.
#        Tenant databases created after the backup are left alone.` : ''}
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
started=$(date +%s)${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? `
need tar
mkdir -p "$work/bundle"
tar -C "$work/bundle" -xf "$work/payload"
[ -f "$work/bundle/control.dump" ] || die "not a database-tenancy backup (control.dump missing)"
# An explicit choice: empty replaces the tenant databases of this server, a prefix makes a side-by-side copy.
[ -n "\${RESTORE_TENANT_PREFIX+x}" ] || die "set RESTORE_TENANT_PREFIX: empty to restore tenant databases under their own names (replacing them), or a prefix for a copy next to them"
prefix="$RESTORE_TENANT_PREFIX"
[[ "$prefix" =~ ^[a-z0-9_]*$ ]] || die "RESTORE_TENANT_PREFIX may contain only a-z, 0-9 and _"
# Check every tenant target before changing anything.
for dump in "$work"/bundle/tenants/*.dump; do
  [ -f "$dump" ] || continue
  db="$prefix$(basename "$dump" .dump)"
  present="$("$PSQL" "$target" -AtX -c "SELECT count(*) FROM pg_database WHERE datname = '$db'")"
  if [ "$present" = 1 ]; then
    used="$("$PSQL" "$(db_url "$target" "$db")" -AtX -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
    [ "$used" = 0 ] || [ "\${RESTORE_CONFIRM:-}" = "$dbname" ] || die "tenant database $db is not empty; set RESTORE_CONFIRM=$dbname to overwrite it"
  fi
done
"$PG_RESTORE" --dbname="$target" --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error "$work/bundle/control.dump"
role="\${TENANT_APP_ROLE:-app}"
[[ "$role" =~ ^[a-z_][a-z0-9_]*$ ]] || die "TENANT_APP_ROLE must be a plain role name"
[ "$("$PSQL" "$target" -AtX -c "SELECT count(*) FROM pg_roles WHERE rolname = '$role'")" = 1 ] || role=""
restored=0
for dump in "$work"/bundle/tenants/*.dump; do
  [ -f "$dump" ] || continue
  db="$prefix$(basename "$dump" .dump)"
  [ "$("$PSQL" "$target" -AtX -c "SELECT count(*) FROM pg_database WHERE datname = '$db'")" = 1 ] || "$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$db\\""
  "$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "REVOKE ALL ON DATABASE \\"$db\\" FROM PUBLIC"
  url="$(db_url "$target" "$db")"
  "$PSQL" "$url" -AtX -v ON_ERROR_STOP=1 -q -c "REVOKE CREATE ON SCHEMA public FROM PUBLIC"
  if [ -n "$role" ]; then
    "$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "GRANT CONNECT ON DATABASE \\"$db\\" TO \\"$role\\""
    "$PSQL" "$url" -AtX -v ON_ERROR_STOP=1 -q -c "GRANT USAGE ON SCHEMA public TO \\"$role\\"; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO \\"$role\\"; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO \\"$role\\""
  fi
  "$PG_RESTORE" --dbname="$url" --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error "$dump"
  restored=$((restored + 1))
done
log "restored $backup into $dbname and $restored tenant database(s) in $(( $(date +%s) - started ))s"` : `
"$PG_RESTORE" --dbname="$target" --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error "$work/payload"
log "restored $backup into $dbname in $(( $(date +%s) - started ))s"`}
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
  const perDatabase = m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid';
  const tenantTables = [...new Set(m.entities.filter(e => e.scope === 'tenant').flatMap(e => [pgName(e.table), ...auxiliaryTables(e).map(pgName)]))].sort();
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
${perDatabase ? `# Database tenancy: the tenant databases are restored next to the scratch database under a drill prefix.
tenant_prefix="d$(date -u +%H%M%S)$$_"
cleanup() {
  for db in $("$PSQL" "$admin_db_url" -AtX -c "SELECT datname FROM pg_database WHERE datname LIKE '\${tenant_prefix}t%'" 2>/dev/null); do
    "$PSQL" "$admin_db_url" -AtX -q -c "DROP DATABASE IF EXISTS \\"$db\\"" >/dev/null 2>&1 || true
  done
  "$PSQL" "$admin_db_url" -AtX -q -c "DROP DATABASE IF EXISTS \\"$scratch\\"" >/dev/null 2>&1 || true
}` : `cleanup() { "$PSQL" "$admin_db_url" -AtX -q -c "DROP DATABASE IF EXISTS \\"$scratch\\"" >/dev/null 2>&1 || true; }`}
trap cleanup EXIT
"$PSQL" "$admin_db_url" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$scratch\\""
started=$(date +%s)
${perDatabase ? 'RESTORE_TENANT_PREFIX="$tenant_prefix" ' : ''}bash "$DR_DIR/restore/restore-database.generated.sh" "$backup" "$scratch_url"
restore_seconds=$(( $(date +%s) - started ))

failures=()
for t in ${tables.join(' ')}; do
  exists="$("$PSQL" "$scratch_url" -AtX -c "SELECT to_regclass('public.\\"$t\\"') IS NOT NULL")"
  [ "$exists" = t ] || failures+=("missing table $t")
done
migrations="$("$PSQL" "$scratch_url" -AtX -c 'SELECT count(*) FROM migrations' 2>/dev/null || echo 0)"
[ "$migrations" -ge 1 ] || failures+=("no migration history")
trigger="$("$PSQL" "$scratch_url" -AtX -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'audit_log_no_change'")"
[ "$trigger" = 1 ] || failures+=("audit log protection trigger missing")${m.tenancy.mode === 'schema' ? `
orphans="$("$PSQL" "$scratch_url" -AtX -c "SELECT count(*) FROM tenant t LEFT JOIN pg_namespace n ON n.nspname = t.schema_name WHERE n.oid IS NULL")"
[ "$orphans" = 0 ] || failures+=("$orphans tenant(s) without their schema")` : ''}${perDatabase ? `
# Every tenant that was in service has its database back, with its tables and migration history.
for db in $("$PSQL" "$scratch_url" -AtX -c "SELECT database_name FROM tenant WHERE status IN ('active', 'suspended')${m.tenancy.mode === 'hybrid' ? " AND placement = 'dedicated'" : ''}"); do
  url="$(db_url "$admin_db_url" "$tenant_prefix$db")"
  if [ "$("$PSQL" "$admin_db_url" -AtX -c "SELECT count(*) FROM pg_database WHERE datname = '$tenant_prefix$db'")" != 1 ]; then failures+=("tenant database $db missing"); continue; fi
  for t in ${tenantTables.join(' ')}; do
    [ "$("$PSQL" "$url" -AtX -c "SELECT to_regclass('public.\\"$t\\"') IS NOT NULL")" = t ] || failures+=("$db: missing table $t")
  done
  [ "$("$PSQL" "$url" -AtX -c 'SELECT count(*) FROM stackfoundry_tenant_migrations' 2>/dev/null || echo 0)" -ge 1 ] || failures+=("$db: no migration history")
done` : ''}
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
  return { tables: order.map(table), joins: owned.flatMap(e => auxiliaryTables(e).map(pgName)).sort(), cyclic };
}

/** The tables of a tenant that moves, those that others point at first. Without an order that suits their foreign keys there are none. */
export function movableTables(m: ProjectModel): readonly string[] {
  const { tables, joins, cyclic } = tenantRestoreOrder(m);
  return cyclic ? [] : [...tables, ...joins];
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
${all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n' : ''}for table in ${all.join(' ')}; do
  "$PSQL" "$scratch_url" -AtX -q -v ON_ERROR_STOP=1 -c "BEGIN" -c "SELECT set_config('app.tenant_id', '$tenant', true)" \\
    -c "\\copy (SELECT * FROM \\"$table\\" WHERE tenant_id = '$tenant') TO '$work/$table.copy'" -c "COMMIT" >/dev/null
done

# Replace the tenant's rows on the target in one transaction.
{
  echo "\\set ON_ERROR_STOP 1"
  echo "BEGIN;"
  echo "SELECT set_config('app.tenant_id', '$tenant', true);"
${cyclic ? '  echo "SET LOCAL session_replication_role = replica;"\n' : ''}  ${all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n  ' : ''}for table in ${[...all].reverse().join(' ')}; do echo "DELETE FROM \\"$table\\" WHERE tenant_id = '$tenant';"; done
  echo "DELETE FROM tenant_member WHERE tenant_id = '$tenant';"
  echo "CREATE TEMP TABLE restore_tenant (LIKE tenant) ON COMMIT DROP;"
  echo "\\copy restore_tenant FROM '$work/tenant.copy'"
  echo "INSERT INTO tenant SELECT * FROM restore_tenant ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, status = EXCLUDED.status;"
  echo "\\copy tenant_member FROM '$work/tenant_member.copy'"
  ${all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n  ' : ''}for table in ${all.join(' ')}; do echo "\\copy \\"$table\\" FROM '$work/$table.copy'"; done
${m.offline && cyclic ? '  # The load ran without triggers: devices fetch everything again (ADR 0077).\n  echo "DELETE FROM sync_state;"\n' : ''}  echo "INSERT INTO audit_log (action, resource, resource_id, outcome, details${m.tenancy.mode !== 'single' ? ', tenant_id' : ''}) VALUES ('dr.tenant_restore', 'tenant', '$tenant', 'success', json_build_object('backup', '$(basename "$backup")')${m.tenancy.mode !== 'single' ? ", '$tenant'" : ''});"
  echo "COMMIT;"
} > "$work/load.sql"
"$PSQL" "$target" -X -q -f "$work/load.sql"

# Verify: the target now holds exactly the backed-up row count for this tenant in every table.
${all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n' : ''}for table in ${all.join(' ')}; do
  want="$(wc -l < "$work/$table.copy" | tr -d ' ')"
  got="$("$PSQL" "$target" -AtX -q -v ON_ERROR_STOP=1 -c "BEGIN" -c "SELECT set_config('app.tenant_id', '$tenant', true)" \\
    -c "SELECT count(*) FROM \\"$table\\" WHERE tenant_id = '$tenant'" -c "COMMIT" | grep -E '^[0-9]+$' | tail -n 1)"
  [ "$want" = "$got" ] || die "$table: expected $want rows for the tenant, found $got"
done
log "tenant $tenant restored from $(basename "$backup") in $(( $(date +%s) - started ))s"
`);
}

/**
 * disaster-recovery/restore/restore-tenant.generated.sh (hybrid tenancy) — bring back one tenant from wherever its rows
 * were when the backup was taken (pool or own database) to wherever they are now.
 */
export function restoreTenantHybridScript(m: ProjectModel): string {
  const { tables, joins, cyclic } = tenantRestoreOrder(m);
  const all = [...tables, ...joins];
  const single = all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n' : '';
  return file(`${header(`Restore ONE tenant of ${m.name} (hybrid tenancy) from a logical backup; every other tenant stays exactly as it is.`)}
# Usage: restore-tenant.generated.sh <backup.age> <tenant-id> <pool-database-url>
# Env:   BACKUP_AGE_IDENTITY  age private key file
#        RESTORE_CONFIRM      must equal <tenant-id> (the tenant's current rows are replaced)
# How:   a tenant's rows are in the pool or in its own database, and it may have moved since the backup. The rows are
#        read from where they were in the backup (a scratch restore on the target server, needs CREATEDB) and written
#        to where the tenant is now: placement never changes. In ONE transaction the tenant's current rows are deleted
#        and the backed-up rows inserted, parents first. Its registry entry and members are in the pool. A tenant
#        that is no longer in the registry comes back in the pool. No move or tenant migration can run meanwhile.
# Order: ${all.join(', ') || '(no tenant tables)'}${cyclic ? '\n# The foreign keys form a cycle, so the load runs with session_replication_role = replica (needs a superuser-like\n# role): foreign keys are not re-checked during the load; the rows come from one consistent backup.' : ''}
[ $# -eq 3 ] || die "usage: $0 <backup.age> <tenant-id> <pool-database-url>"
backup="$1"; tenant="$2"; pool="$3"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
printf '%s' "$tenant" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || die "tenant id must be a lowercase uuid"
[ "\${RESTORE_CONFIRM:-}" = "$tenant" ] || die "set RESTORE_CONFIRM=$tenant to replace this tenant's data"
need age
need sha256sum
need tar
need "$PG_RESTORE"
need "$PSQL"
[ -f "$backup" ] || die "backup not found: $backup"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  [ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "checksum mismatch: the backup is corrupt or was tampered with"
  grep -q '"mode":"logical"' "$meta" || die "tenant restore needs a logical backup"
fi
db="t_$(printf '%s' "$tenant" | tr -d -)"
scratch="tenant_restore_$(date -u +%Y%m%d%H%M%S)_$$"
work="$(mktemp -d)"
sql() { "$PSQL" "$1" -AtX -q -v ON_ERROR_STOP=1 -c "$2"; } # url statement
as_tenant() { # url statement -- row-level security applies to the owner too, so the session names the tenant
  "$PSQL" "$1" -AtX -q -v ON_ERROR_STOP=1 -c "BEGIN" -c "SET LOCAL app.tenant_id = '$tenant'" -c "$2" -c "COMMIT"
}
cleanup() {
  for name in "$scratch" "\${scratch}_own"; do "$PSQL" "$pool" -AtX -q -c "DROP DATABASE IF EXISTS \\"$name\\"" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT
started=$(date +%s)

# The lock of the tenant migrator, held by a session of its own until this script ends: placement cannot change.
coproc LOCK { "$PSQL" "$pool" -AtXq; }
echo "SELECT pg_try_advisory_lock(hashtext('stackfoundry:tenant-databases'));" >&"\${LOCK[1]}"
read -r locked <&"\${LOCK[0]}" || die "cannot connect to the pool database"
[ "$locked" = t ] || die "a tenant move, provisioning or migration is running: try again when it is done"

age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
mkdir -p "$work/bundle"
tar -C "$work/bundle" -xf "$work/payload"
[ -f "$work/bundle/control.dump" ] || die "not a hybrid-tenancy backup (control.dump missing)"
sql "$pool" "CREATE DATABASE \\"$scratch\\""
scratch_url="$(db_url "$pool" "$scratch")"
"$PG_RESTORE" --dbname="$scratch_url" --no-owner --no-privileges --single-transaction --exit-on-error "$work/bundle/control.dump"

# Where the rows were, and where they go.
was="$(sql "$scratch_url" "SELECT placement FROM tenant WHERE id = '$tenant'")"
is="$(sql "$pool" "SELECT placement FROM tenant WHERE id = '$tenant'")"
case "$was" in
  shared) source_url="$scratch_url" ;;
  dedicated)
    [ -f "$work/bundle/tenants/$db.dump" ] || die "the database of tenant $tenant is not in this backup"
    sql "$pool" "CREATE DATABASE \\"\${scratch}_own\\""
    source_url="$(db_url "$pool" "\${scratch}_own")"
    "$PG_RESTORE" --dbname="$source_url" --no-owner --no-privileges --single-transaction --exit-on-error "$work/bundle/tenants/$db.dump" ;;
  moving) die "tenant $tenant was being moved when this backup was taken: use the backup before or after it" ;;
  *) die "tenant $tenant is not in this backup" ;;
esac
case "\${is:=shared}" in
  shared) target_url="$pool" ;;
  dedicated) target_url="$(db_url "$pool" "$db")" ;;
  *) die "tenant $tenant is being moved: finish the move or call it off first (${stackOf(m).tenants.command('move')})" ;;
esac

# Same schema in every database involved, or the rows would not fit.
versions() { sql "$1" "SELECT string_agg(name, ',' ORDER BY name) FROM $2"; } # url table
current="$(versions "$pool" migrations)"
[ "$(versions "$scratch_url" migrations)" = "$current" ] || die "the backup was taken at another schema version; restore it with restore-database first"
[ "$was" = shared ] || [ "$(versions "$source_url" stackfoundry_tenant_migrations)" = "$current" ] || die "the tenant's database in the backup was behind the schema version of the backup"
[ "$is" = shared ] || [ "$(versions "$target_url" stackfoundry_tenant_migrations)" = "$current" ] || die "the tenant's database is behind: run ${stackOf(m).tenants.command('migrate')} first"

# Copy the rows out by column name, because the column order may differ between databases.
columns() { sql "$source_url" "SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.\\"$1\\"'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''"; } # table
${single}for table in ${all.join(' ')}; do
  columns "$table" > "$work/$table.columns"
  as_tenant "$source_url" "\\copy (SELECT $(cat "$work/$table.columns") FROM \\"$table\\" WHERE tenant_id = '$tenant') TO '$work/$table.copy'"
done
registry="id, slug, name, status, quotas, created_at"
sql "$scratch_url" "\\copy (SELECT $registry FROM tenant WHERE id = '$tenant') TO '$work/tenant.copy'"
members="tenant_id, subject, roles, created_at"
sql "$scratch_url" "\\copy (SELECT $members FROM tenant_member WHERE tenant_id = '$tenant') TO '$work/tenant_member.copy'"

{
${cyclic ? '  echo "SET LOCAL session_replication_role = replica;"\n' : ''}  ${single ? single + '  ' : ''}for table in ${[...all].reverse().join(' ')}; do echo "DELETE FROM \\"$table\\" WHERE tenant_id = '$tenant';"; done
  ${single ? single + '  ' : ''}for table in ${all.join(' ')}; do echo "\\copy \\"$table\\" ($(cat "$work/$table.columns")) FROM '$work/$table.copy'"; done
} > "$work/rows.sql"
{
  # Placement and schema version stay as they are on the target.
  echo "CREATE TEMP TABLE restore_tenant ON COMMIT DROP AS SELECT $registry FROM tenant WITH NO DATA;"
  echo "\\copy restore_tenant FROM '$work/tenant.copy'"
  echo "INSERT INTO tenant ($registry) SELECT $registry FROM restore_tenant ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, status = EXCLUDED.status;"
  echo "DELETE FROM tenant_member WHERE tenant_id = '$tenant';"
  echo "\\copy tenant_member ($members) FROM '$work/tenant_member.copy'"
} > "$work/registry.sql"
echo "INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ('dr.tenant_restore', 'tenant', '$tenant', 'success', json_build_object('backup', '$(basename "$backup")', 'from', '$was', 'to', '$is'), '$tenant');" > "$work/audit.sql"
load() { # url file... -- the files as one transaction for the tenant
  { echo "\\set ON_ERROR_STOP 1"; echo "BEGIN;"; echo "SET LOCAL app.tenant_id = '$tenant';"; cat "\${@:2}"; echo "COMMIT;"; } > "$work/load.sql"
  "$PSQL" "$1" -X -q -f "$work/load.sql"
}
if [ "$is" = shared ]; then
  load "$pool" "$work/registry.sql" "$work/rows.sql" "$work/audit.sql"
else
  # Two databases, so two transactions. If the second one fails, run the script again: it does the same once more.
  load "$target_url" "$work/rows.sql"
  load "$pool" "$work/registry.sql" "$work/audit.sql"
fi

# Verify: the target now holds exactly the backed-up row count for this tenant in every table.
${single}for table in ${all.join(' ')}; do
  want="$(wc -l < "$work/$table.copy" | tr -d ' ')"
  got="$(as_tenant "$target_url" "SELECT count(*) FROM \\"$table\\" WHERE tenant_id = '$tenant'")"
  [ "$want" = "$got" ] || die "$table: expected $want rows for the tenant, found $got"
done
log "tenant $tenant restored from $(basename "$backup") ($was) to its $is placement in $(( $(date +%s) - started ))s"
`);
}

/** disaster-recovery/restore/restore-tenant.generated.sh (schema tenancy) — swap in one tenant's schema from a backup. */
export function restoreTenantSchemaScript(m: ProjectModel): string {
  return file(`${header(`Restore ONE tenant of ${m.name} (schema tenancy) from a logical backup; every other tenant stays exactly as it is.`)}
# Usage: restore-tenant.generated.sh <backup.age> <tenant-id> <target-database-url>
# Env:   BACKUP_AGE_IDENTITY  age private key file
#        RESTORE_CONFIRM      must equal <tenant-id> (the tenant's current data is replaced)
# How:   the backup is restored into a scratch database on the target server (needs CREATEDB). There the tenant's
#        schema is renamed to a staging name and copied to the target; then, in ONE transaction on the target and
#        under the tenant DDL lock, the tenant's current schema is dropped and the staging schema takes its name, and
#        its registry row and members are put back. Shared reference data in public is not changed: rows that point at
#        reference data that no longer exists make the copy fail, and nothing is changed. Run it as the schema owner
#        (the role that runs migrations): default privileges then give the API role access, as for a new tenant.
[ $# -eq 3 ] || die "usage: $0 <backup.age> <tenant-id> <target-database-url>"
backup="$1"; tenant="$2"; target="$3"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
printf '%s' "$tenant" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || die "tenant id must be a lowercase uuid"
[ "\${RESTORE_CONFIRM:-}" = "$tenant" ] || die "set RESTORE_CONFIRM=$tenant to replace this tenant's data"
need age
need sha256sum
need "$PG_DUMP"
need "$PG_RESTORE"
need "$PSQL"
[ -f "$backup" ] || die "backup not found: $backup"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  [ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "checksum mismatch: the backup is corrupt or was tampered with"
  grep -q '"mode":"logical"' "$meta" || die "tenant restore needs a logical backup"
fi
hex="$(printf '%s' "$tenant" | tr -d -)"
schema="t_$hex"
staging="r_$hex"
scratch="tenant_restore_$(date -u +%Y%m%d%H%M%S)_$$"
scratch_url="$(printf '%s' "$target" | sed -E "s#/[^/?]+(\\?|$)#/$scratch\\1#")"
work="$(mktemp -d)"
cleanup() {
  "$PSQL" "$target" -AtX -q -c "DROP SCHEMA IF EXISTS \\"$staging\\" CASCADE" >/dev/null 2>&1 || true
  "$PSQL" "$target" -AtX -q -c "DROP DATABASE IF EXISTS \\"$scratch\\"" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
started=$(date +%s)
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$scratch\\""
"$PG_RESTORE" --dbname="$scratch_url" --no-owner --no-privileges --single-transaction --exit-on-error "$work/payload"

# Same schema version on both sides, or the swapped-in tables would not match the code.
schema_of() { "$PSQL" "$1" -AtX -v ON_ERROR_STOP=1 -c "SELECT string_agg(name, ',' ORDER BY timestamp) FROM migrations"; }
[ "$(schema_of "$scratch_url")" = "$(schema_of "$target")" ] || die "the backup was taken at another schema version; restore it with restore-database first"
exists="$("$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM tenant t JOIN pg_namespace n ON n.nspname = t.schema_name WHERE t.id = '$tenant'")"
[ "$exists" = 1 ] || die "tenant $tenant (with its schema) is not in this backup"

# Stage: rename the tenant's schema in the scratch copy and load it into the target under the staging name.
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -q -c "ALTER SCHEMA \\"$schema\\" RENAME TO \\"$staging\\""
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -q -c "\\copy (SELECT id, slug, name, status, created_at FROM tenant WHERE id = '$tenant') TO '$work/tenant.copy'"
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -q -c "\\copy (SELECT * FROM tenant_member WHERE tenant_id = '$tenant') TO '$work/tenant_member.copy'"
"$PSQL" "$scratch_url" -AtX -v ON_ERROR_STOP=1 -c "SELECT c.relname || '=' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '$staging' AND c.relkind = 'r' ORDER BY 1" > "$work/counts"
"$PG_DUMP" --dbname="$scratch_url" --schema="$staging" --no-owner --no-privileges --format=custom --file="$work/tenant.dump"
"$PSQL" "$target" -AtX -q -c "DROP SCHEMA IF EXISTS \\"$staging\\" CASCADE" >/dev/null
"$PG_RESTORE" --dbname="$target" --no-owner --no-privileges --single-transaction --exit-on-error "$work/tenant.dump"

# Swap in one transaction: the old schema goes, the staging schema takes its name; registry row and members back.
{
  echo "\\set ON_ERROR_STOP 1"
  echo "BEGIN;"
  echo "SELECT ${TENANT_DDL_LOCK};"
  echo "CREATE TEMP TABLE restore_tenant (id uuid, slug varchar(63), name varchar(200), status varchar(16), created_at timestamptz) ON COMMIT DROP;"
  echo "\\copy restore_tenant FROM '$work/tenant.copy'"
  echo "INSERT INTO tenant (id, slug, name, status, created_at) SELECT id, slug, name, status, created_at FROM restore_tenant ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, status = EXCLUDED.status;"
  echo "DELETE FROM tenant_member WHERE tenant_id = '$tenant';"
  echo "\\copy tenant_member FROM '$work/tenant_member.copy'"
  echo "DROP SCHEMA IF EXISTS \\"$schema\\" CASCADE;"
  echo "ALTER SCHEMA \\"$staging\\" RENAME TO \\"$schema\\";"
  echo "INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ('dr.tenant_restore', 'tenant', '$tenant', 'success', json_build_object('backup', '$(basename "$backup")'), '$tenant');"
  echo "COMMIT;"
} > "$work/swap.sql"
"$PSQL" "$target" -X -q -f "$work/swap.sql"

# Verify: every table of the tenant's schema holds exactly the backed-up row count.
while IFS='=' read -r table want; do
  [ -n "$table" ] || continue
  got="$("$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM \\"$schema\\".\\"$table\\"")"
  [ "$want" = "$got" ] || die "$table: expected $want rows for the tenant, found $got"
done < "$work/counts"
log "tenant $tenant restored from $(basename "$backup") in $(( $(date +%s) - started ))s"
`);
}

/** disaster-recovery/restore/restore-tenant.generated.sh (database tenancy) — swap one tenant database. */
export function restoreTenantDatabaseScript(m: ProjectModel): string {
  return file(`${header(`Restore ONE tenant of ${m.name} (database tenancy) from a logical backup; every other tenant stays exactly as it is.`)}
# Usage: restore-tenant.generated.sh <backup.age> <tenant-id> <control-database-url>
# Env:   BACKUP_AGE_IDENTITY  age private key file
#        RESTORE_CONFIRM      must equal <tenant-id> (the tenant's current data is replaced)
#        TENANT_APP_ROLE      the API's login role (default app, if it exists): gets CONNECT and data rights back
# How:   the tenant's dump from the backup is restored into a staging database r_<id> and checked. Then the tenant
#        is held (the API answers 503 for it), its database t_<id> is dropped (open connections are closed) and the
#        staging database takes its name. The registry records the restored database's migration version: if the
#        backup is older than the current code, run \`${stackOf(m).tenants.command('migrate')}\` to bring it forward. Members
#        and the registry row are control data and are not changed. Run it as the schema owner (needs CREATEDB).
[ $# -eq 3 ] || die "usage: $0 <backup.age> <tenant-id> <control-database-url>"
backup="$1"; tenant="$2"; target="$3"
: "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (age private key file) is required}"
printf '%s' "$tenant" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || die "tenant id must be a lowercase uuid"
[ "\${RESTORE_CONFIRM:-}" = "$tenant" ] || die "set RESTORE_CONFIRM=$tenant to replace this tenant's data"
need age
need sha256sum
need tar
need "$PG_RESTORE"
need "$PSQL"
[ -f "$backup" ] || die "backup not found: $backup"
meta="\${backup%.age}.json"
if [ -f "$meta" ]; then
  expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
  [ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "checksum mismatch: the backup is corrupt or was tampered with"
  grep -q '"mode":"logical"' "$meta" || die "tenant restore needs a logical backup"
fi
hex="$(printf '%s' "$tenant" | tr -d -)"
db="t_$hex"
staging="r_$hex"
[ "$("$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM tenant WHERE id = '$tenant'")" = 1 ] || die "tenant $tenant is not in the registry of the target"
role="\${TENANT_APP_ROLE:-app}"
[[ "$role" =~ ^[a-z_][a-z0-9_]*$ ]] || die "TENANT_APP_ROLE must be a plain role name"
[ "$("$PSQL" "$target" -AtX -c "SELECT count(*) FROM pg_roles WHERE rolname = '$role'")" = 1 ] || role=""
work="$(mktemp -d)"
held=0
cleanup() {
  [ "$held" = 0 ] || "$PSQL" "$target" -AtX -q -c "UPDATE tenant SET schema_version = $version_before WHERE id = '$tenant' AND schema_version = -1" >/dev/null 2>&1 || true
  "$PSQL" "$target" -AtX -q -c "DROP DATABASE IF EXISTS \\"$staging\\" WITH (FORCE)" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
started=$(date +%s)
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$work/payload" "$backup"
mkdir -p "$work/bundle"
tar -C "$work/bundle" -xf "$work/payload"
dump="$work/bundle/tenants/$db.dump"
[ -f "$dump" ] || die "tenant $tenant (with its database) is not in this backup"

# Stage: the backed-up database under r_<id>, with the same privileges a provisioned tenant database has.
"$PSQL" "$target" -AtX -q -c "DROP DATABASE IF EXISTS \\"$staging\\" WITH (FORCE)" >/dev/null
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \\"$staging\\""
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "REVOKE ALL ON DATABASE \\"$staging\\" FROM PUBLIC"
staging_url="$(db_url "$target" "$staging")"
"$PSQL" "$staging_url" -AtX -v ON_ERROR_STOP=1 -q -c "REVOKE CREATE ON SCHEMA public FROM PUBLIC"
if [ -n "$role" ]; then
  "$PSQL" "$staging_url" -AtX -v ON_ERROR_STOP=1 -q -c "GRANT USAGE ON SCHEMA public TO \\"$role\\"; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO \\"$role\\"; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO \\"$role\\""
fi
"$PG_RESTORE" --dbname="$staging_url" --no-owner --no-privileges --single-transaction --exit-on-error "$dump"
"$PSQL" "$staging_url" -AtX -v ON_ERROR_STOP=1 -c "SELECT c.relname || '=' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', c.relname), false, true, '')))[1]::text FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1" > "$work/counts"
version="$("$PSQL" "$staging_url" -AtX -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM stackfoundry_tenant_migrations')"

# Swap: hold the tenant (version -1: the API answers 503), replace its database, record the restored version.
version_before="$("$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT schema_version FROM tenant WHERE id = '$tenant'")"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "UPDATE tenant SET schema_version = -1 WHERE id = '$tenant'"
held=1
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS \\"$db\\" WITH (FORCE)"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "ALTER DATABASE \\"$staging\\" RENAME TO \\"$db\\""
[ -z "$role" ] || "$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "GRANT CONNECT ON DATABASE \\"$db\\" TO \\"$role\\""

# Verify: every table of the tenant database holds exactly the backed-up row count.
url="$(db_url "$target" "$db")"
while IFS='=' read -r table want; do
  [ -n "$table" ] || continue
  got="$("$PSQL" "$url" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM \\"$table\\"")"
  [ "$want" = "$got" ] || die "$table: expected $want rows for the tenant, found $got"
done < "$work/counts"
{
  echo "\\set ON_ERROR_STOP 1"
  echo "BEGIN;"
  echo "UPDATE tenant SET schema_version = $version WHERE id = '$tenant';"
  echo "INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ('dr.tenant_restore', 'tenant', '$tenant', 'success', json_build_object('backup', '$(basename "$backup")', 'version', $version), '$tenant');"
  echo "COMMIT;"
} > "$work/finish.sql"
"$PSQL" "$target" -X -q -f "$work/finish.sql"
held=0
log "tenant $tenant restored from $(basename "$backup") in $(( $(date +%s) - started ))s (database version $version)"
`);
}

/**
 * disaster-recovery/export/export-tenant.generated.sh — one tenant's data as an encrypted, checksummed archive of
 * JSON Lines (one file per tenant table), for data portability and offboarding. Works in every multi-tenant mode.
 */
export function exportTenantScript(m: ProjectModel): string {
  const { tables, joins } = tenantRestoreOrder(m);
  const all = [...tables, ...joins];
  const mode = m.tenancy.mode;
  // How to read one table of the tenant: RLS context + tenant_id (shared), its schema (schema), its database (database).
  const query = mode === 'schema'
    ? `SELECT row_to_json(x) FROM \\"$schema\\".\\"$table\\" x`
    : mode === 'database'
      ? `SELECT row_to_json(x) FROM \\"$table\\" x`
      : `SELECT row_to_json(x) FROM \\"$table\\" x WHERE x.tenant_id = '$tenant'`;
  return file(`${header(`Export ONE tenant of ${m.name} (${mode} tenancy): its data as encrypted JSON Lines, nothing of other tenants.`)}
# Usage: export-tenant.generated.sh <tenant-id> <database-url>
# Env:   EXPORT_AGE_RECIPIENT  age public key the archive is encrypted to (the tenant's, or your offboarding key)
#        EXPORT_DIR            where the archive goes (default disaster-recovery/exports, git-ignored)
# Output: <project>-tenant-<id>-<time>.tar.age (tenant.json, members.jsonl, one <table>.jsonl per tenant table) and a
#         .json manifest with row counts and the archive's sha256. The export is recorded in the audit log.${tenantCollections(m).length ? `
#         Document entities: documents/<collection>.jsonl (canonical Extended JSON) and documentCounts; needs MONGO_URL.` : ''}
#         Run it as the schema owner${rowLevelTenancy(m) ? ' (row-level security limits every read to the tenant as well)' : ''}.
# Tables: ${all.join(', ') || '(no tenant tables)'}
[ $# -eq 2 ] || die "usage: $0 <tenant-id> <database-url>"
tenant="$1"; target="$2"
: "\${EXPORT_AGE_RECIPIENT:?EXPORT_AGE_RECIPIENT (age public key) is required: exports are always encrypted}"
printf '%s' "$tenant" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || die "tenant id must be a lowercase uuid"
need age
need tar
need sha256sum
need "$PSQL"
EXPORT_DIR="\${EXPORT_DIR:-$DR_DIR/exports}"
mkdir -p "$EXPORT_DIR"
[ "$("$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM tenant WHERE id = '$tenant'")" = 1 ] || die "tenant $tenant is not in the registry"
hex="$(printf '%s' "$tenant" | tr -d -)"${mode === 'schema' ? `
schema="t_$hex"` : ''}${mode === 'database' ? `
source_url="$(db_url "$target" "t_$hex")"` : mode === 'hybrid' ? `
# Hybrid tenancy: the rows are in the pool, or in the database of the tenant.
case "$("$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT placement FROM tenant WHERE id = '$tenant'")" in
  shared) source_url="$target" ;;
  dedicated) source_url="$(db_url "$target" "t_$hex")" ;;
  *) die "tenant $tenant is being moved: finish the move first" ;;
esac` : `
source_url="$target"`}
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${m.name}-tenant-$hex-$stamp"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/export"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT row_to_json(x) FROM (SELECT id, slug, name, status, created_at FROM tenant WHERE id = '$tenant') x" > "$work/export/tenant.json"
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -c "SELECT row_to_json(x) FROM (SELECT subject, roles, created_at FROM tenant_member WHERE tenant_id = '$tenant' ORDER BY subject) x" > "$work/export/members.jsonl"
counts=""
${all.length === 1 ? '# shellcheck disable=SC2043 # a single tenant-owned table\n' : ''}for table in ${all.join(' ')}; do
  # One statement per table: a consistent snapshot of it.${rowLevelTenancy(m) ? ' The session tenant makes row-level security apply too.' : ''}
  ${rowLevelTenancy(m) ? `PGOPTIONS="-c app.tenant_id=$tenant" ` : ''}"$PSQL" "$source_url" -AtX -v ON_ERROR_STOP=1 -c "${query}" > "$work/export/$table.jsonl"
  n="$(wc -l < "$work/export/$table.jsonl" | tr -d ' ')"
  counts="\${counts:+$counts,}\\"$table\\":$n"
done
${tenantCollections(m).length ? `# Document entities (ADR 0044): the tenant's MongoDB documents, as canonical Extended JSON, one file per collection.
: "\${MONGO_URL:?MONGO_URL is required: tenant documents are part of the export}"
need ${stackOf(m).documents.needs}
documents="$(${stackOf(m).documents.tenants} export "$tenant" "$work/export/documents")"
` : ''}tar -C "$work/export" -cf "$work/payload" .
age --encrypt --recipient "$EXPORT_AGE_RECIPIENT" --output "$EXPORT_DIR/$name.tar.age" "$work/payload"
sum="$(sha256sum "$EXPORT_DIR/$name.tar.age" | cut -d' ' -f1)"
cat > "$EXPORT_DIR/$name.json" <<JSON
{"name":"$name","tenant":"$tenant","createdAt":"$(date -u +%Y-%m-%dT%H:%M:%SZ)","encryption":"age","sha256":"$sum","rowCounts":{$counts}${tenantCollections(m).length ? ',"documentCounts":$documents' : ''}}
JSON
"$PSQL" "$target" -AtX -v ON_ERROR_STOP=1 -q -c "INSERT INTO audit_log (action, resource, resource_id, outcome, details, tenant_id) VALUES ('dr.tenant_export', 'tenant', '$tenant', 'success', json_build_object('export', '$name', 'sha256', '$sum'), '$tenant')"
log "tenant $tenant exported: $EXPORT_DIR/$name.tar.age"
echo "$EXPORT_DIR/$name.tar.age"
`);
}

/**
 * disaster-recovery/migrations/safe-migrate.generated.sh — the only supported way to apply schema migrations in an
 * environment that holds data: encrypted backup, verified by a restore into a scratch database, then the migrations,
 * and on failure the migrations of this run are reverted (or the backup restored, if you ask for it).
 */
export function safeMigrateScript(m: ProjectModel): string {
  return file(`${header(`Apply pending migrations to the ${m.name} database behind a verified backup (P3, ADR 0017).`)}
# Usage: safe-migrate.generated.sh
# Env:   DATABASE_URL (schema owner), BACKUP_AGE_RECIPIENT (age public key), BACKUP_AGE_IDENTITY (age private key file)
#        MIGRATION_VERIFY_DATABASE_URL  empty scratch database: the backup is restored there and checked before
#                                       anything changes (required unless MIGRATION_VERIFY=checksum)
#        MIGRATION_VERIFY=restore|checksum   restore (default) or checksum-only verification (not for production)
#        MIGRATION_ON_FAILURE=revert|restore|none   revert (default) runs down() of the migrations this run applied;
#                                       restore puts the verified backup back (RESTORE_CONFIRM=<db name> required)
#        MIGRATE_CMD  command that applies migrations (default: ${stackOf(m).migrateInCheckout.replace('$ROOT', '<project>')})
: "\${DATABASE_URL:?DATABASE_URL is required}"
: "\${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required}"
ROOT="$(cd "$DR_DIR/.." && pwd)"
MIGRATE_CMD="\${MIGRATE_CMD:-${stackOf(m).migrateInCheckout}}"
VERIFY="\${MIGRATION_VERIFY:-restore}"
ON_FAILURE="\${MIGRATION_ON_FAILURE:-revert}"
case "$VERIFY" in restore|checksum) ;; *) die "MIGRATION_VERIFY must be restore or checksum" ;; esac
case "$ON_FAILURE" in revert|restore|none) ;; *) die "MIGRATION_ON_FAILURE must be revert, restore or none" ;; esac
need sha256sum
need "$PSQL"
# shellcheck disable=SC2086 # MIGRATE_CMD is a command line
status() { $MIGRATE_CMD --status; }
json_num() { sed -n "s/.*\\"$1\\":\\([0-9]*\\).*/\\1/p"; }

before="$(status)" || die "cannot read the migration status (is the API built? npm run build)"
pending="$(printf '%s' "$before" | json_num pending)"
applied_before="$(printf '%s' "$before" | json_num applied)"
if [ "\${pending:-0}" -eq 0 ]; then log "no pending migrations"; exit 0; fi
log "$pending pending migration(s): $(printf '%s' "$before" | sed -n 's/.*"names":\\[\\(.*\\)\\].*/\\1/p')"

# 1. Encrypted backup of the current database.
backup="$(BACKUP_MODE=logical bash "$DR_DIR/backup/backup.generated.sh" | tail -n 1)"
[ -f "$backup" ] || die "backup failed; nothing was migrated"
meta="\${backup%.age}.json"
expected="$(sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p' "$meta")"
[ "$expected" = "$(sha256sum "$backup" | cut -d' ' -f1)" ] || die "backup checksum mismatch; nothing was migrated"

# 2. Verify it: restore into the scratch database and compare row counts with the source.
if [ "$VERIFY" = restore ]; then
  : "\${MIGRATION_VERIFY_DATABASE_URL:?MIGRATION_VERIFY_DATABASE_URL (empty scratch database) is required to verify the backup; MIGRATION_VERIFY=checksum skips it (not for production)}"
  : "\${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY is required to verify the backup by restoring it}"
  [ "$MIGRATION_VERIFY_DATABASE_URL" != "$DATABASE_URL" ] || die "MIGRATION_VERIFY_DATABASE_URL must not be the database being migrated"
${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? `  # Database tenancy: the tenant databases are restored next to the scratch database under a prefix, then dropped.
  verify_prefix="v$(date -u +%H%M%S)$$_"
  drop_verify_tenants() {
    for db in $("$PSQL" "$MIGRATION_VERIFY_DATABASE_URL" -AtX -c "SELECT datname FROM pg_database WHERE datname LIKE '\${verify_prefix}t%'" 2>/dev/null); do
      "$PSQL" "$MIGRATION_VERIFY_DATABASE_URL" -AtX -q -c "DROP DATABASE IF EXISTS \\"$db\\" WITH (FORCE)" >/dev/null 2>&1 || true
    done
  }
  trap drop_verify_tenants EXIT
  RESTORE_TENANT_PREFIX="$verify_prefix" ` : '  '}RESTORE_CONFIRM="$("$PSQL" "$MIGRATION_VERIFY_DATABASE_URL" -AtX -c 'SELECT current_database()')" bash "$DR_DIR/restore/restore-database.generated.sh" "$backup" "$MIGRATION_VERIFY_DATABASE_URL"
  source_counts="$(sed -n 's/.*"rowCounts":\\({[^}]*}\\).*/\\1/p' "$meta")"
  restored_counts="$("$PSQL" "$MIGRATION_VERIFY_DATABASE_URL" -AtX -v ON_ERROR_STOP=1 -c "${rowCountSql(m)}")"
  [ "$(printf '%s' "$source_counts" | tr -d ' ')" = "$(printf '%s' "$restored_counts" | tr -d ' ')" ] || die "backup verification failed: restored row counts $restored_counts differ from $source_counts; nothing was migrated"
  log "backup verified by restore: $backup"
else
  log "WARNING: backup verified by checksum only (MIGRATION_VERIFY=checksum)"
fi

# 3. Migrate. Each migration runs in its own transaction: a failing one leaves no partial change behind.
report="\${backup%.age}.migration.json"
started=$(date +%s)
# shellcheck disable=SC2086
if $MIGRATE_CMD; then
  after_status="$(status)"
  cat > "$report" <<JSON
{"outcome":"applied","backup":"$(basename "$backup")","verification":"$VERIFY","appliedBefore":$applied_before,"appliedAfter":$(printf '%s' "$after_status" | json_num applied),"seconds":$(( $(date +%s) - started ))}
JSON
  log "migrated; pre-migration backup kept at $backup"
  exit 0
fi

log "ERROR: migration failed"
now="$(printf '%s' "$(status)" | json_num applied)"
ran=$(( \${now:-$applied_before} - applied_before ))
case "$ON_FAILURE" in
  revert)
    if [ "$ran" -gt 0 ]; then
      log "reverting the $ran migration(s) this run applied"
      # shellcheck disable=SC2086
      $MIGRATE_CMD --revert "$ran" || log "ERROR: revert failed; restore the backup: disaster-recovery/runbooks/migration-rollback.md"
    fi ;;
  restore)
    log "restoring the verified pre-migration backup"
    ${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? 'RESTORE_TENANT_PREFIX="" ' : ''}bash "$DR_DIR/restore/restore-database.generated.sh" "$backup" "$DATABASE_URL" ;;
  none) ;;
esac
cat > "$report" <<JSON
{"outcome":"failed","backup":"$(basename "$backup")","verification":"$VERIFY","appliedBefore":$applied_before,"appliedByThisRun":$ran,"onFailure":"$ON_FAILURE"}
JSON
die "migration failed (on failure: $ON_FAILURE); backup kept at $backup"
`);
}

/** disaster-recovery/migrations/rollback-migration.generated.sh — undo applied migrations, or go back to a backup. */
export function rollbackMigrationScript(m: ProjectModel): string {
  return file(`${header(`Roll back schema migrations of the ${m.name} database.`)}
# Usage: rollback-migration.generated.sh revert <n>          run down() of the last n migrations (keeps data the
#                                                           down() can keep; see each migration's header)
#        rollback-migration.generated.sh restore <backup.age>  restore a pre-migration backup (all writes since are lost)
# Env:   DATABASE_URL; for restore also BACKUP_AGE_IDENTITY and RESTORE_CONFIRM=<database name>
: "\${DATABASE_URL:?DATABASE_URL is required}"
ROOT="$(cd "$DR_DIR/.." && pwd)"
MIGRATE_CMD="\${MIGRATE_CMD:-${stackOf(m).migrateInCheckout}}"
[ $# -eq 2 ] || die "usage: $0 revert <n> | restore <backup.age>"
case "$1" in
  revert)
    [[ "$2" =~ ^[1-9][0-9]*$ ]] || die "revert needs a positive number"
    # shellcheck disable=SC2086
    $MIGRATE_CMD --revert "$2" ;;
  restore)
    ${(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? 'RESTORE_TENANT_PREFIX="" ' : ''}bash "$DR_DIR/restore/restore-database.generated.sh" "$2" "$DATABASE_URL" ;;
  *) die "usage: $0 revert <n> | restore <backup.age>" ;;
esac
log "rollback ($1) finished"
`);
}
