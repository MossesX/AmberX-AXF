# One build ID, made on the VPS (one-build-id-made-on-the-vps)

Built Nov 30 2026 on Fable, branch `claude/one-build-id-made-on-the-vps`, 17 steps. Contract: `framework/spec/BUILD-ID.md`.

## What Brett asked

"ONE id, called the build ID." Made in one place, on the VPS, when a plan is created in Plan Studio. Every other
maker removed. Plan and build share it. The id follows the build. A gate at splitting rejects no id, a bad id, an id
Plan Studio did not make, and a repeat. Rejected = parked with the reason, a phone alert, never runs again without a
human. The watchdog loses its hand-kept allowed list, runs every 20 minutes, alerts on an unreadable store, never
touches the Autofixer. A CI guard keeps other makers out. Installed on the VPS on landing.

## What it does now

1. **One maker.** `makeBuildId` in `framework/core/build-id.mjs` is the only function that names a build. It runs on
   the VPS inside `createBuildIdSync` (`framework/cli/build-id.mjs`), which writes a provenance record for every id
   (`build-id-record@1`, `<projects>/amberx-axf/_data/build-ids/<id>.json` → data-store key `builds/ids/<id>.json` →
   axf-data table `build_ids`). Off the VPS a process asks the console; it cannot make one.
2. **Every other maker is gone.** The builds store (`normBuild`, the harvest op), the orchestrator's `add` / `import`,
   `pipeline.mjs request`, the pending list, Plan Studio's own id maker and its "Build id" field, `claude-project`'s
   `port-<name>` id and the watchdog's fix-build id. Each now takes the plan's id or asks the maker; none derives an id
   from a title.
3. **Plan and build share the id.** A new plan's item id IS its build ID. Sending it writes the build under that id and
   no `planRef`. Old records keep `planRef` as a read-only alias (resolved by `findBuild` / `planRefOf`); the store puts
   a changed one back and drops a second id on a new record.
4. **Status follows the id.** `withBuild`, `setFlowStatus`, builds-live `linkBuild` / run-end and `shipped.mjs` look
   the build up with `buildById` (id or legacy alias only). The lander's merge line holds no record without an id and
   no rejected build.
5. **The gate** (`framework/cli/build-gate.mjs`) runs first on every dispatcher pass, again in the Pipeline 2.0
   splitter, and in `request()` for an id the caller names. Reasons: `missing-id`, `bad-format`,
   `not-from-plan-studio`, `repeat`. A refused build becomes status `rejected` with `rejection` on its own record; a
   refused request that cannot be a record goes in the store's `meta.rejected`. It fails closed when it cannot read its
   records. `rejected` is sticky in the store: only a write marked as a person's un-reject takes a build out of it.
6. **Rejected builds** raise one phone alert through the console's alert hub (`pipeline.rejected` in the plugin's
   `notify.json`, so the Notifications panel controls it). The console shows Rejected as a status in the builds table
   and a Rejected panel with the reason and Un-reject.
7. **The watchdog** reads what may run from the builds store: a session may run for a build that has an id and is not
   complete, archived or rejected. Anything else that is `axf-*` or `claude -p` is stopped after one pass of grace. No
   list is kept; `allow` / `disallow` / `launch` / `finish` answer "retired" (HTTP 410). Timer and default interval
   are 20 minutes. An unreadable store stops nothing, is reported in the pass and the FYI, and turns the health@1 item
   `expected-state-store` red. The Autofixer guard is in code (`isAutofixer`).
8. **CI guard** `framework/spec/check-build-id-makers.mjs`: six rules (naming helpers, direct maker calls, creating
   instead of asking, own makers, ids from titles, ids from templates), each self-tested on every run.
9. **Install on landing** `deploy/build-id/install.sh`, called by `deploy/install-console.sh` on every deploy:
   watchdog units (timer restarted to take 20 minutes), the one-id migration, optional console restart.

## How each thing is reached (REST, MCP, CLI, voice, deep link)

