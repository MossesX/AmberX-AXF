# amberx-files: the file service of the new console

The bytes of every app's and plugin's photos, videos and files (amberx-files@1), on a folder of the server that only
this container mounts. The records (name, type, size, checksum, who, when, folder, tags) are not here: they are rows
in Postgres, in each owner's own schema (`framework/core/amberx-db.ts`).

| Part | Where |
| --- | --- |
| The API apps and plugins use (`ctx.files`, `files.of(owner)`) | `framework/core/amberx-files.ts` |
| The service's rules (the wall, pieces, parts, types, room, set aside) | `framework/core/amberx-files-service.ts` |
| The volume on a disk, ffmpeg for the small versions, HTTP | `volume.ts`, `previewer.ts`, `server.ts` |
| Image | `Dockerfile` (context: the repo root) |
| Install, the nightly backup | `deploy/install-devconsole.sh` (step 7), `deploy/amberx-files-backup.sh` |
| Tests | `framework/core/amberx-files.test.ts`, `service.test.ts`, `apps/devconsole/server/files-store.test.ts`, `apps/devconsole/server/db-walls.test.ts` |

It runs as container `devconsole-files` (the sandbox's: `devconsole-sandbox-files`) on the internal `axf-data`
network: no published port, no route from outside, a read-only file system except `/data`
(`/var/lib/devconsole-files` on the server). Its only caller is the console's host, and every request carries an
access signed for one owner, one user, one file and one use, good for minutes. The place of the bytes comes from
that access and from nothing else (the path of a request names no user):

```
/data/areas/<owner>/<id>/part     an upload that is not whole yet
/data/areas/<owner>/<id>/orig     the file as it was sent, never changed
/data/areas/<owner>/<id>/small    made once (320 px): a photo made small, or a still of a video
/data/areas/<owner>/<id>/large    the same at 1600 px
/data/areas/<owner>/u-<user>/<id>/…   the same four for a user's file: each user's bytes are in a place of their own
/data/retired/<owner>@<when>/     an uninstalled owner's files, set aside 14 days
/data/hold                        there while a backup copies: nothing is removed or moved
```

`<owner>` is the owner with `/` written as `$` (`apps$notes`); `<id>` is 26 letters and digits the console made. A
file's name never reaches the disk. `<user>` is the user id every row carries in Postgres (an account id, never a
name). The console's own files, which is every file from before files had a user, are straight under the owner, so
nothing had to be moved; an id never holds a `-`, so `u-<user>` can never be taken for a file. An access for one
user finds nothing under another user's id (404), and an access that names no user is not an access (401).

Environment (from `/etc/devconsole/files-env`, root only): `AMBERX_FILES_SECRET` (shared with the console's host),
`AMBERX_FILES_ROOT` (`/data`), `PORT` (7311), `AMBERX_FILES_FLOOR_GB` (room an upload never takes, 5).

Run the tests: `npx -y tsx services/amberx-files/service.test.ts` (needs ffmpeg).
