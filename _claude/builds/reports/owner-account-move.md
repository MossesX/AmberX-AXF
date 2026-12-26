# Everything on the new console moved into Brett's own account

Build `pv1`, plan `p-3346498e`, step `s-896eb9b5`, branch `claude/pv1-p-3346498e`. Fable, headless. Dec 26 2026.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

The step: everything on the new console today (apps, plugins, settings, files, plans, queue, history and archive)
becomes Brett's, the owner account. Backup first, try it on a copy, compare counts and contents before and after,
keep a way back. A build in progress must survive. Brett signs in the same way as before and sees the same
desktop. Running the move twice changes nothing.

## Where it stands

- Built, tests green.
- **Tried on copies of the two real databases** (live `amberx`, sandbox `amberx_sandbox`), each restored into a
  Postgres of its own: the same rows after as before, a second run changed nothing, the way back exact. Numbers below.
- **Not run on the real databases.** Both are still version 3 of the set-up (this plan has not landed). The real
  hand-over happens by itself at the first install after this lands, in the order described under "On the VPS".
  Nothing on the live server was changed by this step: the copies were read with `pg_dump` and thrown away.

## What changed

Until now every row on the new console carried the user id `console`: saved before there were accounts (the
"every user walled off" step of this plan decided that, and said it was easy to change in one place).

- **Postgres hands the rows over** (amberx-db@1 version 5, `framework/core/amberx-db.ts` and its set-up file).
  `amberx_admin.own('<account id>')` gives every row that carries `console` the owner account's id, in every table
  of every schema, in one transaction. Only the user id changes: no row is copied, rewritten or deleted, and no
  timestamp moves. Each table is read before and after (count, and a sum over the contents of every row); a table
  that does not read the same stops the whole hand-over with nothing changed. The backups of apps removed earlier
  go along, so they can still be restored.
- **`console` stays the other name of that account.** Every schema's own function reads `console` as the account,
  the admin's views (what the landing tick, the sandbox gate and the pipeline's tools read and write) show and
  change the account's rows, and the layer opens raw transactions with the account's id. Nothing above the database
  layer changes what it calls those rows, which is why the pipeline, the console's timers, axHub's door and a
  console that was started before the hand-over all carry on with the same rows.
- **Refused where it would be unsafe:** while the console is connected to the database, for an id that is not an
  account id, for an account that already has rows of its own, and for a second account once there is an owner.
  The console's own login cannot run it at all (Postgres admin only).
- **Run again it changes nothing:** it finds no row under `console`, locks no table and writes nothing. A row saved
  under `console` afterwards (there should be none) is counted by `check` and swept in by the next run; one that
  has a twin under the owner stops the run instead of picking a winner.
- **The way back:** `amberx_admin.disown()` gives the same rows the console's id again, compared the same way. The
  ways back to the versions before (`unuser()`, `unwall()`) do it first by themselves.
- **Whose account** (amberx-accounts@1, `framework/core/amberx-accounts.ts`). The owner account is the account of
  the hub admin who has signed in on that console (the oldest when there are several, or the one named with
  `--account`). When no admin has signed in yet, which is the case on live today, the hand-over makes the account's
  id itself and the first hub admin to sign in is given that account instead of a new one. Signing in does not
  change: Brett signs in on axHub as before. The owner account cannot be closed, and it is never accepted from
  somebody the hub calls a user (an admin the hub demotes gets nothing with it). "Who has an account" says which
  account is the owner account.
- **The host** (`apps/devconsole/server/main.ts`) asks the database which account is the owner at the start and
  every minute, and hands it to the accounts.

## On the VPS: `deploy/devconsole-own.mjs`

```
node deploy/devconsole-own.mjs check    --to live|sandbox    what is there and whose it is; changes nothing
node deploy/devconsole-own.mjs prepare  --to …               the backup, then the whole hand-over tried on a copy
node deploy/devconsole-own.mjs move     --to … [--account <id or username>] [--stopped]
node deploy/devconsole-own.mjs compare  --to …
node deploy/devconsole-own.mjs back     --to … [--stopped]   the way back
```

The order of a hand-over, every time:

1. Look: the database's version, whether it was handed over already, which account it goes to.
2. Backup: `pg_dump` of the whole database and the roles (no passwords), in a folder of its own under
   `/root/hub/data/amberx-axf/backups/own-<target>-<time>/`, readable by root only, with a README that has both
   ways back.
3. Rehearsal: that backup is restored into a throwaway Postgres container (the server's own image, no network,
   removed afterwards), this checkout's set-up is run on it, and the hand-over is done there: count and contents of
   every table before and after, the pipeline's views, other users' rows, every table still walled, a second run
   that must change nothing, and the way back, which must read exactly as before. The real database is not touched.
4. The console is stopped, and the last backup is taken with it stopped, so nothing saved before the hand-over is
   missing from it.
5. The hand-over, one transaction; then count and contents now against count and contents before.
6. The console is started again.

