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
- **An install on a database that is already walled changes nothing.** Every step of the set-up is taken only
  when it is missing, so the running console is not held up while the installer runs it. The one time it does
  rebuild keys is the move from version 3 (the first install of this): measured at 1.5 s for 22 schemas with a
  36 MB archive table in one of them (Build Studio's is 34 MB); run again it takes 0.4 s and changes no table.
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

Short version: single reads, lists, settings and saves take the same time before and after, within the spread from
one run to the next. Inside Postgres a call costs about 10 µs more (it now says who is asking and the rule is
checked): a read is 25 µs before and 35 µs after, out of a round trip of 270 µs on the server itself and about
600 µs through the console's Node pool. Starting the host takes about 5 ms longer, once per start, for the question
"did any table lose the wall".

This VPS was busy with other builds the whole time (load 2.5 to 4), so three measurements are given, quietest first.

**1. pgbench inside the database container** (one connection, extended protocol like the console's driver, 5 s per
run, before and after taking turns four times; 22 owners with 100 rows each, the console's rows only, which is the
console as it is today). Average time of one call:

| what | before: a schema and role per owner | after: and every user walled off |
|---|---|---|
| read one row | 0.268 ms (0.264–0.322) | 0.294 ms (0.234–0.316) |
| list the 100 ids of a table | 0.422 ms (0.389–0.509) | 0.430 ms (0.347–0.475) |
| all settings of one owner | 0.314 ms (0.281–0.394) | 0.306 ms (0.276–0.474) |
| save one row | 1.189 ms (0.809–1.880) | 1.141 ms (1.056–1.454) |

The ranges overlap in every row. The read is the one place a difference shows (about 0.025 ms).

**2. Inside Postgres, with no network at all** (20,000 calls of the schema's own function in one statement):
a read is 25 µs before and 35 µs after. With 200 more users in the same tables a read is about 60 µs and all
settings of one owner 68 µs: that part is the tables holding 201 times the rows (a deeper index), not the rule. The
plans are what they should be: every lookup is an index scan that starts with the user id, also when the statement
names no user.

**3. The console's own layer over its pool of five connections** (`db-users.bench.ts`, Node, median of 7 rounds and
the quietest round of each). The spread between rounds is larger than the differences, in both directions; the
medians lean 0 to 20 % slower for the after side and the quietest rounds disagree with them in several rows. I
would not read a per-row number out of this run; it is here so the whole picture is on the page:

```
22 owners, 100 rows each, only the console's rows (a console as it is today)
| what | before: a schema and role per owner | after: and every user walled off | change (medians) | change (quietest rounds) |
|---|---|---|---|---|
| read | 590 µs (515–892) | 635 µs (565–1336) | +8% | +10% |
| write | 1211 µs (1105–4765) | 1210 µs (1123–3100) | -0% | +2% |
| settings | 669 µs (570–1070) | 679 µs (583–1115) | +1% | +2% |
| list | 792 µs (731–1268) | 962 µs (822–1037) | +21% | +12% |
| busy | 247 µs (182–425) | 255 µs (213–355) | +3% | +17% |
| raw | 1181 µs (969–1994) | 1235 µs (1052–1659) | +5% | +9% |
| start | 45.3 ms (36.7–134.3) | 51.8 ms (42.6–61.6) | +14% | +16% |

(201 users in each of the 22 schemas now: 442200 rows on the after side, filled in 20.4 s; the before side is unchanged)

the same, with 200 more users beside the console in every schema (442200 rows)
| what | before: a schema and role per owner | after: and every user walled off | change (medians) | change (quietest rounds) |
|---|---|---|---|---|
| read | 757 µs (628–1344) | 828 µs (608–1072) | +9% | -3% |
| write | 1631 µs (1547–3047) | 2239 µs (1812–4331) | +37% | +17% |
| settings | 892 µs (621–1075) | 903 µs (808–1055) | +1% | +30% |
| list | 1012 µs (906–1882) | 1186 µs (1036–1261) | +17% | +14% |
| busy | 288 µs (240–490) | 332 µs (249–561) | +15% | +4% |
| raw | 1568 µs (1121–2749) | 1845 µs (1583–2404) | +18% | +41% |
| start | 56.1 ms (36.1–64.2) | 66.6 ms (47.8–192.6) | +19% | +32% |

the same, asked as one of the 200 users instead of the console
| what | before: a schema and role per owner | after: and every user walled off | change (medians) | change (quietest rounds) |
|---|---|---|---|---|
| read | 784 µs (656–931) | 772 µs (681–974) | -2% | +4% |
| write | 1714 µs (1638–2421) | 1846 µs (1490–5298) | +8% | -9% |
| settings | 911 µs (601–2133) | 993 µs (779–1629) | +9% | +29% |
| list | 1055 µs (921–2370) | 1155 µs (972–1743) | +9% | +6% |
| busy | 312 µs (261–385) | 345 µs (184–497) | +11% | -29% |
| raw | 1681 µs (1320–2448) | 1841 µs (1331–3140) | +10% | +1% |
| start | 51.6 ms (43.7–67.8) | 72.8 ms (59.5–116.4) | +41% | +36% |

making a schema with its role and its walls: 170.3 ms each; uninstalling for one user (with the backup): 7.5 ms each; removing the schema: 65.2 ms each
```

`start` is the host's start-up (new database object, `migrate()`, the desktop, the settings and keys of twenty
owners). Its extra time is the new start-up question, about 4 ms on a warm connection for 22 schemas; it is asked
at the same time as the old backups are dropped.

Uninstalling for one user (backup included) takes about 7 ms. Making a schema with its role and its walls takes
about 0.17 s, once per install.

