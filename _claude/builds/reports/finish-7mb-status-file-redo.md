# EMERGENCY: finish ripping out the 7 MB status file (redo on current main)

Build `emergency-finish-ripping-out-7-mb-status` (Pipeline 2.0, 3 steps), Nov 29 2026. It redoes the archived build
`emergency-finish-7mb-status-file` (PR 932 / 943) on current main, where one-store has landed and builds are Postgres
rows.

## Result

- The CI sweep is green on the merged tree (s1 + s2): engine job, console job, light PR checks. Nothing in the code
  needed a fix in this step. Two engine tests go red on this VPS only while other builds are running; both pass once
  that is taken away (details below).
- The blob leak is fixed in code and measured: 20 build changes grew the blobs table by 2.1 GB on main and by 0 bytes
  on this branch.
- **Nothing changes on the live database until axf-data is redeployed.** The leak is running right now at about
  49 GB an hour, held down only by an hourly temporary cron. See "Needs a person".
- One part of the brief is not done: a build *write* still reads the whole 16 MB store first. See "Still open".

## What was filling the database

Read-only queries on the live axf-data Postgres, Nov 29 2026, 09:41 UTC:

| What | Measured | Cause |
| --- | --- | --- |
| `blobs` table | 100 MB written about 8 times a minute | `plugins/shipped-features/ledger.sqlite` (rev 9,550) is uploaded whole after every ledger write. The copy each upload replaced was never freed. |
| `history`, ns `builds` | 22 GB in 11,999 rows | `builds/journal-large/*` records, each held twice: the record and an identical history copy. 9,940 of them (18 GB) are from Nov 26. |
| `builds/store.json` | 16 MB put every 7 to 14 s (rev 19,516) | Every one-build change wrote a full copy of the store into history. History keeps the newest 10, so it stays at 157 MB, but each change still writes 16 MB. |
| git, `_claude/builds/store.json` | 18,924,237 bytes, rewritten by 98 of main's 173 commits in 24 h | builds-live exported and committed the whole store on every publish. |

## What the build changed

| Step | Change |
| --- | --- |
| s1 | axf-data: `GET /v1/rows/<namespace>` (id, where, fields, order, limit, offset) and `PATCH /v1/rows/<namespace>/<id>`, as SQL on the table rows, including the one-store `build_store` table, dotted fields and a deep row patch. MCP tools `rows_query` and `row_patch`. `GET /api/pipeline-status` was already on main. |
| s2 | axf-data: a replaced SQLite upload is freed in the same write; a record over 1 MiB keeps one full history copy per hour instead of one per write (every revision keeps its line); the server deletes unreferenced blobs and duplicate history copies at every start (`AXF_DATA_SWEEP=0` turns that off; `sweep.py` runs it by hand). Ledger uploads are spaced to one per 300 s in shadow mode. `readBuild`, `queryBuilds`, `pipelineSummary` and 17 single-build lookups in the dispatcher ask for rows. builds-live no longer rewrites `store.json` on main once the store is on the tables. |
| s3 | Merged s2 (which carries s1), ran the CI sweep, measured growth, wrote this report. No code change. |

## Blob growth, before and after

### Before, on the live database

Sampled every 2 minutes from 09:42 to 11:10 UTC (45 samples, each counting the 60 s before it):

| | Measured |
| --- | --- |
| Blob writes | 7.6 a minute on average, each about 100 MB |
| Blob bytes written | 815 MB a minute, about 49 GB an hour |
| History bytes written, ns `builds` | 86 MB a minute (whole copies of the store) |
| `blobs` table on disk | 6.6 GB at 09:42, 18.0 GB at 11:10 (Postgres compresses the copies about 4 to 1) |
| Database size | 35.3 GB at 09:42, 46.6 GB at 11:10 |

The hourly temporary cron (`/etc/cron.d/axf-blob-gc-TEMP`) deleted the unreferenced copies at 10:17 (6,453 rows down
to 5,982) and the table stopped growing at 18.0 GB after that, so its space is being reused. Without the cron the
table would grow by roughly 12 GB of disk an hour.

### Before and after, same workload on a throwaway Postgres 16

`services/axf-data/measure_growth.py`, run by this step against main (`895816c69`) and this branch. One build change
is one patch of one build in a 15.4 MB builds store (1,170 builds) plus one upload of a 105 MB ledger file.

