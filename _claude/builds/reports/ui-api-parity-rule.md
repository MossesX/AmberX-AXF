# Every UI is fully API-controllable (`ui-api-parity-rule`)

Build `ui-api-parity-rule` (All, Opus). Retry attempt 1 (done-means-merged@1), Nov 29 2026, branch
`claude/ui-api-parity-rule`, rebuilt on current main.

## Brett said (verbatim)

> Standing rule: anything with a UI must have API functions that can do everything the UI can (open, read state, every action, every setting). Voice control is the app's main selling point and rides on this.
>
> 1. Orchestrator: every brief it writes for a build that touches UI includes this requirement explicitly (brief template + brief writer). Keep it short.
> 2. CI check: every registered UI asset/control/plugin view maps to API operations covering its actions and settings; fail when missing; report gaps.
> 3. Audit: list every existing UI lacking full API coverage, starting with the glossary/index Demonstration Designer and Book Builder; fix those two here, add the rest as pending builds.
> 4. Deep link per plugin view (URL that opens it) so agents can open any UI on the phone.

## Why a rebuild

PR #393 (Nov 8) was closed without merging and its branch deleted. It sat on top of `full-api-control`, which also never
landed and is being rebuilt in another slot right now. Main has moved 11,000+ commits since. Most importantly
console-control@1 landed (Nov 13): every control has an address, and `?axf-open=<address>` deep links already exist.
So this attempt keeps #393's design but fits it to main:

- **No second deep-link scheme.** #393's `deep-link@1` (`?axf-view=`, `axf-do=`) would have clashed with main's
  `?axf-open=`. Deep links are now main's console-control addresses; this build adds what was missing: dialogs
  (`?axf-open=dialog:<id>`), a link for every plugin settings tab, and a listing of every link.
- **No dependency on `full-api-control`.** The parity check carries its own control scanner (same label rules as
  #393's `api-coverage.mjs`, so its maps stayed valid). It doesn't touch `api-browser`, `console-commands` or
  `actions.ts`, which the parallel `full-api-control` session is rewriting.
- **The brief rule already existed.** Main's build rule `api-everything` (`API_RULE`) goes into every brief and step brief.
  This build adds the parity check to its text instead of a second rule.

## What changed

**1. Briefs.** `API_RULE` (`build-orchestrator/web/orchestrator-core.mjs`) and the `api-everything` rule in
`_claude/builds/build-rules/seed.json` now end with: map each view and dialog in plugin.json `ui` (open = `?axf-open=view:<id>`,
state, each control → op); `node framework/cli/ui-parity.mjs check` must pass. The brief template takes its rule text
from the build rules store (see its own comment), so it needs no edit. After this merges, the live store's
`api-everything` rule gets the same text (Build rules tab or `gate build_rules_edit`). It isn't done before the merge
because sessions on other branches would be told to run a check they don't have yet.

**2. CI parity check (ui-api@1)**: `framework/cli/ui-parity.mjs`.
- Each console plugin's `plugin.json` gets a `ui` block mapping every view, dialog and settings tab (`settings:<tab>`):
  `files`, `state` (refs that read what's on screen), `actions` (control label → op), `uiOnly` (label → why no op).
- Refs: `<command>`, `<plugin>/<command>`, `action:<id>`, `value:<setting key>`, `view:`, `dialog:`, `settings:`,
  and new `control:<address>` (a console-control target with a `state` read, verified in the plugin's sources).
- A ref that names nothing is an error.
- The console's own screens and the framework React layer and libs are areas too (map file `framework/spec/ui-api-map.json`,
  none yet).
- `check` fails on errors, on a new UI with any gap, on an area whose gaps rise past `framework/spec/ui-parity-baseline.json`
  (it only comes down), and on a mapped view that isn't full.
- Also `gaps [area]`, `show <area>`, `audit`, `links`, `write-baseline`.
- Schema: `plugin.schema.json` → `ui` (copied into the four app bakes that matched main's framework copy, lock hashes updated).
- CI: `android.yml`, next to the console-control check.

**3. Audit + the two fixes.** `_claude/builds/reports/ui-api-parity-rule/audit.md`: 72 of 74 UI areas lack full parity,
2,797 gaps. At full parity now:
- `glossary-index`: the Demonstration Designer view and the Book Builder, plus the glossary page, both dialogs and the
  settings tab. #393's work applied cleanly: `demo-new` / `demo-change` ops, on-screen state as setting keys,
  `demo.*` / `book.*` voice actions, every control mapped. Re-fitted to main: a renamed button, three tab rows the
  new scanner sees, the settings tab.
- `demonstration-designer`: the newer standalone Designer that replaced the glossary's view on main. Its commands
  already covered every action. Added: a console-control state target `view:demonstration-designer/panel:pitch`
  (topic, length, voice, pace, open pitch, stage), aria-labels on two row buttons, and the full map.

The rest: the six Nov 8 pending builds (`ui-api-parity-builds` / `-agents` / `-console` / `-look` / `-media` /
`-framework`) still cover their areas. The 19 areas none of them names (plugins added since) went into a new pending
build, `ui-api-parity-newer-plugins` (19 steps, Opus, ~6 h).

**4. Deep links.** Every plugin view, dialog and settings tab has a URL (`node framework/cli/ui-parity.mjs links
[--base=https://…]`), opened by main's `?axf-open=` handler (`src/native/axfNative.ts`, also reached by the Android
shell's `axf-console://open/<target>`). One fix: `isAddress` treated `dialog:<id>` as an address with an unknown kind,
so a dialog link failed. `dialog` now goes to the runtime's `dialog` action (`nativeRules.mjs` `ACTION_KINDS`, test added).

## Contracts

- New: ui-api@1 (plugin.json `ui`), ui-parity-baseline@1. No asset type, fixture, engine or Kotlin change.
- Changed: `nativeRules.isAddress` (`dialog:` is an action). The Android shell passes the target through unchanged,
  so it has no twin to port.

## Tests

| Check | Result |
|---|---|
| `framework/spec/check-ui-parity.mjs` (new) | 31 passed |
| `framework/cli/ui-parity.mjs check` (new) | ok |
| glossary-index `test.mts` | pass (incl. the two ui-api@1 tests from #393) |
| demonstration-designer `test.mjs`, both `toolbar.test.mjs` | pass |
| `src/native/nativeRules.test.mjs` | 11 passed (+1 assert) |
| build-orchestrator `pipeline.test.mjs` | 71 passed |
| plugin-commands, gate api-parity, console-control, toolbars, chrome-assets, theme, glossary catalog `--check`, plugin-lifecycle (both), control-inventory `--check`, console `tsc --noEmit` | green |

Not mine, red on main too: `build-orchestrator/test.mjs` fails its first store assertion with or without this change
(it reads the live builds store).

## UI Review

No new look. Two aria-labels and a non-visual state target. Nothing submitted.