Anything that fails before 5 leaves the database exactly as it was; 5 happens whole or not at all.

**The installer does it by itself** (`deploy/install-devconsole.sh`): steps 1 to 3 run before the set-up touches
anything and while the old container still serves; step 5 runs in the moment the container is stopped for the swap
anyway, so the hand-over adds about three seconds (the last backup and the hand-over itself) to a swap that already happens. A rehearsal that does not pass is
said, nothing is handed over, and the console starts as before. On every later install it finds everything handed
over and does nothing. A checkout that predates this, put on a database that was handed over (an older branch in
the sandbox, a roll back), gets the way back first, with the console stopped. `DEVCONSOLE_OWN=off` leaves it out.

## Tried on copies of the real databases (Dec 26 2026, on the VPS)

| | live `amberx` | sandbox `amberx_sandbox` |
|---|---|---|
| backup (`database.dump`) | 6.4 MB | 6.4 MB |
| set-up on the copy | version 3 → 5 | version 3 → 5 |
| rows under the console's id before | 2,135 in 8 tables | 2,145 in 7 tables |
| rows of other users | 0 | 0 |
| the hand-over | 2,135 rows, 1.56 s | 2,145 rows, 1.54 s |
| after | the same 2,135 rows, every table reads the same, timestamps included | the same 2,145 rows, the same |
| run a second time | nothing handed over, nothing changed | the same |
| the way back | the same 2,135 rows under the console's id, exactly as before | the same 2,145 rows |
| the whole try, backup included | 13 s | 15 s |

What is in the live copy, table by table (rows): Build Studio's rows 2,048 (plans, the queue, history and the
archive), the rules' rows 54 and settings 1, the Dev Console app's rows 24 and settings 2, the shell's documents 3
(the desktop) and rows 2, Phone Connect's rows 1. No file record exists on live yet, so no file had to be handed
over there; the test covers file records and their grants. The bytes of files do not move at all: the file service
keeps the owner's files where the console's were, because the console's name for them did not change.

## A build in progress

A build's plan, steps, queue place and runs are rows of Build Studio. They are the same rows after the hand-over,
and both sides that touch them keep reaching them: the pipeline through the admin's views, the console through its
stores, both still saying `console`. Proved against a real Postgres: a plan with a running step is handed over,
the pipeline's next write through the views is what the console reads next, the console finishes the step and
moves the queue on, the views show it, and nothing appears under the console's id. The moment of the hand-over
itself is inside the installer's container swap, which every deploy already has.

Said plainly: the pipeline that builds today is still the old one on the old console, which this does not touch.
The new console's pipeline is not in charge yet (the switch has not been pressed).

## Tests

- `apps/devconsole/server/db-own.test.ts`: **47 checks against a real Postgres 16** (new; CI check `amberx-db-own`).
  What the hand-over refuses; the same count and contents in every table afterwards, row by row and timestamp by
  timestamp; nothing left under the console's id; two other users' rows the same to the byte; a console that still
  says `console`, a console started afterwards, raw statements on an app's own table, the admin's views; the first
  hub admin to sign in is given the account and sees the same desktop, settings, plans and archive; a user sees none
  of it; a demoted holder gets nothing; a build in progress; a second run (and that it holds no table while somebody
  is in the middle of a save); a row saved afterwards is swept in, a clashing one stops the run; restore of a backup
  from before; uninstall and restore for the owner; a row that changes on the way stops everything with nothing
  changed; the way back, twice; the way back to version 3 and forward again.
- `deploy/devconsole-own.test.mjs`: **52 checks, the tool for real** against a throwaway Postgres and a stand-in
  console container (new; same CI check): which account is picked; a rehearsal that fails stops everything and the
  console is never stopped for it; told the console is stopped when it is not, Postgres refuses; the hand-over; the
  backup folder (root only, no password in it); the last backup taken with the console stopped; the console stopped
  and started; a second run takes no backup and stops nothing; a row saved afterwards; the way back; nobody signed
  in yet; a database of the version before is left alone; no secret printed.
- `apps/devconsole/server/accounts.test.ts`: 103 checks (was 92): the owner account given to the first hub admin,
  never to a user, never closed, said in the list.
- `bash deploy/dryrun/devconsole.sh`: 36 checks (was 35): the backup and rehearsal come before the set-up and the
  set-up before the stop; a rehearsal that cannot run is said and the install goes on; a database that was handed
  over is not backed up or changed again; `DEVCONSOLE_OWN=off`; an older checkout gets the way back with the console
  stopped first.
- Unchanged and green: `db-users.test.ts` (60), `db-walls.test.ts` (100), `amberx-no-disk-writes.test.ts` (145),
  `users-desktop.test.ts` (65), the Users plugin (90), `host.test.ts` (245), `hub-service.test.ts` (70),
  `files-store.test.ts` (53), `amberx-files.test.ts` (168), `amberx-e2e.test.ts` (59), `amberx-shell.test.ts` (216),
  Build Studio's store (126).
