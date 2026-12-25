# New console file store: photos, videos and files, walled off per app and plugin

Build `pv1`, plan `p-203284ea`, branch `claude/pv1-p-203284ea`. Fable. Dec 24 2026.

Brett (voice, Dec 24 2026): a shared place for photos and files too, with everything walled off.

## What changed

Before, the new console had nowhere to keep a file: its container is read-only with no volume and its database had
no place for one.

Now there is one file store, amberx-files@1, that every app and plugin uses through one framework API
(`framework/core/amberx-files.ts`; a plugin gets its own as `ctx.files`):

- **Records in Postgres, bytes outside it.** A file's record (name, type, size, checksum, who, when, folder, tags)
  is a row in its owner's own schema (`amberx_files`, with `amberx_file_grants` for sharing), walled off by Postgres
  like the owner's other rows. The bytes are on a folder of the server (`/var/lib/devconsole-files`) that only a new
  small container mounts: `devconsole-files`, on the internal network, no published port, no route from outside,
  read-only except that folder. The console's container still has no volume; bytes pass through it as streams.
- **Walls, held twice.** The store only ever acts for the owner it was made for. The service checks every request
  itself: each carries an access signed for one owner, one file and one use, good for minutes, with a key of that
  owner's own; the place on the disk is worked out from the access. Asking for another owner's file is refused by
  the service (403) whatever the page or the host let through. Sharing is a grant for one file to one owner, and
  can be taken back. A file's name or folder is words in the record; the disk only ever sees the owner and a
  26-character id the console made.
- **Big files.** Uploads go in 4 MB pieces; a piece that is cut off keeps what arrived and the upload carries on
  from there (the page does it by itself, with progress). Files are read whole or in parts, so a video plays
  without being downloaded whole.
- **Types from content.** A file that says it is a photo, a video, sound or a PDF and is not is refused and nothing
  of it is kept. Only pictures, video and sound are sent out as what they are; everything else is a download, with
  `nosniff` and a sandbox, so nothing uploaded runs or shows as a page of the console.
- **Small versions.** A photo gets 320 px and 1600 px versions, a video two stills (ffmpeg in the service's
  container). Made once, kept. The original is never changed (checked byte for byte).
- **Space.** An app and its plugins share a limit (10 GB until he sets one), the server keeps room free (20 GB
  until he sets it; the service has its own 5 GB floor on top), and an upload that would break either is refused
  saying why, with the numbers. A warning is told once when an app passes the level he sets (80 % by default) or the
  whole store does.
- **Trash, uninstall, orphans.** Deleted files stay 30 days. Uninstalling an owner removes its records after the
  uninstall's backup (they are in it) and sets its bytes aside for the same 14 days; `db.restore` brings both back
  together. Bytes with no record are listed, never removed by themselves (removing one is a named, confirmed
  command).
- **Backups.** `deploy/amberx-files-backup.sh`, nightly from cron: it holds removals, dumps the console's database,
  copies the files beside the dump as hard links, releases the hold, keeps the newest 7. A record is never in a
  backup without its file.
- **Files section in every app's settings**: use against the limit, Upload, the limit, the biggest files, the
  trash, the warning level; from the Developer level the server's room, the room kept free, the warnings, the files
  nobody refers to.
- **24 commands** (`amberx.files.*`), each with an address and words to say: the same by tap, voice, REST and MCP.

Not touched: the old console's files, the gallery, Media Drop (a build of its own).

## How much room the backups take

- Today: nothing to speak of. The store is empty, and the dump of the console's database is a few hundred KB.
- As it fills: the backups are on the same disk as the files and are hard links, so a file that did not change
  takes no room a second time. The cost is the nightly dumps (7 of them, each the size of the console's database
  compressed) plus the files removed in the last 7 days, which stay until their backup is the oldest and goes.
  So: files removed for good free their room up to 7 days late.
- What this does not do: protect against losing the disk. The server has one disk (387 GB, 104 GB free when
  measured here). An off-server copy would take the full size of the store wherever it goes; it is one rsync of
  the newest backup folder and is not set up.
- The service's image is 973 MB (Debian's ffmpeg brings most of it).

## Tests

