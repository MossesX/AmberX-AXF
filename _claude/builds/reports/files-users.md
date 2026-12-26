# New console file store: every user's files walled off

Build `pv1`, plan `p-3346498e`, step `s-4c3145f1`, branch `claude/pv1-p-3346498e`. Fable, headless. Dec 26 2026.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

On top of the file store from Build 1 (amberx-files@1, `_claude/builds/reports/files-store.md`) and the step before
this one (every row in Postgres carries a user id, `_claude/builds/reports/db-users.md`). Nothing was added beside
them: the same store, the same service, the same relay.

## What changed

A file now belongs to a user as well as to an app or plugin, in both of the places a file is kept.

- **The record** already carried the user id after the step before (row level security, forced on). So getting,
  listing, renaming, deleting, restoring, purging, sharing, previews, links and uploads under way find only the
  asking user's files. This step proves each of those against another user and against the console.
- **The access** (the signed token every request to the file service and every link carries) now names the user it
  was made for: `u`, inside what is signed. An access for a file that names no user, or something that is not a
  user id, is not an access (401). The store's own access (space, set aside) still names none and reads no file.
- **The bytes** of a user are in a place of their own on the volume: `areas/<owner>/u-<user>/<id>/…`. The service
  works that place out from the access and from nothing else; the path of a request names no user, so there is no
  way to ask for another user's bytes. Another user's file id that is known, or a guessed one, finds nothing (404)
  whoever asks with it. The same id under two users is two files.
- **The console's own files stay where they were** (`areas/<owner>/<id>/…`): every file that exists today is the
  console's, so no bytes move on the live volume and the nightly backup is unchanged. A file id never holds a `-`,
  so `u-<user>` can never be taken for a file.
- **A link is for the user it was made for.** The host's relay (`/api/files/<access>`) hands a file, a small version
  or a piece of an upload on only when the person signed in is the user the access names. Somebody else's link, a
  guessed one and one that ran out get the same answer, which says nothing about whether a file is there. The host
  looks the signed-in person up the way it does for every other request.
- **Files nobody refers to** are listed with the user whose place the bytes are in, and removed by owner, user and
  id. Bytes in one user's place are an orphan even when another user has a record with that id.
- **The room each user takes is counted**, from their own records, for the limits step:
  - `files.mine()`: the asking user's room over every app and plugin (files, the trash and uploads under way, each
    said apart, and where it is, the biggest first).
  - `files.admin.users()`: every user's, the biggest first.
  - `files.admin.usage()`: an app's room is now all its users' together and says how many users.
  - `amberx.files.usage` (voice, REST, MCP) answers `users` with the same list. No new command.
  - `files.of(owner).usage()` is unchanged: the asking user's room in that app.

## What did not change, and why

- **A user still gets no file through the host.** The relay keeps the accounts step's answer for anybody who is not
  the owner (`not_ready`), in front of the new check. Users reach nothing in the console yet, so no user can hold a
  link; the user check is what stands when a later step opens apps to them, and that step only has to take the
  not-ready line away. This is why nothing here is on a screen.
- **Limits.** An upload is still checked against the app's limit with the asking user's own use. Per-user limits
  are the limits step; the counts it needs are above.
- **Links made before this lands stop working** (they name no user). Links last 5 minutes unless asked longer and
  only open for a signed-in owner, so the page asks for a new one.

## Tests

| Suite | Before | After |
|---|---|---|
| `framework/core/amberx-files.test.ts` (store and service whole, volume in memory) | 135 | 164 |
| `services/amberx-files/service.test.ts` (real disk, real ffmpeg, HTTP, the backup) | 30 | 38 |
| `apps/devconsole/server/files-store.test.ts` (through the console's host, REST and voice) | 48 | 53 |
| `apps/devconsole/server/db-users.test.ts` (real Postgres 16) | one check added: the room is counted by user under row level security |

New checks, in plain words: each user's bytes are in their own place and the console's where they were; no user id
is ever in a request to the service; a link names its user and opens that file and no other (another file, another
user's, the console's, another app's: 403); a link changed to name another user, another file or nobody is not a
link (401); another user's known id and a guessed id get nothing (404, `not_found`) through the service, the store
and the host; another user cannot get, list, link, preview, read, rename, delete, restore, purge or share a file,
nor carry on, add to or finish an upload; the console cannot open a user's file by its id; a file shared with
another app is still only its user's; orphans are listed and removed by user; each user's room, the trash and
unfinished uploads included, adds up; the sweep removes a user's trash from that user's place only.

The new checks were tried against the wall taken down on purpose: with every user's bytes in one place, with the
relay's user check removed, and with accesses allowed to name nobody, the suites fail (1, 4 and 2 checks).

## Files

- `framework/core/amberx-files.ts`: `u` on an access, `isFileUser`, per-user orphans, `mine()`, `admin.users()`,
  `admin.usage()` over every user.
- `framework/core/amberx-files-service.ts`: a user's place on the volume (`userDirOf`), the area list by user.
- `framework/core/amberx-files-commands.ts`: `users` in the usage answer, an orphan named with its user.
- `apps/devconsole/server/files-relay.ts`, `main.ts`: a link only for the user it names.
- Tests above; `services/amberx-files/README.md`, `apps/devconsole/README.md`, `AMBERX-PLUGIN-CONTRACT.md`,
  `framework/cli/ci-checks.mjs` (what the check says it covers).

## Before this merges: the sandbox

Nothing on screen changed. Proof it works is the tests above and, in the sandbox, the Files section of any app's
settings working as before (upload a photo, open it, delete it): the console's files are read from where they
were.

## Known gaps

- Counting every user's room asks Postgres once per app and user; fine now, worth one statement over all users when
  there are many (it needs a statement the console alone may run).
- Kotlin twin deferred (Android on hold).
