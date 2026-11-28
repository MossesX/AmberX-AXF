# Plugin removal check, part 3: AI features

Build `plugin-removal-check`, step s3. Report only: no code, data or plugin was changed.

Plugins audited: `ai-assistant`, `feature-assist`, `feature-matrix` (all under `apps/console-web/plugins/`).
Checked against `main` as of commit `96e5dfb33`.

## Verdicts

| Plugin | Verdict | What depends on it (outside its folder) | What to move or fix first |
|---|---|---|---|
| `ai-assistant` | **MOVE FIRST** | It is the only provider of the model service `axf.llm@1`. Five plugins that are not on the removal list call it: `systems-check` (Claude credits check, AI connection test, Mosses fix tasks, routine, what's new summary, key help), `claude-badge` (the Claude banner badge), `wake-listener` (Claude voice mode), `maintenance` (deep mode), `agent-manager` (model source, has its own fallback). Also: the action `ai-assistant.open` is called by `agent-voice` and by the console's own context menu; `systems-check` opens its settings tab by name; one `systems-check` self-test asserts the folder exists; `KNOWN_BANNERS` in the console lists it. | Move the `axf.llm@1` provider (the `LlmService` class, the provider-profile store with stored keys, usage counting, and the Providers / setup wizard settings panels) to `ai-keys`, which is kept, already owns the keys (`axf.ai-keys@1`) and already imports the same framework engine. Migrate `config.json` (profiles and keys) with it. Then fix the five named references listed under "Must change in the removal build". The chat itself (page, dialog, conversations, live sessions, hub-user chat page) has no kept consumer and can go. |
| `feature-assist` | **SAFE** | Nothing. No import, route call, action, service, setting or data file is used by other code. It only fills two slots in the Plan view, which render empty without it. | Nothing to move. Tidy-up only (see below). Remove it before or together with `ai-assistant`: it is a consumer of `axf.llm@1`, not a provider. |
| `feature-matrix` | **SAFE** | Nothing kept depends on the plugin folder. The contract and Apply engine it uses live in `framework/plan/` and stay. One nav link to its page sits in `build-breaker`, which is also on the removal list. | Nothing to move. Do not delete the framework engine, its check or its fixture with the plugin: CI and the orchestrator test use them. Regenerate the voice toolbar fixture in the removal build, or CI fails. |

## ai-assistant: evidence

### The blocker: `axf.llm@1`

Provider (only one in the repo):

- `apps/console-web/plugins/ai-assistant/server/__init__.py:173` `class LlmService` (`profiles`, `complete`, `credits`, `embed`)
- `apps/console-web/plugins/ai-assistant/server/__init__.py:252` `plugin_services.provide("axf.llm@1", LlmService(), FOLDER)`

Consumers in kept plugins, and what happens to each when the service is gone:

| Consumer | File:line | Without the service |
|---|---|---|
| `systems-check` Claude credits check | `systems-check/server/checks.py:213`, `:218` | Drops to an info line "The AI assistant isn't installed". Credit detection and the auto-switch between Claude keys stop. |
| `systems-check` AI connection test | `systems-check/server/__init__.py:591` | 409 "Install the AI assistant first" (`:588-590`). |
| `systems-check` key help steps | `systems-check/server/__init__.py:659` | 409, Claude isn't connected. |
| `systems-check` AI requirement status | `systems-check/server/derive.py:250`, `:265-267` | `ok` is false: every AI switch in the systems check is off. |
| `systems-check` Mosses fix tasks | `systems-check/server/mosses.py:156-157` | Refused: "Mosses needs a model: install the AI assistant". |
| `systems-check` routine | `systems-check/server/routine.py:245` | Raises "AI needs the AI assistant and the Mosses agent installed". |
| `systems-check` what's new summary | `systems-check/server/whatsnew.py:70` | Same refusal. |
| `claude-badge` Claude badge | `claude-badge/server/__init__.py:78-81` | Badge reports "The AI assistant isn't installed or enabled" on every load. |
| `wake-listener` Claude mode | `wake-listener/server/__init__.py:99`, `:202`; `wake-listener/server/claude_intent.py:248-250` | Falls back to offline matching, reason `no-llm`. |
| `maintenance` deep mode | `maintenance/server/profiles.py:26`, `:61-63` | Deep (AI) re-judging unavailable; Basic still works. |
| `agent-manager` model source | `agent-manager/server/llm.py:28-30`, `:42`, `:69` | Uses its own minimal client if a key is set there; otherwise "no model is configured". |

All five declare it optional, so nothing crashes: `systems-check/plugin.json:25`, `claude-badge/plugin.json:23`, `agent-manager/plugin.json:20`, `ai-keys/plugin.json:20`. The features above go dark instead.

Why `ai-keys` is the right home:

- The engine is already framework code, not plugin code: `framework/python/axf/assistant_host/` (providers, sessions, safety), tested in CI at `.github/workflows/android.yml:411`. `LlmService` is an 80-line wrapper over it.
- `ai-keys` already imports that engine (`ai-keys/server/__init__.py:201`, `:761`) and already provides the key ring the service reads (`ai-keys/server/__init__.py:1104`; used at `ai-assistant/server/__init__.py:73`, `:201`).
- `LlmService.settings_tab` (`ai-assistant/server/__init__.py:176`) is how the systems check finds where providers are picked (`systems-check/server/checks.py:214`), so the new home only has to set that attribute to its own tab.

What moves with it:

- `LlmService`, `_credit_state`, `_NO_CREDIT`, `CLAUDE_PROTOCOLS`: `ai-assistant/server/__init__.py:171-252`
- The profile and usage parts of `ai-assistant/server/store.py` (`load_config`, `public_config`, `get_profile`, `set_default_profile`, `add_usage`, `record_test`)
- The Providers panel and setup wizard from `ai-assistant/web/settings.tsx` (registered at `ai-assistant/web/index.tsx:76-77`)
- Data: `.axf-console/plugins/ai-assistant/config.json` (provider profiles, stored keys, default profile) and `usage.json`. `uninstall.mjs --data` deletes these (`ai-assistant/uninstall.mjs:4`), so migrate before uninstalling.

### Must change in the removal build

| What | File:line | Why |
|---|---|---|
| `ai-assistant.open` dispatched by a kept plugin | `apps/console-web/plugins/agent-voice/web/index.tsx:93` | "Talk to <agent>" opens the assistant chat, then sends `axf:assistant.focus` (`:96`). With no chat this does nothing. Either drop the talk actions or point them at whatever replaces the chat. The event bridge is documented in `agent-voice/web/bridge.ts:1-13`. |
| Console context menu item "Ask the assistant" | `apps/console-web/src/assets/context-menu/amber.json:107-111` | Dead menu item. |
| Settings tab opened by name | `apps/console-web/plugins/systems-check/web/FixHelp.tsx:124` | `settings.open:ai-assistant` becomes a dead button; point it at the new provider tab. Help target at `systems-check/help.json:16`. |
| Self-test asserts the folder | `apps/console-web/plugins/systems-check/test.py:80`, `:87` | Asserts a `plugin:ai-assistant` check exists. This test runs in CI through the glob at `.github/workflows/android.yml:465-470`, so CI goes red until it names another plugin. |
| Banner seed list | `apps/console-web/src/lazyEngine.ts:55` | `scripts/lazy-loader-check.mts:86` fails with "KNOWN_BANNERS names a plugin that no longer exists". That script is not in the CI workflow, but it fails when run by hand. |
| Help entry for the page | `apps/console-web/src/assets/help/console.json:210-215` | Help for a view that no longer exists. |

### Goes with the plugin, no kept consumer

- `axf.live-sessions@1` (`ai-assistant/server/__init__.py:262`): only consumer is `activity` (`activity/server/__init__.py:49`, `:82`; `activity/plugin.json:20`), which is on the removal list and treats it as optional.
- Action `ai.chat.start` (`ai-assistant/web/index.tsx:53`): no dispatcher outside the plugin.
- Routes under `/api/plugins/ai-assistant/` (`ai-assistant/server/__init__.py:810-1345`, 39 routes): no caller outside the plugin. `framework/core/assistant.ts:451` only names the path in a comment as an example base URL.
- Hub-user chat page `/api/plugins/ai-assistant/app` (`ai-assistant/plugin.json:69` `wallUsers`): hub users lose it. The deploy side is generic and names no plugin (`deploy/install-console.sh:207`, `framework/deploy/axf-deploy.sh:141-146`, `apps/console-web/server/main.py:1472`).
- Auto commands (`ai-assistant/plugin.json:34`): the only outside reference is a home card suggestion, `framework/core/engines/card-rules.mjs:426`, second candidate after `agent-swarm` for "Agent spend today". Harmless to leave; if the line is removed, the baked copies in `apps/*/src/axf/core/engines/card-rules.mjs` and the card fixture need regenerating.
- MCP tools: none registered on the console MCP server. The tools in `ai-assistant/server/tools.py` are used only inside its own chat.
- Postgres: no tables. Everything is files under `.axf-console/plugins/ai-assistant/` (`ai-assistant/server/store.py:33`).
- Notify types: none.

### Mentions that are not dependencies

- Fakes or comments only: `activity/test.py:261`, `claude-badge/server/__init__.py:40`, `crew-live/test.py:43`, `phone-connect/shots.mjs:51`, `apps/console-web/server/plugin_services.py:8`, `framework/spec/check-card.mjs:143`, `agent-manager/test.py:28` (sets `AXF_AI_ASSISTANT_DIR` for a temp folder; the test uses a fake `axf.llm@1` at `:77`).
- Baselines that only shrink (a missing file passes): `framework/spec/json-data-writes.baseline.json:10`, `framework/spec/token-manifest-baseline.json:5`.
- Wording: `agent-manager/web/settings.tsx:45`, `agent-manager/web/forms.tsx:274`, `agent-manager/web/views.tsx:50`, `:378` say "AI assistant" in labels; `framework/catalog/status.json:988`, `framework/plan/plan.json:13680` and `tracker.json:2704` name it as the host of the assistant runtime in a note.
- Framework pieces that stay: `framework/core/assistant.ts` (assistant@1 contract and client), `framework/python/axf/assistant_host/`, `framework/python/axf/contracts/assistant.py`, `framework/react/components/Markdown.tsx`.

### Not found

The step brief mentions an "ai-assistant queue-run test". No test by that name exists outside the plugin. The only match is inside the plugin's own `test.py:792-805` (chat-mode cases that use the phrase "check the build queue"), which goes with the folder.

## feature-assist: evidence

- No file outside the folder names it except one baseline and one demo script: `framework/spec/token-manifest-baseline.json:8` (shrinks safely), `apps/walkthrough-studio/src/studio/seed.ts:130` (a walkthrough step that clicks "Describe a feature"; remove that step).
- Slots it fills are offered by the console and render nothing when empty: `apps/console-web/src/views/Plan.tsx:179` (`plan.top`), `:339` (`plan.feature`). `fable-rebuilds` also fills `plan.feature` (`fable-rebuilds/web/index.tsx:61`), independently.
- It provides no service. It consumes `axf.llm@1`, `axf.agents@1`, `axf.containers@1`, `axf.snapshots@1` and `axf.build-dispatch@1`, all optional (`feature-assist/plugin.json:12`; `feature-assist/server/__init__.py:81-97`, `:330`).
- Routes: only its own web part calls them (`feature-assist/web/api.ts:17`).
- Data: `.axf-console/plugins/feature-assist/builds.jsonl` only (`feature-assist/server/__init__.py:40`). Features it already wrote to the plan and the pending list stay (`feature-assist/uninstall.mjs:6`). No Postgres tables, no notify types, no MCP tools, no CI step of its own (its `test.py` is picked up by the glob at `.github/workflows/android.yml:470` and disappears with the folder).

## feature-matrix: evidence

Stays (framework, not the plugin):

- `framework/plan/feature-matrix-core.mjs`, `framework/plan/feature-matrix-apply.mjs` and their `.d.mts` files
- `framework/spec/check-feature-matrix.mjs`, run in CI at `.github/workflows/android.yml:90`
- `framework/spec/fixtures/feature-matrix.json`, also read by `apps/console-web/plugins/build-orchestrator/test.mjs:145-146`
- The `skip` and `fm` fields the Apply engine writes are plain data fields in kept cores: `build-orchestrator/web/orchestrator-core.mjs:109`, `framework/plan/pending-core.mjs:46-47`, `framework/plan/build-queue-core.mjs:169`, `codebase-changes/changes-core.mjs:108`. They need no change.

Tidy-up in the removal build:

| What | File:line | Why |
|---|---|---|
| Voice toolbar fixture | `framework/spec/fixtures/page-toolbar-voice.json:456-473` | Three phrases for the `feature-matrix` toolbar. `framework/spec/check-page-toolbar-voice.mts:77` compares the fixture to the live toolbar assets and runs in CI (`.github/workflows/android.yml:333`). Regenerate with `--write` or CI fails. |
| Nav link | `apps/console-web/plugins/build-breaker/web/buildMenu.ts:17` | `nav:feature-matrix` goes dead. `build-breaker` is on the removal list too; only matters if it is kept. |
| Help entry | `apps/console-web/src/assets/help/console.json:162-167` | Help for a view that no longer exists. |
| Baselines | `framework/spec/json-data-writes.baseline.json:31`, `framework/spec/pipeline-status-file.baseline.json:10`, `framework/spec/token-manifest-baseline.json:8` | All three only shrink; a missing file passes. Run each check with `--update` to lock the lower count in. |

Other facts:

- Row button and right-click entry on the builds grids are registered by the plugin itself (`feature-matrix/web/index.tsx:16`, `registerRowHook`); they vanish with it and no grid names it.
- Routes under `/api/plugins/feature-matrix/`: only its own web part calls them. Its server shells out to its own CLI (`feature-matrix/server/__init__.py:29`, `:39`); nothing else runs `matrix.mjs`.
- It consumes `axf.changes@1` (optional, `feature-matrix/server/__init__.py:64`, `:122`) and provides no service.
- Data files: `_claude/builds/matrices.json` and `_claude/builds/profiles/all/matrices.json`. Both hold 2 matrices, last updated Oct 29 2026, so the feature has not been used for a month. Uninstall leaves them (`feature-matrix/hooks.mjs:2-4`); the only other code that touches them is the one-time folder move in `framework/cli/profiles.mjs:114-115`. Delete them by hand in the removal build if wanted. The data folder `.axf-console/plugins/feature-matrix` holds only Apply reports and a mirror.
- No Postgres tables, no notify types, no MCP tools. `ui-review/packs/index.json` carries 18 old review entries named "Feature matrix"; they are history, not a dependency.

## Notes for the removal build

- Order: `feature-assist` and `feature-matrix` can go any time. `ai-assistant` goes only after `axf.llm@1` is served from `ai-keys` and the Claude badge, systems check and voice Claude mode have been confirmed working against the new provider.
- Each removal also has to refresh the generated registries that every plugin appears in: the glossary catalog (`node apps/console-web/plugins/glossary-index/catalog.mjs --check` runs in CI at `.github/workflows/android.yml:238`), the help coverage and the token registry fixture. These were not run here because this step changes nothing.
- Doc lines outside each folder are marked for the uninstaller and listed in each `plugin.json` under `lifecycle.mentions`; `uninstall.mjs --all` removes them.
