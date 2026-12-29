# The original pipeline, kept whole (reference only)

Brett, Dec 28 2026: "move it whole, match the hashes, then patch it." This folder is the move. It is the old console's
pipeline as it stood at commit `b55cb002901b284d022010985890bed846b795d8` (Dec 4 2026, "Splitter fills the slots: a
step waits on another only for its output"), before it was removed from the repo in `08d716f30` (Dec 11 2026).

**Nothing here is switched on, imported or run.** Every file is stored under its original repo path with `.ref` added
to its name (`b55cb002/framework/core/build-clash.mjs.ref`), byte for byte the same as in the commit. The ending is
what keeps it apart: no test runner, scanner, bundler or import can take a `.ref` file for live code. To work from a
file, copy it out of here to where it will live and patch that copy; never edit a file in this folder.

| What | Files | Where |
| --- | --- | --- |
| The original plugin, every file | 161 | `b55cb002/apps/console-web/plugins/build-orchestrator/` |
| Framework files it imports, to the end of each chain | 75 | `b55cb002/framework/` (`cli` 40, `core` 29, `plan` 6) |
| The framework as its screens import it (the old console's baked copy) | 180 | `b55cb002/apps/console-web/src/axf/` |
| Deploy code it imports (accounts, lander core, watchdog, expected state) | 14 | `b55cb002/deploy/` |
| Other plugins' files it imports (Plan Studio 2's tree, token control) | 7 | `b55cb002/apps/console-web/plugins/` |
| The old console's own files its screens import | 14 | `b55cb002/apps/console-web/src/` |
| **All** | **451** | |

`MANIFEST.sha256` lists every file with the SHA-256 of its content in the commit (the format `sha256sum` writes,
paths as they were in the repo).

## Where the splitter is

| Part | File (under `b55cb002/`) |
| --- | --- |
| The split of a build: who may split, the claim, Fable's design, the parts, `after` per step | `apps/console-web/plugins/build-orchestrator/pipeline2.mjs` (`designSteps`, `dependentParts`, `partStep`, `claimSplit`, `splitAll`) |
| The prompts and the rules without a model (`p2SplitPrompt`, `rulesDeps`, `rulesSplit`, `splitDeps`, `pathsIn`, `answerJson`, `needsSplit`) | `apps/console-web/plugins/build-orchestrator/pipeline-core.mjs` |
| The one-shot call to Fable in a session of its own (`askSplitter`, `splitOnce`, `splitBuild`, `split-run.mjs`) | `apps/console-web/plugins/build-orchestrator/pipeline.mjs`, `split-run.mjs` |
| Filling the slots: which step goes out next (`freeSlots`, `parallelCap`, `waitsTurn`) | `apps/console-web/plugins/build-orchestrator/pipeline2.mjs` |
| Steps that share a file go together (`disjointParts`, `separateParts`) | `framework/core/build-clash.mjs` |
| The statuses, the design check and the fallback (`normDesign`, `fallbackDesign`, `splitParts`) | `framework/core/pipeline-status.mjs` |
| Its tests | `…/test/fill-slots.test.mjs`, `split-deps.test.mjs`, `resplit-dedupe.test.mjs`, `split-session.test.mjs`, `split-switch.test.mjs`, `pipeline.test.mjs` |

## Checking it

    node apps/devconsole/plugins/pipeline/reference/verify.mjs          # the copy against the manifest (CI: pipeline-reference)
    node apps/devconsole/plugins/pipeline/reference/verify.mjs --git    # and both against the commit itself

It fails on one missing file, one different byte, one file too many, or any code of the plugin that names this folder.

## What is not here, and why

- **One import that was never a file in the repo**: `apps/console-web/src/control/inventory.json` (made by the old
  console's build; `control/inventory.ts` imports it).
- **The old console's Python server modules** the plugin's routes import (`plugin_services`, `settings_sources`,
  `readcache`, `pipeline_status`, `mcp_server`, `console_control`): they are the old console, not the framework.
- **Programs it starts by path without importing them**: `deploy/claude-headless.sh`, `deploy/pipeline-step-exit.sh`,
  `deploy/lander/run.mjs`, `deploy/lander/fix-pr.mjs`, `deploy/lander/settings.mjs`,
  `deploy/expected-state/expected-state.mjs`, `deploy/expected-state/watchdog.mjs`, `deploy/gate-drill/drill.mjs`,
  `deploy/claude-loop/loop.mjs`, `deploy/pipeline-status/core.mjs`, `framework/cli/main-hold.mjs`,
  `framework/cli/data-call.mjs`, `framework/cli/build-origin.mjs`, `framework/cli/build-queue.mjs`,
  `framework/cli/pipeline-cli.mjs`, `framework/cli/github-token.mjs`. They are all in the same commit
  (`git show b55cb0029:<path>`); a later step that needs one brings it over the same way and adds it to the manifest.
- **What changed after this commit.** The plugin lived for seven more days: 49 of its files changed between this
  commit and its removal (the main hold asked before anything pulls main, "the next build starts only when the
  previous one has completely landed", one rule for emergency builds, the Landing PRs panel). None of that is in this
  copy. Brett named this commit; the later history is `git log b55cb0029..08d716f30^ -- apps/console-web/plugins/build-orchestrator`.

The list of what this pipeline did that today's does not is in `_claude/builds/reports/p-6b7a96df-splitter-move.md`.