| Feature | REST | MCP | CLI | Voice | Opens at |
| --- | --- | --- | --- | --- | --- |
| New plan + build ID | `POST /api/build-id` `{title, body?, via?}`; plugin `POST /api/plugins/build-orchestrator/build-id` | `build_id_create`; plugin command `build-id-create` | `node framework/cli/build-id.mjs create "<title>"` | "new build id for …" (`build-id-create`); "new plan …" in Plan Studio | the new plan: `plan-studio-2.focus:<id>` |
| Build ID state (made, by whom, landed, gate) | `GET /api/build-id/<id>`; plugin `GET …/build-id/<id>` | `build_id_get`; `build-id-get` | `… build-id.mjs get <id>` / `check <id>` (exit 1 = rejected) | "build id status <id>" | `#/build-orchestrator?row=<id>` |
| Every build ID | `GET /api/build-id`; plugin `GET …/build-id` | `build-id-list` | `… build-id.mjs list` | "every build id" | same |
| Create a plan in Plan Studio (button, console, CLI, Claude) | `POST /api/plugins/plan-studio-2/add` | Plan Studio's plan tools (they pass `via: mcp`) | `node apps/console-web/plugins/plan-studio-2/tree.mjs add plan "<title>"` | "new plan <title>" | `plan-studio-2.focus:<id>` |
| Send a plan to build (id = the plan's) | `POST /api/plugins/plan-studio-2/build` | Plan Studio build command | `… tree.mjs build <item>` | "send <plan> to build" | the Send dialog shows the Build ID read-only |
| File a build without a plan in hand | `POST …/build-orchestrator/pipeline/request` (unchanged route) | pipeline request command | `… pipeline.mjs request [--id <plan id>] --title T` | as before | `#/build-orchestrator?row=<id>` |
| Rejected builds, with reasons | `GET /api/plugins/build-orchestrator/rejected` | `rejected-list` | `… pipeline.mjs rejected`; `node framework/cli/build-gate.mjs list` | "what builds are rejected" | `#/build-orchestrator?tab=rejected` |
| Un-reject (Brett's own session only) | `POST …/rejected/unreject` `{key, confirm: true}` → 403 for the token, agents, sessions | `rejected-unreject` (always 403: MCP holds the token) | `… pipeline.mjs unreject <key>` (needs `AXF_APPROVER`, set only by his console click) | refused, like approvals | the Rejected panel's Un-reject (two presses) |
| What the gate says about a build | `GET /api/build-id/<id>` (`gate`) | `build_id_get` | `node framework/cli/build-gate.mjs check <id>` | "build id status <id>" | row in the builds table |
| May this session / build run | `GET …/expected-state/check?kind=&name=` | `expected-state-check` | `node deploy/expected-state/expected-state.mjs check session\|build <name>` | "may <session> run" | `view:expected-state` |
| Watchdog status, settings (interval 5 to 20) | `GET/PUT …/expected-state/watchdog[/settings]` | `expected-state-watchdog*` | `node deploy/expected-state/watchdog.mjs status\|settings\|run` | as before | `view:expected-state` |
| Unreadable store alert | health@1 item `expected-state-store` (systems check banner + its API) | systems check tools | `… watchdog.mjs status --json` (`last.storeUnreadableSince`) | systems check voice | systems check banner |
| One-id migration | none (host only) | none | `node framework/cli/builds-store.mjs migrate-build-id [--dry]` | none | none (no UI) |

Un-reject being closed to MCP, the CLI and voice is on purpose: Brett's rule says a rejected build never runs again
without a human, and every one of those surfaces is held by sessions too.

## Decisions I made without asking

- **A caller with no id still works.** `act add`, `pipeline.mjs request` and the pending list ask the maker (which
  makes the plan in Plan Studio) instead of failing outright. The pure cores fail without an id; the IO edge asks.
  Otherwise Fix with Claude, the Autofixer's canaries and every session's `request` would have stopped working on
  landing. Cost: machine-made builds now each get a top-level plan in Plan Studio.
- **Old plans and non-plan items** keep their item id as the build ID: the maker adopts it at send time, when it is a
  valid, free id. An item id that cannot be a build ID is refused with "duplicate it as a new plan".
- **A plan is built once.** Sending the same plan again after it landed is refused (it would be a repeat). Duplicate
  the plan to build it again. Before, a second send got a new id.
- **A landed build that is reopened is a repeat.** A build whose PR already merged and that shows up at intake again
  (a restore, an addendum that adds steps) is rejected as a repeat and waits for Brett's un-reject, which lets that id
  run once more. Before, an addendum reopened a landed build by itself. This follows his words ("an id already
  landed/built = rejected as a repeat ... never runs again without a human"); it is the one place an existing flow got
  stricter.
- **Builds from before the rule** get `legacy` records in the migration and carry on. The gate judges nothing until the
  store is stamped.
- **Demo builds** (`demo-` prefix) are not judged by the gate; the maker never gives out a `demo-` id.
- **The lander's fix sessions** (`axf-lander-fix-pr<N>-…`) count as belonging to the build with that PR, so the
  watchdog does not stop them. Step sessions (`axf-<id>-<step>--…`) belong to their build.
- **The watchdog parks no build any more.** Rejecting is the gate's job. `restore` still undoes an earlier park.
- **Path and launch triggers stay**; only the timer and the default interval moved to 20 minutes.
- **Un-reject of an id with no record** writes an `approved` record in Brett's name, so the gate does not reject the
  same build again on the next pass.
- **`project-seed.mjs`** still seeds sandbox builds with fixed ids from its seed file. They have no records, so they
  would be rejected if queued on a stamped store. Left alone: it is a sandbox profile, never dispatched.

## What is not in this build

- The live watchdog is still in **dry run** on the VPS (its own setting, on by default). It reports what it would stop
  under the new rule; switching dry run off is Brett's call (Settings → VPS watchdog, or `watchdog.mjs settings --dry-run off --why "…"`).
- No Kotlin twin (recorded in `framework/spec/PORTING.md`).
- The Rejected panel is a plain panel above the builds table, not a toolbar button on the builds toolbar asset.
- No screenshots were taken; the UI changes are a status badge, one panel and one read-only line in the Send dialog.

## Checks

Passing on this branch: `check-build-id` (22), `check-build-id-makers` (6 rules, self-tested), `check-builds-store`
(70), `check-build-items` (12), `check-pipeline-2`, `check-pipeline-status`, `check-build-pipeline`,
`check-done-means-merged`, `check-builds-live`, `check-one-store`, `check-build-origin`, `check-build-steps`,
`check-data-store`, `check-data-tables`, `check-auto-lander`; the lander tests (185); `deploy/expected-state` tests
(expected-state 12, watchdog 15, cause 8, guard 8); every build-orchestrator suite including the new
`test/build-id-gate.test.mjs` (10), `server/test_rejected.py` (16), `server/test_expected_state.py` (32), `test.py`
(91); Plan Studio 2 (`test.mjs` 19, live 18, shipped 8, toolbar, orchestrate 25); `server/test_build_id.py`;
`test_mcp_tools.py`; notify-control (133); systems-check (230); theme, controls, console-control, toolbars, chrome
assets, help coverage, control inventory; `tsc --noEmit` clean for the two plugins.

Not run here: `services/axf-data/test_pg.py` (no Postgres on this host; the new `test_build_ids_table` runs in CI),
the vite build and Playwright theme-swap.

All 92 `framework/spec/check-*.mjs` were run. Failing before this build and still failing, same place, on untouched
main: `check-build-hook.mjs` (runs out of memory), `check-shipped-manifest.mjs` ("landed with no merge time" case),
`check-agent-slots.mjs` (74 of 79), `check-landed-no-downgrade.mjs` (1 of 114), `build-orchestrator/test.mjs` line 134
("repo store: orchestrator builds are valid", data-dependent). Not caused by this build and not fixed in it.
`check-build-limit.mjs` failed once when six checks ran at the same time and passes on its own (98 of 98). The plugin
lifecycle check passes for all 63 plugins once the session's own untracked brief file is left out.

One mistake of mine during the build: a test run wrote two build-ID records into the real
`/projects/amberx-axf/_data/build-ids` folder (a scratch store without its own records folder). I deleted both and
made scratch runs keep records beside their own store. The real plan tree was not touched.

## On landing

`deploy/install-console.sh` runs `deploy/build-id/install.sh`: watchdog units, timer restart, interval 20, then
`builds-store.mjs migrate-build-id`. The dispatcher's first tick on the new code runs the same migration if the
install did not. To look afterwards:

- `node framework/cli/builds-store.mjs migrate-build-id --dry` → "already stamped".
- `node framework/cli/build-id.mjs list | wc -l` → about the number of builds in the store.
- `node framework/cli/build-gate.mjs list` → nothing rejected, unless something really has no record.
- `systemctl list-timers axf-expected-state-watchdog.timer` → every 20 minutes.
