#!/usr/bin/env bash
# Full backup of the console's Postgres database (amberx) before any piece of the console split, and before any
# store is linked to axHub. One pg_dump in custom format into a dated file under ~/hub/data/axf-backend/backups/
# (persistent data lives under ~/hub/data, never in the repo or a temp folder). It only reads the database.
#
#   deploy/backend/backup-db.sh
#
# Beside it, <dump>.counts holds the row count of every table, read in the very snapshot the dump was taken from.
# Ends by printing the file, its size and the number of tables in it. Exits non-zero, and keeps no file, when the
# dump fails or holds no tables. See deploy/backend/BACKUP.md for when to run it and how to restore.
#
# Where the database is (environment only; the address is never printed and never an argument on the host):
#   AMBERX_BACKUP_DATABASE_URL  a postgresql URL (role, password, host, database), a role that can read every schema
#                         (not the console's own AMBERX_DATABASE_URL: that role is fenced in and pg_dump is refused).
#                         The dump runs with the host's pg_dump when there is one, else inside $AXF_DATA_DB with the
#                         address handed over as an environment variable.
#   (unset)               the data container's own admin, the way deploy/install-devconsole.sh reaches it:
#                         docker exec $AXF_DATA_DB as $AXF_DATA_PG_ADMIN on database $AMBERX_BACKUP_DB.
#   AMBERX_BACKUP_DB      the database to dump (amberx; the sandbox console's is amberx_sandbox)
#   AXF_DATA_DB           the Postgres container (axf-data-db)     AXF_DATA_PG_ADMIN  its admin role (axf)
#   AXF_BACKEND_BACKUPS   where the dumps go (~/hub/data/axf-backend/backups)
set -euo pipefail
umask 077

DEST="${AXF_BACKEND_BACKUPS:-$HOME/hub/data/axf-backend/backups}"
PG_CONTAINER="${AXF_DATA_DB:-axf-data-db}"
PG_ADMIN="${AXF_DATA_PG_ADMIN:-axf}"
URL="${AMBERX_BACKUP_DATABASE_URL:-}"

say() { printf '%s\n' "$*"; }
die() { printf 'backup-db: %s\n' "$*" >&2; exit 1; }

url_db_name() { local u="${1%%\?*}"; printf '%s' "${u##*/}"; }
url_with_db() { local u="$1" q=""; case "$u" in *\?*) q="?${u#*\?}"; u="${u%%\?*}" ;; esac; printf '%s/%s%s' "${u%/*}" "$2" "$q"; }

if [ -n "$URL" ]; then
  case "$URL" in postgres://*/*|postgresql://*/*) ;; *) die "AMBERX_BACKUP_DATABASE_URL is not a postgresql://…/<database> address." ;; esac
  DB="${AMBERX_BACKUP_DB:-$(url_db_name "$URL")}"
  AXF_PGURL="$(url_with_db "$URL" "$DB")"; export AXF_PGURL
else
  DB="${AMBERX_BACKUP_DB:-amberx}"
fi
case "$DB" in ''|*[!a-z0-9_]*) die "the database name is lower case letters, digits and _." ;; esac

# pg <tool> [args…]: runs a Postgres tool connected to $DB (stdin and stdout pass through).
pg() {
  local tool="$1"; shift
  if [ -n "$URL" ] && command -v "$tool" >/dev/null 2>&1; then
    sh -c 'exec "$0" -d "$AXF_PGURL" "$@"' "$tool" "$@"
  elif [ -n "$URL" ]; then
    docker exec -i -e AXF_PGURL "$PG_CONTAINER" sh -c 'exec "$0" -d "$AXF_PGURL" "$@"' "$tool" "$@"
  else
    docker exec -i "$PG_CONTAINER" "$tool" -U "$PG_ADMIN" -d "$DB" "$@"
  fi
}
# pg_list < dump: the dump's table of contents (needs no database).
pg_list() {
  if command -v pg_restore >/dev/null 2>&1; then pg_restore -l; else docker exec -i "$PG_CONTAINER" pg_restore -l; fi
}

if [ -z "$URL" ] || ! command -v pg_dump >/dev/null 2>&1; then
  command -v docker >/dev/null 2>&1 || die "no pg_dump here and no docker to reach $PG_CONTAINER."
  docker inspect -f '{{.State.Running}}' "$PG_CONTAINER" 2>/dev/null | grep -qx true || die "the Postgres container $PG_CONTAINER is not running."
fi

mkdir -p "$DEST"
chmod 700 "$DEST"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$DEST/$DB-$STAMP.dump"
PART="$FILE.partial"
COUNTS="$FILE.counts"
trap 'rm -f "$PART" "$COUNTS.partial"; [ -z "${HOLD_PID:-}" ] || kill "$HOLD_PID" 2>/dev/null' EXIT

# One line per table, "schema.table|rows", sorted; every ordinary and partitioned table outside the catalogs.
# The same query is in verify-backup.sh.
COUNTS_SQL="SELECT format('SELECT %L || ''|'' || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
  ORDER BY 1 \\gexec"

# A read-only transaction holds one snapshot; the dump and the row counts both read that snapshot, so the counts
# are exactly what is in the dump even while the console keeps writing (verify-backup.sh compares against them).
coproc HOLD { pg psql -X -q -A -t --no-password -v ON_ERROR_STOP=1 2>&1; }
printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&"${HOLD[1]}"
IFS= read -r -t 30 SNAPSHOT <&"${HOLD[0]}" || die "could not open a snapshot of $DB."
case "$SNAPSHOT" in *[!0-9A-Fa-f-]*|'') die "could not open a snapshot of $DB: $SNAPSHOT" ;; esac

pg pg_dump -Fc --no-password --snapshot="$SNAPSHOT" > "$PART" || die "pg_dump of $DB failed; no backup was kept."
[ -s "$PART" ] || die "the dump of $DB is empty; no backup was kept."
TABLES="$(pg_list < "$PART" | grep -E '^[0-9]+; [0-9]+ [0-9]+ TABLE ' | grep -vc '^[0-9]*; [0-9]* [0-9]* TABLE DATA ' || true)"
[ "${TABLES:-0}" -gt 0 ] || die "the dump of $DB holds no tables; no backup was kept."

printf '%s\n' "$COUNTS_SQL" "SELECT '-- end of counts';" >&"${HOLD[1]}"
: > "$COUNTS.partial"
while IFS= read -r -t 300 line <&"${HOLD[0]}"; do
  [ "$line" = '-- end of counts' ] && break
  case "$line" in *'|'*) printf '%s\n' "$line" >> "$COUNTS.partial" ;; *) die "could not count the rows of $DB: $line" ;; esac
done
[ "$line" = '-- end of counts' ] || die "could not count the rows of $DB."
printf 'COMMIT;\n' >&"${HOLD[1]}"
hold_in="${HOLD[1]}"
exec {hold_in}>&-
wait "$HOLD_PID" 2>/dev/null || true
HOLD_PID=""
LC_ALL=C sort -o "$COUNTS.partial" "$COUNTS.partial"
mv "$PART" "$FILE"
mv "$COUNTS.partial" "$COUNTS"
trap - EXIT

say "backup:  $FILE"
say "size:    $(du -h "$FILE" | cut -f1) ($(stat -c %s "$FILE") bytes)"
say "tables:  $TABLES ($(wc -l < "$COUNTS") counted in the dump's snapshot: $COUNTS)"
