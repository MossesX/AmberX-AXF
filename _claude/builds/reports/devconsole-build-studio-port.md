# Build Studio in the new console (build pv1 / plan `p-fc3de945`, step `s-c39a6add`)

Dec 25 2026, Fable, headless. Step: "Port Build Studio into Dev Console 2.0 as one plugin: Plan Studio (plans), the
orchestrator and the pipeline, reusing the existing code copied into the plugin's own folder."

## What changed

Build Studio is now a plugin of the Dev Console app: `apps/devconsole/plugins/build-studio/` (amberx-plugin@1), named
in `apps/devconsole/app.manifest.json`. Nothing of the old console was edited or imported by this step: its code was
read and brought over into the plugin's own folder.

| Old console (read only) | New console |
| --- | --- |
| `contract.json`, model-policy@1's `work` word lists | `contract.ts` |
| `server/model.py` | `model.ts` (function for function: plans, steps, undo, send / recall, queue, brake, reports, groups, models, archive row) |
| `server/apps.py` | `apps.ts` |
| `server/pipeline.py`, `web/pipeline.ts` | `pipeline.ts` |
| `web/orchorder.ts` | `orchorder.ts` (as it was) |
| `server/__init__.py` (REST routes, `say`) | `index.ts`: 63 commands, each with spoken phrases |
| `PIPELINE.md` | `PIPELINE.md` (the same contract, asked through the shell's commands) |

What is different on purpose:

- **Every route is a command of the shell** (tap, voice, REST `POST /api/shell/run`, MCP). Every answer carries `said`.
- **The brake's numbers are settings of the plugin** (builds at once, step slots, queue limit, step time cap, loop
  check), kept by the shell; the commands that set them log who and why.
- **No rules table.** The pipeline hands the rules in (`pipeline.next` / `.running` `{ rules }`); they live in the
  framework's one rules store.
- **No in-process adapter.** A pipeline says it is there with `pipeline.hello`; hand-over is the events
  `build.queued` / `build.recalled` / `build.stop.asked`.
- **Phone pop-ups became events** (`step.overtime`, `step.stuck`): the new console has no notification channel yet.
- **Deleting from the archive asks first** (second ask within 30 seconds deletes).
- The seeded app list is the framework, the Dev Console and Media Drop; a file under `apps/devconsole/` is the Dev
  Console's.

## Built side by side with two other steps of this plan

The steps "All its data and settings in Postgres" and "Follows the shell's plugin contract" ran in the same worktree
at the same time and wrote `store.ts`, `rows.ts`, `store.test.ts` and `contract.test.ts` in the same folder. This
step's model is what their store reads (`normalize`, `testLogRow`, `fold`), and this step's commands use their store
(one write whole or not at all, the numbers as settings). Their tests pass against this step's code.

## Not in this step

- **The screen.** The shell draws no plugin page yet; Build Studio is its commands, its nav entry and its menus.
  The page is its own step of this plan ("The screen Brett already asked for").
- **The old data.** No plan, build or archive row is copied from the old console. Bringing them over needs a move of
  its own (the old rows are in axf-data; the new ones in the new console's Postgres).
- **A pipeline driving it.** Pipeline v1 still talks to the old console. Until a pipeline says hello here, queued
  builds wait ("Waiting for pipeline").
- **The one-time archive import** of the old plan trees.

## Tests

| Check | Result |
| --- | --- |
| `npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts` (this step) | 100 passed |
| `…/contract.test.ts` (the contract step's, against this step's manifest and code) | 304 passed |
| `…/store.test.ts` (the store step's, against this step's model) | 74 passed |
| `apps/devconsole/plugins/sandbox/sandbox.test.ts` | 78 passed (one check widened: each plugin the app ships asks for its own part of the store) |
| `apps/devconsole/server/host.test.ts` | 243 checks |
| `framework/core/amberx-plugin-contract.test.ts` | 118 passed, 2 plugin folders |
| `framework/core/amberx-e2e.test.ts`, `amberx-apps.test.ts`, `deploy/sandbox-gate.drill.test.mts` | passed |
| host bundle (`esbuild server/main.ts`) | builds, the plugin is in it |
| `apps/devconsole/clickthrough.test.mjs` | step 13 added (Build Studio by voice and from its nav entry, reading only); it runs against a deployed container, so it was not run here |

Registered in the CI check registry as `devconsole-build-studio`.

`node framework/cli/ci-scope.mjs tests --run <this step's files>` on the VPS: 146 of 171 passed, every Dev Console
check among them. The 25 that failed are none of this step's files and all of this host: 14 old-console plugin
`test.mts` files (`node --experimental-strip-types` on Node 20), 9 that call `python` (the host has only `python3`),
`token-control` (fails on this host on clean main too), and `plugin-lifecycle`, which read another step's
`.axf-focus.json` note (a gitignored file that is not in CI). `node framework/cli/framework-rules.mjs check`: the
same `plugin-lifecycle` note, nothing else.

## For whoever lands this plan

- The step "Rules come from the framework's one rules store" left edits in the **old console**
  (`apps/console-web/plugins/build-studio/server/{__init__,pipeline,rules}.py`, `test.py`, `web/rules.tsx`)
  uncommitted in this worktree. This step did not make them and did not commit them: the build's rules say nothing
  touches the old console.
- The steps of this plan ran at the same time in one worktree and wrote into the same new folder. One of them had
  written a `model.ts` there before this step's replaced it; it then moved what it needed into `rows.ts`, and both
  were fitted together (its tests pass against this step's model). Its files were left uncommitted when it ended and
  are committed here in a commit of their own so the branch is whole.
