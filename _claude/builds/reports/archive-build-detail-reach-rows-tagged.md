# Archive and build detail reach rows tagged all; ghost B-3522 cleared

Build `archive-build-detail-reach-rows-tagged` (Pipeline 2.0, 9 steps, Fable). Found and built Dec 8 2026. This is the closing report (step s9).

## What was wrong

- B-3522 `fix-forward-4ed51f192-1` "Fix forward: main is red" (PR 1094) showed as active `building` in pipeline_status from Dec 4 10:56 UTC to Dec 8. The Active tab was empty, pipeline_build answered not_found, archive answered that it does not exist in default or fresh-dec-4, and the build ID gate had no record of it.
- Cause: the builds store is one table that holds every build store profile (`default`, `fresh-dec-4`). The summary reads the whole table. Build detail, archive / unarchive / hold / delete, the Active tab and the status table each looked in one named profile only. B-3522 is kept in store profile `default`; the active one has been `fresh-dec-4` since Dec 4. So one reader showed the row and no command could reach it.
- The status table's project filter did not filter: any filter with status `building` answered profile `all` and no rows.
- The summary's activeCount and the Active tab were two different queries, so they could disagree (they did: 1 against 0).

## What changed

| Step | What | Where |
| --- | --- | --- |
| s1 | One lookup on the Node side: `findBuild(idOrNumber)` reads the whole table, `inProfile` treats `all` as every profile. `orchestrator.mjs archive / unarchive / hold / delete` find the row in any store profile and change it where it is kept. | `framework/core/build-lookup.mjs`, `framework/cli/builds-store.mjs`, `apps/console-web/plugins/build-orchestrator/orchestrator.mjs` |
| s2 | The same lookup for the console server: `find_build`, and one active query (`active_rows`) used by the summary, the status table and the Active tab. pipeline_build falls back to the row itself when the snapshot reader cannot place it. | `apps/console-web/server/build_lookup.py`, `mcp_server.py`, build-orchestrator `server/` |
| s3 | control_act archive / unarchive / hold / delete on a build row skip the per-profile pre-check. | `apps/console-web/server/console_control.py`, `framework/core/engines/control-rules.mjs` (twin recorded in `framework/spec/PORTING.md`) |
| s4 | The Active tab takes its rows and its count from the status-table query. | build-orchestrator `web/StatusTable.tsx` |
| s5 | Plan Studio 2.0 tags a new build with the active build store profile. | `apps/console-web/plugins/plan-studio-2/` |
| s6 | Migration tool for open rows tagged `all`, dry run by default. | `framework/cli/migrate-all-profile-rows.mjs` |
| s7 | The ghost archived with a journal note; other unreachable rows listed. | `deploy/expected-state/clear-ghost-build.mjs` |
| s8 | Watchdog watch: one phone alert per finding, a banner item for open findings. | `deploy/watchdog/watches/` |
| s9 | CI check, live check, this report. | `framework/spec/check-build-reach.mjs`, `deploy/verify/build-reach-live.mjs`, `.github/workflows/android.yml` |

## The tag decision

A Plan Studio 2.0 build is tagged with the active build store profile, not `all`. `all` is kept only when the caller gives a reason, and the reason is written on the build. A row that already carries `all` counts as in every profile. Written down in `_claude/memory/decisions.md` ("The profile tag of a Plan Studio 2.0 build", Dec 8 2026) and in the plan-studio-2 README.

## Migration and ghost results

- Migration: [`archive-build-detail-reach-rows-tagged-migration.md`](archive-build-detail-reach-rows-tagged-migration.md). **0 rows retagged.** The tool's guard held all 12 candidates in `fresh-dec-4`, and the 84 open `all` rows kept in `default` are left where they are. Reason: `all` is the base tag on 1,310 of 1,316 rows, and on today's deployed code a row tagged `fresh-dec-4` drops out of every builds list. The report says what applies the retag once this build is live. **This needs Brett's decision**: retag the 12 after deploy, or keep `all` as the tag for builds.
- Ghost: [`archive-build-detail-reach-rows-tagged-ghosts.md`](archive-build-detail-reach-rows-tagged-ghosts.md) (written by step s7; it was not committed yet when this report was written). Read live at the time of writing: B-3522 is `archived`, still kept in store profile `default`, and pipeline_status no longer shows it. The list of other rows that are building / split / pending with no live session is in that report; none of those were archived.

