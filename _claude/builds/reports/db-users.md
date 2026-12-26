# New console database: every user's data walled off from every other user's, by Postgres itself

Build `pv1`, plan `p-3346498e`, step `s-975cd39e`, branch `claude/pv1-p-3346498e`. Fable, headless. Dec 26 2026.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

Brett (voice, Dec 25 2026): it stays the same store with a field for whose it is.

## What changed

This is on top of what Build 1 (`p-203284ea`, `_claude/builds/reports/db-walls.md`) shipped: a Postgres schema and
role per app, per plugin and for the shell, with one function per schema that every read and save goes through. It
is the same layer (`framework/core/amberx-db.ts`), the same set-up file (`amberx-db-schema.sql`, now version 4) and
the same installer step. Nothing was added beside it.

- **One store for everyone, with a field for whose each row is.** Every row of every table in every owner's schema
  (settings, rows, documents, the change log, file records, file grants, and any real table an app declares) carries
  `user_id`. It is an account id (amberx-accounts@1: random, never reused, never the username) or `console` (see
  "Who is `console`" below). Postgres fills it in from who is asking; no statement has to name it.
- **Postgres enforces it: row level security, forced on.** Every one of those tables has row level security enabled
  and forced, with one rule: a row is read, changed, deleted or saved only when its `user_id` is the user the
  statement was sent for. Forced means the table's own owner is held by the rule too. A statement that names nobody
  gets no rows and saves none, instead of everybody's.
- **Every key, unique rule and index starts with the user id.** Two users can keep the same row id, the same
  setting key, the same file id; one user's lookups never walk another user's rows.
- **Who is asking is said once per call, and is gone with it.** The schema's own function takes the user as its
  second argument and tells Postgres for that one call (`SET LOCAL amberx.user_id`); a raw-statement transaction
  opens with it. It never stays on a pooled connection. An app's own SQL cannot change it: the database gives
  nobody but the installer `set_config` or a language to write functions in, and the layer sends one statement per
  transaction.
- **The host says who, from the hub's signed answer.** `main.ts` hands the database `user: () => userIdOf(asking.getStore())`.
  Start-up and the console's timers run as the console. A request arrives as nobody; the host looks up who it is
  (as the console: the accounts are the console's own rows) and then runs the whole rest of the request as that
  person, the "not ready" answer of a user included. A part of a request that forgets to say who it is for gets
  `refused` from the layer before anything is sent, and nothing from Postgres if it were sent.
- **`db.for(user)`** is the same database for one named user, for the server's own housekeeping (the file store's
  sweep goes user by user). **`db.users(owner)`** lists who has rows under an owner.
- **Uninstalling for one user never touches another user's data.** `db.uninstall(owner)` backs up and removes the
  asking user's rows and nobody else's; `db.restore(owner)` brings back that user's own backup, and no other user
  can restore it. The schema and its role go only with the console's own uninstall, and only when no other user has
  anything in it. A user's files in a schema that stays go to that user's trash (the sweep removes the bytes with
  the records after 30 days; a restore brings them back).
- **Real tables an app declares** get the same column, keys and rule from `migrationSql`; a migration cannot name
  `user_id` itself.
- **The VPS's own tools are unchanged and safe.** The landing tick, the sandbox gate and the sandbox reset read and
  write through the admin views in `public`. Those views now show and change the console's rows only, so a row a
  user saved can never be acted on as if the owner had asked.
- **The live database comes through.** The set-up takes a version 3 database to version 4 in its one transaction:
  every row that is there becomes the console's, keys and indexes are rebuilt with the user id first, the rule is
  forced on. Checked row for row, timestamp for timestamp (see Tests).
- **A host does not start on a table that lost the wall.** `migrate()` asks Postgres (`amberx_admin.unwalled()`)
  whether any table of any schema is missing the user id, has row level security off or not forced, carries a
  second rule, or has an index without the user id. The installer's set-up puts the wall back every time it runs.
- **The way back.** `SELECT amberx_admin.unuser()` (Postgres admin) returns a database to version 3: the console's
  rows stay where they are, what other users saved goes into the backups (14 days, under a name the version before
  cannot restore by mistake). The installer does it by itself for a checkout whose set-up is older (an older branch
  in the sandbox, a roll back). The way back to the first version (`unwall()`) still works and says how many rows of
  other users stayed in the backups.

## Who is `console`

Decided here, and easy to change in one function (`userIdOf` in `framework/core/amberx-accounts.ts`):

- The **owner** (a hub admin, Brett) works under the user id `console`: everything the console has today (Build
  Studio, the rules, the look, what is installed, the accounts themselves) and everything that was saved before rows
  had a user. Background work and what axHub sends through its own door run under it too.
- A **user** works under their own account id. A user with no account id (the accounts could not be read) gets
  nothing at all.

