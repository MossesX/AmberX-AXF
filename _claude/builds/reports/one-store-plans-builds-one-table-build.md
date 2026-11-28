# One store: plans and builds in one table, build store profiles, fresh store

Build `one-store-plans-builds-one-table-build` (Pipeline 2.0, Fable), PR #950. Brett, Nov 28 2026:

> Let's move the build store and the Plan Studio into one. Move them to one table. Then save the build store as a build
> store profile, like old or something, and then start a fresh build store with just those four builds that we talked
> about, and all the completed builds that have been successfully completed.

## Where it stands

| Part | State |
|---|---|
| One table (`build_items`, build-item@1), migration, both readers on it | Code in this PR (step s1). The live table is **not in use yet** (mode `local`, 0 rows, checked Nov 28 17:03 UTC). |
| Build store profiles: one active, switch by REST, MCP, CLI, voice | Code in this PR (step s1). |
| Everything that exists → profile `old`; fresh active profile | Script and checks in this PR (step s2). **Not run on the live store**: it needs the table in use, and it refuses while a build is running (this build is one). Dry run below. |

The reset is one command once the table is the store and this build has landed (see "Running the reset").

## Counts

Pre-migration export: `_claude/builds/one-store-pre-migration.json` (taken Nov 28 2026 17:02 UTC from the builds store
on Postgres and the Plan Studio 2.0 tree; counts, every id, and a SHA-256 of the ids per type).

| | Plans | Builds | Rows |
|---|---|---|---|
| Before (no profile) | 183 | 1,159 (106 deleted) | 1,342 |
| After, `old` | 183 | 1,159 (106 deleted) | 1,342 |
| After, `fresh` (active) | 4 | 48 | 52 |

The brief says 181 plans; the tree held 183 when the export was taken (two were added since the build was filed). The
check asserts "at least 181" and compares the live stores to the export id by id.

Builds per status, before = `old` after (unchanged): archived 577, landing 329, failed 62, complete 45, fixing 25,
queued 8, landed 3, split 2, building 1, pending 1; deleted: pending 32, built 30, failed 14, split 10, landing 9,
building 4, complete 4, archived 2, pulling-main 1. The live store keeps moving; the export file has the exact numbers
of its minute.

`fresh`: 45 complete + 3 landed builds (each has a PR and a merge time; 4 deleted `complete` builds are left out) and
4 plans at status `plan`.

On the table a build's row status is the lifecycle one (plan → pending → queued → building → built → landed, or
failed / archived), worked out from the record; the build record keeps its own status. A plan sent to build is a
status move on its own row, so it counts as a plan and as a build.

## The four plans

Each row carries Brett's words in `origin.said` (`verbatim: true`), and the same words open the plan's body under
"## Brett said (verbatim)". Plan Studio keeps only the fields it knows on a plan item, so the body copy is the one
that survives an edit of the plan; the row-level `origin` is re-composed away when that plan is edited.

| Plan | origin.said | Said for |
|---|---|---|
| Rip out the 7 MB status file | "The status change is only supposed to exist in the build store. We don't need that file. All the status states exist in the database. We haven't needed it for like two weeks." | `pipeline-fixes-drop-7-mb-status-file`, Nov 25 |
| Clean up the leftover JSON data files | "Does that include getting rid of all those JSON files you just found? Switch it over, not run both." | `remove-leftover-json-data-files-postgres`, Nov 25 |
| Plugin removal check (report only) | "Can we run the Fable build that checks to see if plugin the plugins can be uninstalled? I want to do that first. In that same build, we'll be able to continue with delete if we wanted to remove them all. when it's done." | `fable-check-can-plugins-marked-removal`, Nov 26 |
| Plugin removal | the same sentence (the check first, then the delete) | same |

No separate words of Brett's were found for the removal itself, so both plugin plans carry the one sentence that asks
for both.

## Backup

Full Postgres backup taken before this build: `/root/backups/pre-wipe-20261128-103321.sql.gz` (858 MB, Nov 28 10:38 UTC).
The reset deletes nothing: `old` holds every row, and `node framework/cli/profiles.mjs store switch old` shows it again.

## Running the reset

```
node framework/cli/store-profile-reset.mjs            # dry run: counts before and after, nothing written
node framework/cli/store-profile-reset.mjs --apply    # tag old, create fresh, copy landed builds, add the 4 plans, switch
node framework/spec/check-one-store.mjs --live        # every plan and build of the export is still there
```