## The check that keeps it from coming back

`node framework/spec/check-build-reach.mjs` (CI: console job in `.github/workflows/android.yml`). 69 checks, about 2 minutes. It fails when:

- a row the summary shows cannot be opened by the build lookup (id and B-number) or by pipeline_build
- archive, unarchive or hold cannot reach a row the summary shows ("no build" is never accepted for a row that is in the table)
- the status-table filter returns a row outside its project or status filter, drops a row tagged `all`, or answers no rows for status `building`
- the summary's activeCount differs from the status table's or from the Active tab's row count

Three parts: the rules on doctored views (each fault above is fed in and must be reported); the console's readers on a temp store with rows tagged `default`, `fresh-dec-4` and `all`; the commands on a temp one-table store (axf-data on a free port) with two store profiles, where the ghost's shape (a `building` row tagged `all`, kept in the profile that is no longer active) is archived by its B-number.

Result: passes on steps s1 to s6 merged together with this one. On main without the build it fails, as it should. Steps s7 and s8 had not committed when it was run; they touch none of the code it exercises.

## Live check (after deploy)

```
node deploy/verify/build-reach-live.mjs              # on the VPS, from the deployed checkout
node deploy/verify/build-reach-live.mjs --read-only  # checks 1 to 3 only, writes nothing
```

It asks the running console: pipeline_status shows no B-3522; pipeline_build opens every row the summary shows; activeCount equals the Active tab and the status table; then a test row tagged `all` (ID from `build-id.mjs`) is opened, archived, unarchived and archived again. The test row stays in the Archive. `build-id.mjs` also files a plan under "Checks" in Plan Studio with the same title; it can be deleted.

**Status: waiting on deploy.** The full run has not been done: the code it checks is not live until this build lands and the console is deployed. A `--read-only` run against the console as deployed today (Dec 8, before this build) gave:

```
✓ pipeline_status shows no B-3522 (fix-forward-4ed51f192-1)
✓ pipeline_build opens every row the summary shows (3)
✗ activeCount of the summary equals the Active tab and the status table
    summary 1, Active tab 0, Active tab rows 0, status table undefined
```

The third line is the old behaviour and is expected to pass after deploy. Run the full check then and add its output here.

## Repo checks (run on this step's branch)

| Check | Result |
| --- | --- |
| `node framework/cli/builds-store.mjs verify` | **fails, 386 lines** (332 "all pending", 54 "all queue": the pending / queue exports against the store). Same result on main without this build; not caused by it, not fixed here. |
| `node framework/spec/check-builds-store.mjs` | 82 checks passed |
| `node framework/spec/check-json-data-writes.mjs` | passed, no new direct JSON writes |
| `node framework/spec/check-build-id-makers.mjs` | passed |
| `node framework/cli/check-console-control.mjs` | passed (the brief names it under `framework/spec/`; it lives in `framework/cli/`) |

Also green on the merged steps: `test_build_lookup.py` (28), `check-migrate-all-profile-rows.mjs` (9).

## Found on the way, not fixed (outside this step's files)

1. **Unarchive of a Pipeline 2.0 build archived from an active status is refused by the store.** `unarchive` sends the build to `pending` (or `landing`); the pipeline-2 store rule only lets an archived build return to the status it was archived from. The command now says so instead of reporting a move that was not kept. Unarchive works for rows archived from pending or queued. The check accepts this refusal as a rule about the row, not as an unreachable row.
2. **Build numbers start again in each build store profile**, so B-0001 exists in both `default` and `fresh-dec-4`. A lookup by number takes the row in the active profile. An old row whose number has been reused can only be named by its id.
3. **Two meanings of "profile".** The Node lookup goes by where a row is kept (its store profile); the console server lookup goes by the row's tags. They agree on every case the check covers; they would not agree on a row kept in `default` and tagged only `fresh-dec-4`.
4. `builds-store.mjs verify` drift above.
