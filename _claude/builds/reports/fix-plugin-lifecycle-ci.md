# Fix: main CI red on Plugin lifecycle (build fix-main-ci-red-plugin-lifecycle-stale, step s1)

## What was red
Main CI run 46225420236 (c50ddaebb): Build engine sweep failed at "Plugin lifecycle". Every earlier step was green.
`plugin-lifecycle.mjs check build-orchestrator` reported two stale references:
`framework/spec/check-keep-landed-e2e.mjs:49-50` (the `PIPE_REL` / `PIPE2_REL` pipeline paths). Both lines had the
`axf-plugin:build-orchestrator` marker, but the file was missing from the plugin's `lifecycle.mentions`.

## Fix (plugin-lifecycle@1, the check unchanged)
- `apps/console-web/plugins/build-orchestrator/plugin.json`: `framework/spec/check-keep-landed-e2e.mjs` added to
  `lifecycle.mentions`, the same way `check-ci-skip-flow.mjs` names the plugin.
- `framework/spec/check-keep-landed-e2e.mjs`: the two paths are declared empty first and then assigned on their own
  marker lines, and `has('')` is false. An uninstall strips the marker lines, the paths stay empty, and the spec's
  existing "pipeline half missing" skip takes over instead of a ReferenceError.

## Rest of the sweep (every step after Plugin lifecycle)
All 143 `run:` steps of the `engine` job were run from a clean clone, in a `node:22` container with no session env:
- Plugin lifecycle (all lifecycle plugins): green.
- init every template + boilerplate, library install, UI import, validate: green (needs pip; installed in the container).
- Deploy helpers (bash -n, shellcheck, self-test): green.
- The keep-landed e2e itself: 26 checks pass.

These reds were local only. Every one of them passed on GitHub in run 46225420236:
check-tracking-files (no network to origin), axf-data pip/Postgres steps and test_data_store.py (no pip/fastapi,
no docker in docker), check-reaper (no `ss` in the image), claude-workers (no tmux in the image, so a dead session
looks alive). A host run also showed headless-session env leaks (`AXF_CLAUDE_ACCOUNT`, `AXF_DISPATCH_TOKEN`, the
build-limit PATH shim) and node 20 gaps (`node:sqlite`, `--test` globs). None of those exist in CI.

Note: a local `plugin-lifecycle check build-orchestrator` in a build worktree still flags the untracked
`.axf-brief.md` / `.axf-focus.json` harness files. They are not in git, so CI never sees them.