What would make it measurably faster and was not done, on purpose: telling Postgres who is asking with
`set_config` instead of `SET LOCAL` saves about 2 µs a call, but needs a right that would let an app's own SQL
change who is asking in the middle of a statement.

## Tests

`apps/devconsole/server/db-users.test.ts`, 59 checks against a real Postgres 16 (new; CI check `amberx-db-users`):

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
  without the user id; the set-up run again repairs it and keeps every row: a second rule is removed and a rule
  that was rewritten to let everybody in (through which a user did see others, in the test) is put back exactly
- on a database that is already walled the set-up changes no table: it runs to the end while somebody is in the
  middle of reading every table of a schema, so a normal install does not stop the running console
- a version 3 database (set up from the real version 3 file, `db-walls.v3.sql`, with rows, settings, documents, a
  file record, a grant, a change-log line and an app's own table with a key and two indexes) comes through with all
  of it unchanged and the console's; a user then keeps the same ids beside it; the set-up is safe to run again
- the way back to version 3 and forward again; the way back to the first version with other users present

Also run:

- `apps/devconsole/server/db-walls.test.ts`: 100 checks against the same real Postgres (Build 1's walls, unchanged
  in what they prove; five calls made by hand in the test now name the user)
- `apps/devconsole/server/accounts.test.ts`: 92 checks (was 83). New: the real layer wired the way `main.ts` wires
  it, through the real host: the owner's request reads and saves the console's rows; the same code run as a user
  finds nothing of the owner's (not the note, not the list, not the accounts); a user's save under the same row id
  is theirs; nobody asking, or a user with no account id, gets `refused`; uninstalling for the user leaves the
  owner's note
- `framework/core/amberx-no-disk-writes.test.ts`: 141 checks (was 134): every table carries the user id first in
  its key, the set-up forces the rule, nothing bypasses it
- `framework/core/amberx-files.test.ts`: 135 checks (was 126). New: each user lists only their own files of the
  same app; another user's file is not there to get, link, read or delete; the housekeeping counts every user's
  records (no user's bytes are an orphan); the sweep empties each user's trash under that user and touches nobody
  else's file; uninstalling for one user puts that user's files in their trash and a restore brings them back; the
  store's own settings are the console's
- unchanged and green: `host.test.ts` (245), `hub-service.test.ts` (70), `files-store.test.ts` (48),
  `services/amberx-files/service.test.ts` (30), `amberx-e2e.test.ts`
  (59), the Build Studio store (126), the rules plugin (240), every other `amberx-*.test.ts` and `rules-*.test.ts`
- `bash deploy/dryrun/devconsole.sh`: one more case (a checkout from before the wall between users gets the version
  before back once, and is walled again by this one)
- `node framework/cli/framework-rules.mjs check`: 25 rule checks passed for the changed files
- `node framework/cli/ci-scope.mjs tests --run` (everything CI runs when `ci-checks.mjs` changes): 270 of 329
  passed on this VPS. Of the 59 that did not, 57 are checks of the old console and the Python libraries that
  cannot run on this box (no `python`, `pip`, `jsdom` or `react` installed here, Node 20 without
  `--experimental-strip-types`, a container named `axf-pg` already running); none of them reads a file this step
  changed. The other two were mine and are green now: `amberx-db-users` ran while its test file was being edited,
  and `amberx-db-walls` failed in the pipeline drill at the end of the installer dry run
  (`apps/devconsole/plugins/pipeline/test.py`, "the finished run is picked up"). That drill is about timing between
  stand-in runs and has nothing to do with the database: run by itself twice on the same code it failed once and
  passed once while the box was busy, and it passed in the full dry run earlier. It was not changed here (it belongs
  to the pipeline plugin); written down for Brett as a test that can fail on a busy machine

## For whoever works on this next

- The setting is `amberx.user_id` (`user` is a reserved word in `SET`). After a `SET LOCAL` once ran on a pooled
  connection the setting reads as an empty text, not as missing: the check on the id's shape is what makes that
  match no row.
- Changing the arguments of a function of the set-up needs the old one dropped in the same set-up, or calls turn
  ambiguous. An older checkout's set-up run on a newer database breaks the same way: that is what `unuser()` and
  the installer's version check are for.
- `amberx-db-schema.sql` is generated from `schemaSql()` in `amberx-db.ts`; `amberx-no-disk-writes.test.ts` fails
  when the two differ.
- Request callbacks of the HTTP server inherit the context start-up ran in, so `main.ts` hands a request over with
  `asking.exit(…)`: without it "nobody is asking" would quietly be "the console is asking".
- Measuring speed on this VPS: the Node bench swings 20 % both ways while other builds run. `pgbench -n -M extended
  -c 1 -T 5` inside the Postgres container, the two versions taking turns, is the number to trust.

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

- **The first deploy of this has a few seconds in which the old container's database calls are refused.** The
  installer builds the images, then runs the set-up, then swaps the container. Between the set-up and the new
  container's start the container that is still running has the old layer, whose calls the new database no longer
  takes (they fail; nothing is saved wrongly). That is the same few seconds in which the container is being
  swapped anyway. Keeping the old call alive was possible and was not done: it would be a way in that names no user.

- **Raw SQL of an app (`db.run`) is held by Postgres for reading and writing rows, and by the layer for anything
  else.** The schema's role owns the tables it declared itself, so a statement that is not a SELECT, INSERT, UPDATE
  or DELETE (an `ALTER TABLE … DISABLE ROW LEVEL SECURITY`, a `TRUNCATE`) is not refused by Postgres for those tables; the layer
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