| Changes | Code | Blobs grew | History grew | Full history copies kept |
| --- | --- | --- | --- | --- |
| 5 | main | 5 blobs, 525 MB | 76.7 MB | 6 |
| 5 | this branch | 0 | 15.3 MB | 1 |
| 20 | main | 20 blobs, 2,100 MB | 138.1 MB (capped at 10 copies, 153 MB held) | 10 |
| 20 | this branch | 0 | 15.3 MB | 1 |

On this branch the 15.3 MB is the one copy the hour keeps; further changes inside the hour add a line each and no
copy. These numbers match what s2 measured for 5 changes.

### After, on the live database

Not measured: axf-data has not been redeployed, so the live service still runs main's code. What the start-up sweep
will find there, counted read-only at 11:12 UTC:

- 447 unreferenced blobs, 45 GB.
- 11,031 duplicate history copies over 1 MiB, 21 GB (the `journal-large` rows).

Postgres reuses that space after the sweep but does not hand it back to the disk; that takes a `VACUUM FULL` of
`blobs` and `history`, which locks each table while it runs.

## CI sweep

Run from `.github/workflows/android.yml` on a clean clone of this branch, with Node 22.23.5 and Python 3.12.3. Each
`run:` step was executed as written. Two settings made the VPS behave like a CI runner: `AXF_DATA_URL=off` (no live
axf-data) and `AXF_PERSIST_DIR=off` (no host data folder). The Postgres step used its own container and port.

| Job | Result |
| --- | --- |
| Build engine sweep (145 steps) | 143 green on the first pass, 2 red on this VPS only, both green on re-run (below) |
| Web Dev Console + Python API (10 steps) | all green, including the molly and walkthrough-studio builds |
| Light PR checks | green |
| Gradle (Android) | not run. CI will run it because `android.yml` changed; the build touches no Android file. |

Main (`895816c69`) was swept the same way first and gave the same result, so the build adds no red.

The two host-only reds:

- `deploy/claude-login.test.mjs`: its launches are refused with "the VPS hard build limit is reached (7/6 builds
  running)". The test counts the real builds on this host. In a `node:22` container on the same tree: 41/41 passed.
- `deploy/claude-workers.test.mjs`: "and the run ends" timed out while s1 and s2 were running beside it. Re-run after
  they ended: passed.

The tests that cover the changed paths, all green in the sweep:

```
check-pipeline-status-rows: 9 checks ok
builds-live: 140 passed, 0 failed
builds-live on the tables: 6 checks passed
builds-store on data-store: 16 checks ok
builds-store row reads: 10 checks passed
axf-data: all ok                      (test_store.py, with the row routes)
axf-data on Postgres: all ok          (test_pg.py)
axf-data history: all ok              (test_history_small.py, SQLite and Postgres)
data_store: all ok                    (console data layer)
```

Things the sweep showed about running it on this VPS, none caused by this build:

- Without `AXF_PERSIST_DIR=off`, `check-build-hook.mjs` replays the host's real builds journal (about 1 GB) and dies
  out of memory at 4 GB. CI has no such folder and passes.
- Without `AXF_DATA_URL=off`, the checks read the live builds store and write it into the clone's `store.json`.
- The sweep leaves generated files in the checkout; the light checks fail on them if run in the same tree afterwards.

## Still open

- **A build write still reads the whole store.** `withStore` / `withBuild` in `framework/cli/builds-store.mjs` fetch
  all 16 MB before patching one build. The row route cannot read the store's head fields yet, and s2 did not rewrite
  the live write path without that. Reads are row queries; writes are not. This is the next piece of work.
- **`store.json` is still tracked on main.** It is frozen (no longer rewritten), not removed: a checkout in local mode
  starts from it.
- **`profiles.mjs` is unchanged.** Its whole-store calls are bulk profile operations.
- **A large record's history is thinner.** Over 1 MiB, only one revision per hour can be restored; the others are
  listed with `snapshot: false`.
- **Old disk space is not returned** until someone runs `VACUUM FULL` (see above).

## Needs a person

1. Redeploy axf-data with `deploy/install-data.sh` after this build lands. The start-up sweep then removes the
   unreferenced blobs and duplicate history copies, and the leak stops.
2. Check it worked: `docker exec axf-data python3 sweep.py` should report 0 blobs and 0 history copies.
3. Remove `/etc/cron.d/axf-blob-gc-TEMP`.
4. Optional, in a quiet moment: `VACUUM FULL blobs; VACUUM FULL history;` on the axf-data database to give the disk
   back (the root disk was at 82% during this step).

There is no command to add a systems check banner item, so these steps are also in a note on the build.
