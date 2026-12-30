#!/usr/bin/env bash
# Proves the newest backup made by deploy/backend/backup-db.sh can be restored: restores it into a throwaway
# database (amberx_restore_check), counts the rows of every table there and in the source database, prints the
# counts side by side, then drops the throwaway database. Exits non-zero on any difference, a table on one side
# only, or a restore that fails. The source's counts are the ones backup-db.sh read in the dump's own snapshot
# (<dump>.counts), so rows the console writes meanwhile are no false alarm; the source's counts now are shown too.
#
#   deploy/backend/verify-backup.sh [--file <dump>]
#
# The source database is only read (one count per table); create, restore and drop happen in
# amberx_restore_check, reached through the maintenance database postgres. A dump with no .counts file is
# compared with the source as it is now: then rows written after the dump show up as a difference.
#
# Same environment as backup-db.sh: AMBERX_BACKUP_DATABASE_URL (or the data container's admin when unset),
# AMBERX_BACKUP_DB (amberx), AXF_DATA_DB (axf-data-db), AXF_DATA_PG_ADMIN (axf), AXF_BACKEND_BACKUPS
# (~/hub/data/axf-backend/backups). The role in AMBERX_BACKUP_DATABASE_URL needs CREATEDB; the admin always has it.
set -euo pipefail
umask 077

DEST="${AXF_BACKEND_BACKUPS:-$HOME/hub/data/axf-backend/backups}"
PG_CONTAINER="${AXF_DATA_DB:-axf-data-db}"
PG_ADMIN="${AXF_DATA_PG_ADMIN:-axf}"
URL="${AMBERX_BACKUP_DATABASE_URL:-}"
CHECK_DB=amberx_restore_check
FILE=""

say() { printf '%s\n' "$*"; }
die() { printf 'verify-backup: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --file) FILE="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) printf 'verify-backup: unknown argument %s\n' "$1" >&2; exit 2 ;;
  esac
done

url_db_name() { local u="${1%%\?*}"; printf '%s' "${u##*/}"; }
url_with_db() { local u="$1" q=""; case "$u" in *\?*) q="?${u#*\?}"; u="${u%%\?*}" ;; esac; printf '%s/%s%s' "${u%/*}" "$2" "$q"; }

if [ -n "$URL" ]; then
  case "$URL" in postgres://*/*|postgresql://*/*) ;; *) die "AMBERX_BACKUP_DATABASE_URL is not a postgresql://…/<database> address." ;; esac
  SRC="${AMBERX_BACKUP_DB:-$(url_db_name "$URL")}"
else
  SRC="${AMBERX_BACKUP_DB:-amberx}"
fi
case "$SRC" in ''|*[!a-z0-9_]*) die "the database name is lower case letters, digits and _." ;; esac
case "$SRC" in "$CHECK_DB"|postgres) die "the source database cannot be $SRC." ;; esac

# pg <database> <tool> [args…]: runs a Postgres tool connected to <database> (stdin and stdout pass through).
pg() {
  local db="$1" tool="$2"; shift 2
  if [ -n "$URL" ]; then
    AXF_PGURL="$(url_with_db "$URL" "$db")"; export AXF_PGURL
    if command -v "$tool" >/dev/null 2>&1; then
      sh -c 'exec "$0" -d "$AXF_PGURL" "$@"' "$tool" "$@"
    else
      docker exec -i -e AXF_PGURL "$PG_CONTAINER" sh -c 'exec "$0" -d "$AXF_PGURL" "$@"' "$tool" "$@"
    fi
  else
    docker exec -i "$PG_CONTAINER" "$tool" -U "$PG_ADMIN" -d "$db" "$@"
  fi
}
sql() { pg "$1" psql -X -q -A -t --no-password -v ON_ERROR_STOP=1; }

# One line per table, "schema.table|rows", sorted; every ordinary and partitioned table outside the catalogs.
COUNTS_SQL="SELECT format('SELECT %L || ''|'' || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
  ORDER BY 1 \\gexec"
counts() { printf '%s\n' "$COUNTS_SQL" | sql "$1" | LC_ALL=C sort; }

if [ -z "$FILE" ]; then
  # shellcheck disable=SC2012 # names are ours: <db>-<UTC stamp>.dump, no spaces
  FILE="$(ls -1 "$DEST/$SRC"-*.dump 2>/dev/null | LC_ALL=C sort | tail -n 1 || true)"
  [ -n "$FILE" ] || die "no backup of $SRC in $DEST; run deploy/backend/backup-db.sh first."
fi
[ -s "$FILE" ] || die "$FILE is missing or empty."

TMP="$(mktemp -d)"
drop_check() { printf 'SET client_min_messages = warning; DROP DATABASE IF EXISTS %s WITH (FORCE);\n' "$CHECK_DB" | sql postgres >/dev/null; }
cleanup() { drop_check || printf 'verify-backup: could not drop %s; drop it by hand.\n' "$CHECK_DB" >&2; rm -rf "$TMP"; }
trap cleanup EXIT

say "backup:  $FILE ($(du -h "$FILE" | cut -f1))"
say "source:  $SRC"
drop_check
printf 'CREATE DATABASE %s;\n' "$CHECK_DB" | sql postgres >/dev/null || die "could not make the throwaway database $CHECK_DB."
pg "$CHECK_DB" pg_restore --no-owner --no-acl --exit-on-error --no-password < "$FILE" 2> "$TMP/restore.err" \
  || { sed 's/^/  /' "$TMP/restore.err" >&2; die "the restore into $CHECK_DB failed."; }

counts "$SRC" > "$TMP/now" || die "could not count the rows of $SRC."
counts "$CHECK_DB" > "$TMP/restored" || die "could not count the rows of $CHECK_DB."
if [ -s "$FILE.counts" ]; then
  # the source's counts in the dump's own snapshot (backup-db.sh): what the restore must match exactly
  LC_ALL=C sort "$FILE.counts" > "$TMP/source"
  say "compare: the source's row counts read in the dump's snapshot ($(basename "$FILE").counts)"
else
  cp "$TMP/now" "$TMP/source"
  say "compare: the source's row counts now (this backup has no .counts file; rows written since the dump differ)"
fi

LC_ALL=C join -t '|' -a 1 -a 2 -e '-' -o 0,1.2,2.2 "$TMP/source" "$TMP/restored" > "$TMP/pair"
LC_ALL=C join -t '|' -a 1 -e '-' -o 0,1.2,1.3,2.2 "$TMP/pair" "$TMP/now" > "$TMP/all"
printf '\n%-60s %12s %12s %12s  %s\n' TABLE SOURCE RESTORED "SOURCE NOW" ""
bad=0; moved=0; n=0
while IFS='|' read -r table src restored now; do
  n=$((n + 1))
  mark=""
  if [ "$src" != "$restored" ]; then mark="DIFFERENT"; bad=$((bad + 1))
  elif [ "$now" != "$src" ]; then mark="(written since the dump)"; moved=$((moved + 1)); fi
  printf '%-60s %12s %12s %12s  %s\n' "$table" "$src" "$restored" "$now" "$mark"
done < "$TMP/all"
say ""
[ "$n" -gt 0 ] || die "no tables were counted."
if [ "$bad" -gt 0 ]; then
  say "FAILED: $bad of $n tables differ between the source and the restored backup."
  exit 1
fi
since=""; [ "$moved" -eq 0 ] || since="; $moved changed in $SRC since the dump (not a fault)"
say "OK: all $n tables have the same row count in the source and the restored backup$since; dropping $CHECK_DB."
