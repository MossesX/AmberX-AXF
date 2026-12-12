# Passes dialog build log (branch `claude/passes-dialog-2`)

NEEDS BRETT: nothing yet.

Each line: time (UTC) · what · why → result.

- 2026-12-12 06:25 · read the removed gate plugin at `68d64616b` (approval-core, approval-rules.mjs, HubPasses, PassesTab, passesState) and token-control's pass routes · reuse, don't duplicate → plan: a new `passes` plugin; veto passes through the `control@1` capability (token-control provides it, no folder names), axHub passes through the console's hub-pages relay (`@console/hubPages`), approval rules ported from approval-core with an on/off state per rule.
- 2026-12-12 06:27 · decided where the on-screen button goes · the console hides its toolbar by default and app-wide buttons (alerts bell, badges) sit on the banner → Passes button + count go on the banner (action-button + counter assets, attachToBanner, movable with the banner's Move like the bell).
- 2026-12-12 06:34 · wrote the plugin (rules-core.mjs, rules.mjs, server/__init__.py, web/{core,state,ctx,PassesDialog,index,menu}.tsx, passes.css, plugin.json, install/uninstall/hooks) · Goals 1-4 → console tsc clean (only the pre-existing generated inventory.json miss). Veto grant from an action goes with the console token (becomes a request for Brett); only a tap in the dialog goes on his session. axHub pass grant is personOnly.
- 2026-12-12 06:35 · next: tests (core ops, rules CLI vs a fake hub incl. the browser PUT, server routes with a fake control@1, hook on the banner) · Goal 5.
- 2026-12-12 06:37 · tests: test.mjs (core + rules CLI vs a fake axHub, save PUT on the session) and test.py (server routes over a fake control@1, hook check) · Goal 5 → 63 checks pass.
- 2026-12-12 06:40 · plugin checks (plugins, plugin-commands, lifecycle, theme, controls, toolbars, console-control, settings-iface, token registry, help coverage, menu-reach, json-data-writes) · CI parity → toolbars wanted a page-scoped toolbar asset (added `assets/toolbar/passes-dialog.json`, drawn by PageToolbar); token list + settings default generated; the folder name `passes` collided with the word in other plugins' code in the lifecycle scan → renamed the folder to `passes-dialog` (id, data folder, CSS prefix follow; dialog id and actions stay `passes`).
- 2026-12-12 06:42 · screenshots (vite preview, mocked API) · see it work → first shot opened full-page: `opens: "main"` → set `"opens": "dialog"`; now a small dialog on desktop and phone, row right-click shows only that rule's actions, banner shield shows the count (2). On the phone the shield sits in the banner's overflow.
- 2026-12-12 06:45 · docs: plugins README, STATUS, THREADS row, CI step in android.yml (all marked) · lifecycle rules → next: report, commit, PR.
- 2026-12-12 06:44 · report written, shots filed in UI Review → Screenshots (group Passes dialog), lifecycle + uninstall dry run clean · commit + PR next.
