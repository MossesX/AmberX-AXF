# The API controls everything in the console

Build `full-api-control` (All builds, Opus). Built Nov 7 2026, landed through a fresh PR on Nov 29 2026.

> The API controls EVERYTHING in the console. Rule: the API (control@1 / MCP / CLI / voice) must be able to do anything
> Brett can do by hand in the console and every plugin. Today it can't (e.g. it can open a terminal tab but can't type in it).

Addendum 1: a real, polished API Browser plugin listing every API path, with Grid / Tree / Cards / Coverage views, a
Try it panel, and three looks to UI Review.

## Why it took a second landing

The Nov 7 work rode on PR #393 (branch `claude/ui-api-parity-rule-r3`, together with `ui-api-parity-rule`). That PR was
closed unmerged on Nov 12 and its branch deleted, so none of it reached main. On Nov 13 console-control@1 landed
(build `full-api-and-voice-control-of-the-entire-console-every-tab-screen-setting-bu`, PR #556): one address for every
screen, tab, setting, button, function, plugin, grid row and build step, ten verbs, the same over REST, MCP, CLI and
voice, and a coverage ratchet in CI. That covers what this build's `console.values` / `console.elements` targets and
`api-coverage.mjs` audit did, so the retry recovered the commits from the PR's head ref and carried only what main still
lacked, rebuilt on console-control@1:

| Nov 7 commit | Landed as |
|---|---|
| Terminal: the API types into a tab | carried as is (conflicts resolved against console-control@1) |
| control@1 `console.values` + `console.elements` | dropped: console-control@1 `set` / `press` / `state` / `list` do it |
| CI lock on UI elements without an API path (`api-coverage.mjs`) | dropped: `check-console-control.mjs` and its ratchet do it |
| API Browser plugin + registry | carried; the registry is rebuilt on console-control@1 (below) |
| Three looks to UI Review | already decided: item `r-20261107-e7b50396` approved by Brett on Nov 10 (no single pick, so the first look, top tabs, stays the default) |

## What was built

- **The API types into the Terminal.** `console-terminal` plugin commands (REST `/api/control/console-terminal/<cmd>`,
  MCP `console-terminal_<cmd>`, CLI `axf console-terminal <cmd>`): `open-tab {target: console | vps | container:<name> |
  build:<axf-name> | attach:<tmux>}`, `type {id, text, enter?, cps?, wait?, timeoutS?, quietMs?}` (answers what was
  typed, the output, the screen), `keys {id, keys}` (enter, tab, esc, arrows, f1–f12, ctrl-/alt-<key> …),
  `screen {id, lines?}`, `close-tab {id, kill?}`, `tabs`. The server owns the session; the open console gets
  `terminal.show` (navigation only) and attaches a tab to the same session, so Brett sees every character as it is typed
  at the *Typing speed* setting (`typeCps`, 1–400, default 30; Settings → Plugins → Terminal). Writes follow the plugin
  command policy (a remote write waits out the axHub veto); `screen` and `tabs` are instant reads.
- **`console open terminal` works.** An action can name the window screen it opens (`ActionMeta.screen`); the console
  catalog lists it as a screen and the console runs that action to open it.
- **API Browser plugin** (`apps/console-web/plugins/api-browser`), view `api-browser`, from one generated registry
  (`framework/cli/api-registry.mjs`, api-registry@1): 1843 API paths today (control@1 150 incl. every console-control@1
  verb, plugin reads and commands 1489, MCP tools 69, REST routes 106 incl. the mounted routers such as
  `/api/console-control/*`, CLI 29), each with what it does, its input schema, its policy (instant 958, veto 799,
  confirm 83, Brett's tap 3), REST + MCP + CLI names, the UI elements it reaches (their console-control@1 addresses) and
  its docs.
  - Views on a framework TabGroup (`api-browser.views`) drawn from one of three tab-group look assets: **Grid** (sort,
    filter by kind and policy, search), **Tree** (Dev Console › plugin / control domain / MCP area › kind › path),
    **Cards**, **Coverage**.
  - **Coverage**: every element of the console-control inventory with its address (896 covered, 14 Brett's tap only),
    and in red every control `check-console-control.mjs` finds without one (370 hand-drawn buttons today, each with its
    file:line and the fix). The ratchet in CI only lets that number come down.
  - **Try it**: fill the input (prefilled from the schema), run it. Reads and navigation run at once; a change asks
    once; a delete or reset answers with its confirm token and runs on the second press; Brett-only paths say so and
    don't run. control@1 and plugin commands go through `POST /api/control`, REST entries to their own path, with the
    console's own session, so the policy is the one any click in the console gets.
  - Page toolbar from the `api-browser` toolbar asset (Make it again, Show gaps); the filter row is a `role="search"`.
  - Settings (`GET|PUT /api/plugins/api-browser/settings`): default view, look, whether Try it may run writes.

## Checks

- `python3 apps/console-web/plugins/api-browser/test.py` (24) and `test.mts` (7)
- `python3 apps/console-web/plugins/console-terminal/test.py` (163), `npx -y tsx framework/spec/check-console-commands.mts` (128)
- `check-console-control.mjs`, `check-toolbars.mjs`, `check-chrome-assets.mjs`, `check-theme.mjs`,
  `chrome-settings.mjs check`, `check-plugin-pages.mjs`, `check-plugin-settings.mjs`, `plugin-commands.mjs check`,
  glossary `catalog.mjs --check`, `help-coverage.mjs`: all pass
- `tsc --noEmit` and `vite build` of the console: pass

## Left for later

- The 370 hand-drawn buttons without a `data-axf-target` (console-control's existing ratchet) are the remaining gaps;
  each shows in the Coverage view with its fix.
- `ui-api-parity-rule` also pointed at PR #393. Its work (deep-link@1, the ui-api@1 parity check, Demonstration
  Designer and Book Builder at full parity) is not carried here: deep-link@1 is a new cross-port engine contract, which
  goes through its own build on the retry ladder. A note on that build says so.
- Kotlin twin of `ActionMeta.screen`: deferred (PORTING.md).

Shots of the three looks and the four views (Nov 7): [`full-api-control/shots/`](full-api-control/shots/).