- `framework/core/amberx-files.test.ts`, 126 checks, the store and the service whole around a volume in memory:
  another app and an app's own plugin refused (through the store, and at the service with a real access of the
  other owner, a changed one, one signed with another secret, none); a link that ran out; grant and revoke; an
  upload cut off mid-piece that carries on, a piece from the wrong place, a wrong checksum; parts of a file; a
  full disk (the reserve and the service's own floor) and an app over its limit, each with its reason; the warning
  told once; delete, restore, 30 days, empty the trash, a backup's hold; uninstall, restore, 14 days, an uninstall
  while the service was away; `../../etc/passwd` and other bad names, folders, owners and ids; a page called a
  photo, a page and a script-carrying drawing only ever a download; orphans listed and never swept.
- `services/amberx-files/service.test.ts`, 30 checks on a real disk with real ffmpeg over real HTTP: nothing can
  leave the volume; a real photo and video made small with the original untouched; a socket destroyed mid-upload
  and the upload carried on; 206 parts; the wall over HTTP; a full disk; uninstall and restore as renames; the
  backup script (dump and files together, taken under the hold, no room twice, a removed file still in it, the
  newest kept, a failed dump keeps nothing).
- `apps/devconsole/server/files-store.test.ts`, 48 checks through the console's host: upload by REST cut off and
  carried on; links only for a signed-in hub admin, not from another site, not after they ran out; a plugin handed
  its own files and not its app's; nine things by voice; every button of the Files section runs a registered
  command; the screen still draws with the service away; the host's code cannot write a file.
- `apps/devconsole/server/db-walls.test.ts`, 100 checks (15 new) against a real Postgres 16: the record is a row
  in the owner's schema, raw SQL across is refused (42501), no column holds bytes, uninstall backs the records up
  and restore brings records, grant and bytes back, a schema made before files existed gets its tables.
- `deploy/dryrun/devconsole.sh`, 24 checks (3 new): the file service's container (internal network, no port, no
  route, read-only but the one folder), the shell's container still without a volume, the secret never in an
  argument, the backup cron.
- The real image was built and run once here (read-only, as its own user): a photo and a video uploaded through it
  came back with their small versions. It was removed afterwards.
- Every other shell test still passes (`amberx-*.test.ts`, `host.test.ts`, the sandbox plugin).

## Files

- `framework/core/amberx-files.ts`: the API, the access tokens, type sniffing, names
- `framework/core/amberx-files-service.ts`: the service's rules (pure; the disk is handed in)
- `framework/core/amberx-files-commands.ts`: the commands and the Files settings section
- `framework/core/amberx-db.ts`, `amberx-db-schema.sql`, `amberx-db-standin.ts`: file tables in every owner's
  schema (database version 3), in the uninstall backup and the restore; `db.after`, `db.owners`
- `framework/core/amberx-shell.ts`, `amberx-plugin-contract.ts`, `amberx-plugin-loader.ts`,
  `AMBERX-PLUGIN-CONTRACT.md`: `ctx.files`
- `framework/core/amberx-settings.ts`: other parts may add sections; rows of words with buttons
- `services/amberx-files/`: the volume on a disk, ffmpeg, HTTP, the image
- `apps/devconsole/server/files-relay.ts`, `main.ts`, `host.ts`, `main.mjs`: `/api/files/<access>`, wiring, the page
- `deploy/install-devconsole.sh`, `deploy/amberx-files-backup.sh`, `deploy/dryrun/devconsole.sh`,
  `framework/cli/ci-checks.mjs` (check `amberx-files`)

## Before this merges: the sandbox

Not done in this step, for the same reason as the database walls: the sandbox is built by the live checkout's
installer, which does not know the file service until this is merged. Run from this branch's installer the sandbox
gets its own (`devconsole-sandbox-files`, `/var/lib/devconsole-sandbox-files`) by itself. Until then the sandbox
runs this branch with no file store: the Files section is absent and files answer `not_available`; nothing else
changes. To review files in the sandbox before the merge, the sandbox has to be installed once with this branch's
`deploy/install-devconsole.sh` (and its database needs the walls of the previous step, whose set-up now also makes
the file tables).

## Known gaps

- **The warning does not reach the phone yet.** It is saved, shown in the Files section, told by "show the file
  warnings" and written to the host's log. The new console has no notification channel to Phone Connect, and the
  old console's alert hub may not be touched. This needs the new console's notifications (Phone Connect 2.0).
- **Phone Connect was not changed.** It does not know the new console at all yet, so there was nothing in it to
  bring up to date.
- **No Library Manager to register with.** The file store is a framework library and its settings panel is the
  Files section; the new console has no Library Manager yet.
- **MCP**: the commands are registered like every other; the new console has no MCP endpoint of its own in this
  repo to test them through. REST and voice were tested over HTTP.
- An app has no screen of its own in its window yet, so files are uploaded and managed from its settings.
- HEIC photos get small versions only if the container's ffmpeg can read them; if not they are kept without.
- Looking through the volume for use and orphans walks every file; fine now, worth an index when it holds many.
- Taking the walls down (`amberx_admin.unwall()`, for a checkout that predates them) drops the file records with
  the schemas (they are in the 14-day backups); the bytes stay and are listed as orphans.
- Kotlin twin deferred (Android on hold).