`--apply` checks its plan first (the rows of `old` must be exactly the rows that exist, `fresh` only landed builds and
the four plans), reads the store back afterwards and fails if the counts are not the planned ones. It refuses while a
build is being split, built or pulled onto main, because that build's row would leave the active profile under the
session working on it (`--force` overrides). Three were running at the dry run: this build,
`autonomous-fixer-watch-page-live-console` and `ci-skip-gate`. A second run changes nothing.

Order: land this PR → deploy axf-data with the `build_items` table → run the migration and cut the table over
(`framework/cli/data-mode.mjs table …`, step s1) → `store-profile-reset.mjs --apply`.

## How each API is reached

| Surface | List / which is active | Switch |
|---|---|---|
| REST | `GET /api/plugins/build-orchestrator/store-profiles`, `GET …/store-profiles/active` | `POST …/store-profiles/active` `{ "profile": "old" }`; create: `POST …/store-profiles` `{ "name": "…", "select": true }` |
| MCP | plugin command `store-profile-list` (and `store-profile-active`) | `store-profile-switch` `{ profile }`; `store-profile-create` |
| CLI | `node framework/cli/profiles.mjs store [list]`, `store get [<id>]` | `node framework/cli/profiles.mjs store switch <id or name>`; `store create "<name>" [--select]`; the reset: `node framework/cli/store-profile-reset.mjs [--apply]`, `counts`, `export` |
| Voice | "which build store is active" | "switch build store to old" / "switch build store to fresh" (console action `build-orchestrator.store-profile-switch:<name>`) |
| Deep link | `view:builds/tab:store-profiles` (Settings → Plugins → Build orchestrator → Build store) | the panel's Switch button |

REST, MCP and voice all run the one CLI command (`profiles.mjs store … --json` → `storeAct`), which is what the check
exercises. `AXF_BUILD_STORE_PROFILE=<id>` lets one process read another store without changing the saved pick.

## Checks

| Check | Result |
|---|---|
| `node framework/spec/check-one-store.mjs` (new, in CI: `.github/workflows/android.yml`) | 25 checks pass with both steps' files together; 16 on step s2's branch alone (the table and switch checks need step s1's files and say so) |
| `node framework/spec/check-one-store.mjs --live` | pass: 183 plans, 1,159 builds, none of the export missing (read from the stores the table replaces; the table is not in use yet) |
| `node framework/spec/check-builds-store.mjs` | 64 checks pass |
| `node framework/spec/check-json-data-writes.mjs` | pass, no new JSON data write (217 in 116 files, 4 files below the baseline) |
| `node framework/cli/builds-store.mjs verify` | **fails, on data from before this build**: `pipeline-fixes-drop-7-mb-status-file` step s15 depends on a step `s18` that does not exist, `autonomous-fixer-watch-page-live-console` step s6 on `s22`. Not touched here. |

What `check-one-store.mjs` covers: every build (deleted too) and every plan is one row with its record untouched
(origin.said, steps, priority, notes); the committed export adds up and holds at least the 181 plans; landed means
landed / complete, not deleted, with a PR and a merge time; the reset tags everything `old` with counts unchanged per
type and status; `fresh` holds only landed builds and the four plans with Brett's words; a dry run writes nothing; a
second run is a no-op; a running build blocks `--apply`. On the real row code of the table (data calls answered from
a file): the migration copy has no drift, a sent plan is one row moving plan → pending → landed, the reset keeps
`old` rebuilding both stores exactly, and a switch made through the CLI command behind REST and MCP is what the
table, the profile list, the reset's own counts, the builds read and the plan tree all report.

Not verified: the REST routes and the console panel were not called over HTTP or seen on a screen in this step (the
check reads which CLI command each route runs and runs that command); nothing was run against the live table.

## Choices made

- **Landed build copies are build rows only.** A landed build that sits on its plan's row in `old` is copied to
  `fresh` as the build alone, so `fresh` holds no plan but the four.
- **`fresh` starts with the store's own fields from `old`** (rules, the build number counter), so numbering carries on.
- **The reset waits for running builds** instead of switching under them.
- **Tagging `old` is a profile rename on the table** (the profile is part of each row's key), counted before and after.
