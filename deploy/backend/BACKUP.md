# Back up the database first

The console is being split in two: the back end in its own container (`axf-backend`), the console only the screen,
and axHub gets a direct link to every store. No data moves in the split: every row stays in Postgres, database
`amberx` in the data container `axf-data-db`. These three scripts make that safe:

| Script | What it does | Changes |
| --- | --- | --- |
| `backup-db.sh` | full `pg_dump` (custom format) of the database to `~/hub/data/axf-backend/backups/<db>-<UTC stamp>.dump`, plus `<dump>.counts`: every table's row count read in the dump's own snapshot | writes the dump only; reads the database |
| `verify-backup.sh` | restores the newest dump into the throwaway database `amberx_restore_check`, compares every table's rows with the source, prints the table, drops the throwaway database | only `amberx_restore_check`; reads counts from the source |
| `undo.sh` | points everything back at the console: axHub's `devconsole` service back to the console, the console's back end address removed, the back end container stopped | no data moved or deleted |

## When to run them

1. **Before every piece of the split**, and **before every store is linked to axHub** (one store at a time):
   `backup-db.sh`, then `verify-backup.sh`. Go on only when the check says `OK`.
2. **Sandbox first.** Do the piece on the sandbox (`amberx_sandbox`, the sandbox console), check it, then the live.
3. **When a piece goes wrong:** `undo.sh` (sandbox), `undo.sh --live` (live). It is safe to run again; parts that
   are already undone say *nothing to do*.

```bash
# sandbox
AMBERX_BACKUP_DB=amberx_sandbox deploy/backend/backup-db.sh
AMBERX_BACKUP_DB=amberx_sandbox deploy/backend/verify-backup.sh
deploy/backend/undo.sh --dry-run          # what it would do
deploy/backend/undo.sh

# live (only after the same piece passed on the sandbox)
deploy/backend/backup-db.sh               # AMBERX_BACKUP_DB defaults to amberx
deploy/backend/verify-backup.sh
deploy/backend/undo.sh --live             # refused without --live
```

Run them as root on the VPS, from the repo checkout.

## Where the database is

From the environment only; the address is never printed, never written to the repo, never a command-line
argument on the host.

- **Unset (the default):** the data container's own admin, the way `deploy/install-devconsole.sh` reaches it:
  `docker exec axf-data-db … -U axf -d $AMBERX_BACKUP_DB`. No password is needed or kept.
- **`AMBERX_BACKUP_DATABASE_URL` (a postgresql URL: role, password, host, database):** any other server. The role must read
  every schema (and have CREATEDB for the check). The console's own `AMBERX_DATABASE_URL` will not do: its role is
  fenced in by the database walls and `pg_dump` is refused. With no `pg_dump` on the host, the tools run inside
  `$AXF_DATA_DB` with the address handed over as an environment variable.

Other names: `AMBERX_BACKUP_DB` (amberx), `AXF_DATA_DB` (axf-data-db), `AXF_DATA_PG_ADMIN` (axf),
`AXF_BACKEND_BACKUPS` (~/hub/data/axf-backend/backups). `undo.sh`: `AXF_BACKEND_CONTAINER` (live `axf-backend`,
sandbox `axf-backend-sandbox`), `DEVCONSOLE_ENV_FILE` (live `/etc/devconsole/env`, sandbox
`/etc/devconsole-sandbox/env`), `AXF_BACKEND_ADDRESS_KEY` (`AMBERX_BACKEND_URL`), `AMBERX_MCP_TOKEN` (read from
the connection file's own env file when unset).

## What the check proves

`backup-db.sh` holds one read-only snapshot open; the dump and the row counts both read it, so `<dump>.counts` is
exactly what the dump holds even while the console keeps writing. `verify-backup.sh` restores the dump and
compares the restored counts with those: any difference, or a table on one side only, fails (exit 1). The
source's counts now are shown in a fourth column; a table written to since the dump is marked *(written since the
dump)* and is not a fault. A dump without a `.counts` file is compared with the source as it is now.

Exit codes: 0 good, 1 failed (no dump kept / a difference / restore failed), 2 usage.

## How to restore

A restore replaces data, so it is never done by these scripts. Stop what writes to the database first (the
console, and the back end when it runs), then:

```bash
F=~/hub/data/axf-backend/backups/amberx-<stamp>.dump    # the dump to go back to (check it first with verify-backup.sh --file "$F")
docker stop devconsole axf-backend 2>/dev/null
# keep what is there now, in case the restore is the mistake
deploy/backend/backup-db.sh
# put the dump back: drops and re-makes every object in the dump, keeps owners and grants
docker exec -i axf-data-db pg_restore -U axf -d amberx --clean --if-exists --exit-on-error < "$F"
docker start devconsole
```

- Restore into a new database instead (safer when only some rows are wanted): `CREATE DATABASE amberx_restored;`
  then `pg_restore -U axf -d amberx_restored --no-owner --no-acl < "$F"` and copy the rows over.
- One table only: `pg_restore -U axf -d amberx --clean --if-exists -t <table> -n <schema> < "$F"`.
- The sandbox is the same with `amberx_sandbox` and the container `devconsole-sandbox`.

## Keeping them

Dumps are kept until removed by hand; the folder is `0700`, the files `0600` (they hold every row, credentials
included). An off-server copy is one `rsync` of the newest `.dump` and its `.counts`.
