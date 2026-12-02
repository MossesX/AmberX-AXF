# CI: run only what changed, no second run on main after a merge

Build `ci-run-only-what-changed-no-second-run`, step s1 (Dec 2 2026). Implements the VPS rule `ci-only-what-changed`
in `.github/workflows/android.yml`, with the Gate setting that switches the second run on main.

## What was there

- `.github/workflows/android.yml` runs on a push to `main` or `queue/**` and on `workflow_dispatch` (the lander's one
  run on a build's branch, after it pulled the latest main in). No `pull_request` trigger.
- A `scope` job already existed (`framework/cli/ci-scope.mjs gha`) with the keys engine, console, molly, walkthrough,
  android. `_claude/` changes still ran the whole Node sweep, and a push to main ran everything again unless a
  `queue/*` branch held the same code (the merge queue is off, so it never did).
- The Gate plugin keeps its own settings in its data folder (`settings.json`), behind `settings_get` / `settings_set`
  in `gate.mjs`: one op layer for REST, MCP, the CLI and voice.

## Path → part → job map

`PART_RULES` in `framework/cli/ci-scope.mjs`; first match wins, Kotlin and Gradle files add `android` wherever they live.

| Paths | Parts | Jobs that run |
| --- | --- | --- |
| `framework/android/**`, `apps/console`, `console-droid`, `voicevault`, `axhub-android`, `phone-connect`, any `*.kt`, `*.kts`, Gradle file | android | Gradle (kernel tests, framework modules, assembleDebug, publishToMavenLocal, every APK), Node sweep |
| `apps/console-web/**` (TS, TSX, CSS, plugin web code) | console, web | console job (build, theme swap, TS checks, Python API), Node sweep |
| `apps/console-web/server/**`, `plugins/*/server/**`, `*.py`, requirements | console, server | console job without the theme swap, Node sweep |
| `apps/molly/**`, `apps/walkthrough-studio/**` | web (+ that app's build) | console job with that app's build, Node sweep |
| `framework/cli`, `spec`, `plan`, `templates`, … (not shared), `deploy/**`, `services/**` | framework, console | Node sweep, console job |
| `framework/python/**` | server, framework | console job, Node sweep |
| `apps/demo/**`, `tracker.json`, `project.manifest.json`, `.mcp.json` | framework | Node sweep |
| `framework/core`, `react`, `ui`, `schemas`, `libs`, `assets`, `framework/spec/fixtures`, `.github/**`, any unlisted path | every part | everything |
| `_claude/**`, `docs/**`, root `*.md`, `.gitignore`, `.gitattributes` | none: docs-only | always-on cheap checks only |

Always on (job `cheap`, Node only): `axf validate --framework`, `tracker --check`, `check-ci-scope.mjs`.

## What changed

1. **ci-scope job** (replaces `scope`; the check name "CI scope (what changed)" is unchanged, so main's required
   checks still match). Full history checkout, `node framework/cli/ci-scope.mjs parts --event … --ref … --before …`,
   one output per part: android, web, console, server, framework, docs-only (plus mode, cheap, light, molly, walkthrough).
2. **Every heavy job waits on ci-scope** and has an `if:` on its parts. Gradle only on `android`. Console job on
   `console`, `web` or `server`; its theme-swap step only on `web` or `framework`. The Node sweep on any code part. A
   docs-only or `_claude`-only change runs the cheap checks and nothing else (it used to run the whole sweep).
3. **AmberX Capacitor APK job: nothing left to remove.** The workflow has no Capacitor job, step or artifact; build
   `remove-amberx-app-code-once-phone` already took it out. `check-ci-scope.mjs` now fails if one comes back.
4. **No second run on main.** On a push to main, ci-scope reads `runOnMainAfterMerge` from
   `framework/schemas/ci-scope.json` (committed, default `false`). Off: every part is false, mode `main-skip`, only the
   ci-scope job itself runs (about a minute), and the run ends green.
5. **Gate setting** "Run CI on main after a merge" (Settings → Plugins → VPS Configuration, a switch, default off). Key
   `runOnMainAfterMerge` on the existing settings calls: REST `GET/PUT /api/plugins/gate/settings`, MCP
   `gate_settings` / `gate_settings_set`, CLI `axf gate settings set runOnMainAfterMerge on|off`, voice
   `gate.setting:runOnMainAfterMerge:on`, console-control `setting:gate.runOnMainAfterMerge`. Logged in the gate's History.
6. `deploy.yml` (site publish) runs on a main push only when `apps/demo/**`, `framework/**` or the workflow changed.
7. `axf ci-scope …` delegates to `framework/cli/ci-scope.mjs`.

## Decisions made without asking

- **Code with no green run still runs on main, switch off or not.** Before skipping, ci-scope checks that the merged
  branch head holds the same code as main (only `_claude/` may differ) and has a green run of the workflow. A CI skip
  or a push by hand has none, so main runs the jobs of its parts (mode `main-untested`). Without this, the rule "after
  a CI skip nothing builds or lands until main is green" (main-hold@1) would be answered by a run that tested nothing.
  Checked against the real merges of PR 1065 and PR 1071: both read as already tested. The workflow token gained
  `actions: read` for this.
- **One source for the switch: the committed file on main.** The workflow can only read the repository, so the Gate
  setting is not kept in the plugin's data folder. Saving it makes one `[skip ci]` commit on main that changes only
  `framework/schemas/ci-scope.json`, pushed the way builds-live pushes status commits (same push target and token,
  never forced, off wherever builds-live is off). The working tree is not touched; the console reads main's copy.
- **Framework module publish to GitHub Packages** ("main only" step in the Gradle job) no longer runs on a merge while
  the switch is off, because the Gradle job does not run on main. It runs when the switch is on, or from a
  `workflow_dispatch` on main (always everything).
- **The old `gha` command and its engine/console keys are gone**; `light --run` and `files` stay for hand use.
- The `ci-only-what-changed` rule is documented in `framework/spec/BUILD-RULES.md`. The seed and the migration's rule
  list were left alone (outside this step's files); the live store already holds the rule.

## Tests

- `node framework/spec/check-ci-scope.mjs` (23 checks, in CI's always-on cheap checks): Kotlin only → android;
  console TSX only → web + console, no Gradle; `_claude` and docs only → docs-only; schema change → everything; every
  mode; the switch read, written, set from the CLI and published to a scratch repository; the workflow wiring.
- `node apps/console-web/plugins/gate/test.mjs` (27 checks): the setting is off by default, validated, written to the
  CI switch file and never to `settings.json`, logged in History, same from the CLI as from the op.
- `python3 apps/console-web/plugins/gate/server/test_routes.py` (72 checks): the same over REST.
- Workflow validation: actionlint is not installed here, so both workflows were parsed as YAML and ci-scope was run
  dry against the last six main commits (three docs-only, three web / console / framework).
- Also run green: `axf validate --framework`, `tracker --check`, both settings-sources checks, console-control,
  help coverage, plugin settings, gate rules, gate build rules, theme, controls, toolbars, plugin commands, plugin
  screens, glossary, build rules, tracking files, branch protection, the lander tests (229), the console type-check.

## Not verified here

- The workflow itself has not run on GitHub with these changes; its first real run is the lander's run on this build.
- Publishing the switch from the live console was not exercised (it would commit to main); the publish path is tested
  against a scratch repository only. If the console's host cannot push, saving the switch answers with the refusal
  and changes nothing; `node framework/cli/ci-scope.mjs flag set on --publish` from the VPS checkout does the same thing.
- The settings panel gained one switch; no screenshots were taken in this step.