- `node framework/cli/framework-rules.mjs check` and `node framework/cli/ci-scope.mjs tests --run`: see "The CI-scope
  run" at the end.

## Decisions made here, for Brett to know

- **The rows are really re-keyed, and the name `console` is kept on top.** Leaving the rows under `console` and
  only calling them Brett's would not have been what the plan asks. Renaming `console` everywhere in the code would
  have put the pipeline and a running build at risk for no gain. So Postgres does the reading.
- **Every hub admin still works in the owner's rows.** The accounts step decided that ("every hub admin is the
  owner") and this step does not change it. If a second admin is ever made on axHub, they see and change what
  Brett has. Making a second admin separate is a decision for him, not something a build should pick.
- **With several admins signed in, the oldest account is picked** and the tool says so; `--account` names another.
  On live nobody has signed in on the new accounts yet, so the first admin to sign in after the hand-over gets it.

## Known limits, said plainly

- **Not run on the real databases** (see the top). The sandbox does not get handed over by this branch being put
  there: the sandbox is installed by the live checkout's installer, which gets this step only when it lands. So in
  the sandbox Brett sees the same console as before, with the new set-up underneath and the rows still under
  `console`. The proof that it works is the two rehearsals above and the tests.
- **A branch without this step, put in the sandbox after the sandbox was handed over,** gets the way back from the
  installer once this is on main. Before that, by hand: `node deploy/devconsole-own.mjs back --to sandbox`.
- **The first install after this lands** still has the few seconds the "walled off" step described, in which the
  old container's database calls are refused between the set-up and the swap. The backup and rehearsal (about 13 s)
  run before the set-up, so they do not add to it.
- **A console that is running while somebody runs `own()` by hand with force** could read nothing for the length
  of the hand-over. That is why Postgres refuses it while the console is connected and the tool stops the console
  first. Forcing it is for a database nobody is using.
- **Build Studio's own `owner` field** on each row (kept free by the store copy step) is not filled: whose a row is
  now sits on the row in Postgres, for every table alike.
- Nothing on screen changed, so there is nothing for UI Review, and no command, setting, screen or approval was
  added, so Phone Connect needed no change. Kotlin twin deferred (Android on hold); noted in
  `framework/spec/PORTING.md`.

## Files

- `framework/core/amberx-db.ts`, `amberx-db-schema.sql` (generated from it), `amberx-db-standin.ts`: version 5
- `framework/core/amberx-accounts.ts`: the owner account
- `apps/devconsole/server/main.ts`: the host asks which account is the owner
- `apps/devconsole/server/db-own.test.ts` (new), `accounts.test.ts`, `db-users.test.ts`,
  `framework/core/amberx-no-disk-writes.test.ts`
- `deploy/devconsole-own.mjs`, `deploy/devconsole-own.test.mjs` (new), `deploy/install-devconsole.sh`,
  `deploy/dryrun/devconsole.sh`
- `framework/cli/ci-checks.mjs`: CI check `amberx-db-own`
- `apps/devconsole/README.md`, `framework/spec/PORTING.md`, `_claude/memory/decisions.md`,
  `_claude/memory/STATUS.md`, `_claude/THREADS.md`

## After this lands

1. The live installer runs by itself (5-minute cron). Its log (`/var/log/devconsole-update.log`) has the rehearsal
   line by line and ends with "Done: … rows in … tables now belong to the owner account".
2. `node deploy/devconsole-own.mjs check --to live` says whose it is and that nothing is under the console's id.
3. Brett signs in as before; "who has an account" names his account as the owner account.
4. The way back, if ever wanted: `node deploy/devconsole-own.mjs back --to live`.

## The CI-scope run

`node framework/cli/ci-scope.mjs tests --run` for this step's commits (everything CI runs when `ci-checks.mjs`
changes): **273 of 332 passed** on the build VPS; the step before had 272 of 331, and the one more is this step's
new check, `amberx-db-own` (47 + 52 checks), which passed. Every new-console, framework-core and deploy entry
passed, the installer's dry run and the pipeline drill at its end included.

The 59 that failed are the same 59 as before this step, and they are this machine, not the change: 19 need Node 22
to run a `test.mts` (the host has Node 20), the old console's Python and server checks call `python` or `pip`
(only `python3` is here, and pip refuses a system install), the spec checks that draw miss `jsdom` / `react` in this
checkout's `node_modules`, one finds a `/tmp/sweep` folder left by another run, and the plugin lifecycle check trips
on local copies of the shared rules that are not in git. None of them reads a file this step changed. CI on GitHub
is the judge for those.

`node framework/cli/framework-rules.mjs check`: 24 of 25 rule checks passed. The one that did not is that same
plugin lifecycle check, on the same local copies (`apps/*/_claude/shared/rules/RULES.md`, ignored by git, absent in
CI). The first run of it did name a file of this step (a plugin's folder named in the tool's test); that was fixed.