Why not Brett's own account id: the rows that exist today were saved before there were accounts, the pipeline's
timers and axHub's door act with no person on them, and the accounts table itself has to be readable before anybody
is anybody. Those need an id that is not a person's. The effect to know about: **a second hub admin would work in
the same rows as Brett**, as the accounts step already said ("every hub admin is the owner"). If an admin should
ever have private things of their own, that is a choice for the step that opens apps to users; the wall is ready for
it (it only needs `userIdOf` to answer the admin's account id for those apps).

## Speed (same Postgres 16, same data, the two versions taking turns, median of 7 rounds)

`apps/devconsole/server/db-users.bench.ts`, before = the layer and set-up as they were (Build 1), after = this.

SPEED_TABLES

## Tests

`apps/devconsole/server/db-users.test.ts`, TESTS_USERS checks against a real Postgres 16 (new; CI check `amberx-db-users`):

- every table of every schema has the user id, row level security on and forced, the one rule, and the user id
  first in every key and index (read from Postgres's own catalogs); the login is no superuser and cannot bypass it
- two users and the console under the same table and row id: each reads, lists, changes, deletes and replaces only
  its own, through the stores and with raw SQL that never names a user (`SELECT *`, `UPDATE` with no `WHERE`,
  `DELETE` that matches everybody's rows)
- a statement that names nobody: the layer refuses; sent anyway under the schema's role it reads nothing and saves,
  changes and deletes nothing; a connection that served one user shows the next statement nothing of that user
- a row cannot be saved under, or moved to, another user's id; who is asking cannot be changed from inside a
  statement (`set_config` refused by Postgres, `SET` refused by the layer)
- the table's own owner gets nothing without a user (forced); 150 calls at once for five users over three
  connections each get their own and no connection carries a user on
- uninstalling for one user: that user's rows, settings, documents, own tables' rows gone and backed up, the other
  users' data the same to the byte and the timestamp, the schema and role still there; the backup cannot be restored
  by anybody else; a restore brings back exactly what was there; the console's uninstall while users have rows
  removes only the console's; the schema goes only when nothing of anybody is left
- the admin views show and change the console's rows only
- a host refuses to start on a table that is not forced, switched off, given a second rule, or given an index
  without the user id; the set-up run again repairs it and keeps every row
- a version 3 database (set up from the real version 3 file, `db-walls.v3.sql`, with rows, settings, documents, a
  file record, a grant, a change-log line and an app's own table with a key and two indexes) comes through with all
  of it unchanged and the console's; a user then keeps the same ids beside it; the set-up is safe to run again
- the way back to version 3 and forward again; the way back to the first version with other users present

Also run:

OTHER_TESTS

## Files

- `framework/core/amberx-db.ts`: the layer and the set-up SQL (version 4); `amberx-db-schema.sql` is generated from it
- `framework/core/amberx-db-standin.ts`: the tests' stand-in Postgres holds the same line between users
- `framework/core/amberx-accounts.ts`: `userIdOf`, `CONSOLE_PERSON`; a new account id is one Postgres takes
- `framework/core/amberx-files.ts`: the store's own settings are the console's; the sweep and the orphan list go
  user by user; the bytes leave with the schema only when the whole schema goes
- `apps/devconsole/server/main.ts`, `host.ts`: who is asking, per request and for the console's own work
- `apps/devconsole/server/db-users.test.ts`, `db-users.bench.ts`, `db-walls.v3.sql` (the version 3 set-up, kept for
  the upgrade test), `db-walls.test.ts`, `accounts.test.ts`, `framework/core/amberx-no-disk-writes.test.ts`
- `deploy/install-devconsole.sh`, `deploy/dryrun/devconsole.sh`: the way back for an older checkout
- `framework/cli/ci-checks.mjs`: CI check `amberx-db-users`

## Before this merges: the sandbox

The same as Build 1. The live installer runs the set-up file of the branch it installs, so putting this branch in
the sandbox takes the sandbox's database to version 4 by itself. A branch **without** this step that goes into the
sandbox afterwards needs the version before back first, once, by hand (after the merge the installer does it):

```bash
printf 'SELECT amberx_admin.unuser();\n' | docker exec -i axf-data-db psql -q -X --set ON_ERROR_STOP=1 -U axf -d amberx_sandbox
```

## Known limits, said plainly

- **Raw SQL of an app (`db.run`) is held by Postgres for reading and writing rows, and by the layer for anything
  else.** The schema's role owns the tables it declared itself, so a statement that is not a SELECT, INSERT, UPDATE
  or DELETE (an `ALTER TABLE … DISABLE ROW LEVEL SECURITY`) is not refused by Postgres for those tables; the layer
  never sends one (one checked statement per transaction, migrations are generated), `migrate()` refuses to start
  on a table that lost the wall, and the set-up puts it back. The tables the installer makes (settings, rows,
  documents, files) cannot be altered by anybody but the installer.
- **File limits are per user per app** (each user's own use against the app's limit). The server-wide room kept
  free is unchanged. A total across users is not shown in the Files settings yet; nothing uses it today because a
  user cannot upload until a later step.
- **Two users cannot share a file id's bytes**: the file service still keeps bytes by app and file id. Ids are 26
  random characters made by the store, so two users never get the same one; the records are walled like every row.
- The hub still sends the username only (see `accounts-hub-users.md`): the steps that let users own data should
  land after the hub change, as that report says. Nothing here depends on the username.
- Kotlin twin deferred (Android on hold); noted in `framework/spec/PORTING.md`.
- Phone Connect needed no change: no app, screen, command, approval or setting was added. Nothing on screen changed,
  so there is nothing for UI Review.
