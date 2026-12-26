# Build Studio's store brought over to the new console

Build pv1, plan `p-4143c48d`, step `s-a5804667` (Fable, headless), Dec 26 2026. Branch `claude/pv1-p-4143c48d`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What was asked

Copy every plan, step, queue place, history, archive row and test run from the old Build Studio's tables into the new
console's, once, with nothing lost or doubled; first into the sandbox's database; keep it fresh on a timer until the
switch; bring the undo list and the fix library too; compare every id, count and content; back up first; never
change or delete the old rows; lay the tables out so an owner's user id can be added to every row.

## What the real store showed

`importer.ts` and `relay.ts` had only run against stand-ins. Against the real store they could not have worked:

| | real store | the new console's door |
|---|---|---|
| the store document | 2.2 MB | 64 KB a message |
| one landed build (`p-026b0a09`, its fix PR list) | 1.7 MB | |
| the archive | 2,002 rows, 34 MB | |
| the undo list | 1 removal, a whole plan | the old console's answer gives only its size |

So the carrier was changed, not the door:

- **Read from the rows.** The relay reads the old store through the data service (the store document, every archived
  row, every test run, the fix library), not the old console's screen answers. It works with the old console stopped
  and gets the undo list whole.
- **Messages that fit.** Missing or changed plans go a few at a time, the archive a page at a time, anything bigger
  than one message in pieces the new Build Studio puts together and checks against a mark. The last message names
  every plan with its mark: whole or not at all.
- **An older console is sent nothing.** A Build Studio from before this would read "every plan by name" as "there are
  no plans". It now says which readings it takes, and the relay asks first.
- **The fix library** lands in the new console's own Fix Library, each entry once (changed or removed here, it is not
  brought again).
- **A quick reading for the timer**: an archived row that is here already is not read again (2.3 s a pass).

## The run (sandbox database `amberx_sandbox`, Dec 26 2026 05:44 UTC)

Backup first: `/root/hub/data/amberx-axf/backups/build-studio-copy-sandbox-20261226T054400Z/` (the four old tables,
37 MB; the store's head; the sandbox's rows before, 38 MB). An earlier run of this step (Dec 25 23:28 UTC) made the
first copy from empty and left its own backup beside it (`build-studio-copy-20261225T232831Z`); this run brought what
had changed since (2 plans, 2 archived rows) and compared everything.

The sandbox container itself still runs an older commit, so the copy went through a host of this branch's code on the
same database (a private port on the VPS, stopped afterwards).

Every row read back whole and compared field by field with the old row:

| what | old | new | result |
|---|---|---|---|
| plans and builds | 31 | 31 | same ids in the same order; 31 of 31 hold the same |
| steps | 185 | 185 | 185 of 185 hold the same |
| queue places | 0 queued | 0 queued | by status: 1 building, 13 landed, 17 planned |
| archived rows | 2,002 | 2,002 | 0 missing, 0 extra, 0 twice; 2,002 of 2,002 hold the same |
| test runs | 0 | 0 | the old store has none yet |
| undo list | 1 | 1 | holds the same |
| apps | 2 | 5 | both are here (3 more are the new console's own) |
| fix library | 0 | 0 | the old pipeline keeps none on this machine: nothing to bring |
| rules (not brought) | 26 | – | they are in the framework's one rules store now |

Counted again in Postgres on both sides, not through the code that made the copy: plans 31 / 31, steps 185 / 185,
archived rows 2,002 / 2,002, test runs 0 / 0, undo list 1 / 1; no id twice on either side; every new row is an object;
no row uses the `owner` field; no write cut off; no piece left lying. The old archive's rows had the same count and
the same mark before and after the reading. The old store was at revision 2425.

## The timer

`deploy/build-studio-copy.mjs tick`, every 5 minutes, one at a time, installed by `install-devconsole.sh` (live) and
`install-sandbox.sh` (sandbox) as `/etc/cron.d/<console>-build-studio-copy`. It starts when this branch is deployed:
the consoles running today are older and would be sent nothing. After the switch it removes itself and leaves a mark
(`build-studio-copy.done` in the console's state folder), so a later install does not put it back.

## Whose row it is

Every row of every table is an object and the field `owner` at its top is kept free (`rows.ts` → `OWNER_FIELD`). A
store made for an owner (`StoreOptions.owner`) writes that user id on every row it puts and takes it off as it reads.
The user accounts plan (`p-3346498e`) hands the id in; no row moves and no field is renamed.

## The way back

The old rows were only read. `node deploy/build-studio-copy.mjs uninstall` stops the timer; the copy in the new
console is only shown while the old Build Studio drives, and `new-before.sql.gz` of the backup restores what the
sandbox held before.

## Tests

- `npx -y tsx apps/devconsole/plugins/build-studio/store.test.ts`: 126 passed: the copy of a stand-in
  store with a build and an archived row too big for one message, pieces out of turn, a write cut off, the undo
  list, the fix library (once, not brought back, read again when changed), the quick reading, an older console sent
  nothing, the owner field on every row, the old side only ever read.
- `node deploy/build-studio-copy.test.mjs`: 18 passed.
- `bash deploy/dryrun/devconsole.sh`: 28 checks (the timer's line, and not put back after the switch);
  `bash deploy/dryrun/sandbox.sh`: 11 checks.
- The plugin's other tests unchanged: build-studio 102, driver 48, contract 449, screen 265.

## Not done here

- The copy into the live new console's database (`amberx`): the timer makes it when this lands.
- The switch itself (`relay.ts take`): a person's, once the old pipeline is off.
- Fix library files in a checkout (`_claude/fix-library`, `_claude/memory/docs/fix-library.md`): none exist; the
  compare fails loudly if one ever appears, since the relay brings only the one in the data service.
