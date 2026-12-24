#!/usr/bin/env bash
# The backup of the file store (amberx-files@1): the records and the files together, so a restore never has one
# without the other. Run nightly by /etc/cron.d/amberx-files (installed by deploy/install-devconsole.sh), as root.
#
#   1. puts the hold file on the volume: the file service removes and moves nothing while it is there
#   2. dumps the console's database (the records of every owner's files are in it) to records.sql.gz
#   3. copies the volume beside it as hard links: a file that did not change takes no room a second time
#   4. takes the hold away, marks the backup done, and keeps the newest $KEEP (7)
# A file that was uploaded while it ran is in the copy without a record (listed as an orphan after a restore, never
# lost); a record is never there without its file, because nothing was removed between 2 and 3.
#
# Room: the copies are on the same disk as the volume, so they cost only the dumps (a few MB) plus the files that
# were removed since (kept until their backup is the oldest of $KEEP and goes). They guard against a delete, a bad
# build or a bad restore, not against losing the disk: an off-server copy is one rsync of the newest folder.
#
# Restore (the console stopped):  gunzip -c <backup>/records.sql.gz | psql …   and   cp -a <backup>/files/. <volume>/
#
#   AMBERX_FILES_VOLUME   the volume's folder on the host        AMBERX_FILES_BACKUPS  where the backups go
#   AMBERX_FILES_DUMP_CMD what writes the dump to stdout (pg_dump of the console's database, in the data container)
#   AMBERX_FILES_BACKUP_KEEP  how many to keep (7)
set -euo pipefail

VOLUME="${AMBERX_FILES_VOLUME:?the volume folder}"
DEST="${AMBERX_FILES_BACKUPS:?the backups folder}"
DUMP="${AMBERX_FILES_DUMP_CMD:?the command that dumps the records}"
KEEP="${AMBERX_FILES_BACKUP_KEEP:-7}"
case "$KEEP" in ''|*[!0-9]*|0) echo "AMBERX_FILES_BACKUP_KEEP is a number, 1 or more" >&2; exit 2 ;; esac
[ -d "$VOLUME" ] || { echo "the volume $VOLUME is not there" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || [ -n "${AMBERX_FILES_BACKUP_DRY:-}" ] || { echo "Run this as root." >&2; exit 1; }

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DEST/$STAMP"
HOLD="$VOLUME/hold"
mkdir -p "$DEST"
exec 9> "$DEST/.lock"
flock -n 9 || { echo "another backup is running" >&2; exit 0; }

ok=0
finish() {
  rm -f "$HOLD"
  [ "$ok" = 1 ] || rm -rf "$OUT"
}
trap finish EXIT

mkdir -p "$OUT"
date -u +%Y-%m-%dT%H:%M:%SZ > "$HOLD"
# the dump first, the files second, nothing removed in between
$DUMP | gzip -c > "$OUT/records.sql.gz"
[ "${PIPESTATUS[0]}" -eq 0 ] && [ -s "$OUT/records.sql.gz" ] || { echo "the records could not be dumped: no backup was kept" >&2; exit 1; }
mkdir "$OUT/files"
for part in areas retired; do
  [ ! -d "$VOLUME/$part" ] || cp -al "$VOLUME/$part" "$OUT/files/$part"
done
rm -f "$HOLD"
date -u +%Y-%m-%dT%H:%M:%SZ > "$OUT/done"
ok=1

# keep the newest $KEEP that finished
ls -1 "$DEST" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | tail -n "+$((KEEP + 1))" | while read -r old; do rm -rf "${DEST:?}/$old"; done
echo "backup $STAMP: $(du -sh "$OUT/records.sql.gz" | cut -f1) of records, $(find "$OUT/files" -type f | wc -l) files"
