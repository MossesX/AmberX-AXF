# Build Studio: rules in a table — build log

Branch `claude/build-studio-rules-table`. Hand build (Opus 5.5). Brief: Brett, voice, Dec 12 2026: "I want to build the
rules in a table." Few rules; Brett adds the rest himself.

## NEEDS BRETT

(nothing yet)

## Goals (re-read every 20 min and before every commit)

1. Rules table in Build Studio's one store (Postgres): id, title, text, why, appliesTo (all / ui / server / data, open), on/off, order, created/updated, updatedBy. Only on rows count.
2. Rules tab: same grid style (three-line rows, hide/sort columns, Eastern dates); add / edit (multi-line, wraps) / reorder / on-off / delete with undo; right-click = target's actions only; every action a console-control@1 command.
3. Builds read it: PIPELINE.md + typed interface get a `rules` part; one read function; the stub adapter includes the rules in every step's brief.
4. Seed exactly one rule, "Every action is a command" (UI builds); CI check for console UI actions without a command (reuse console-control's checks if they cover it).
5. Tests (CRUD, on/off by scope, contract includes rules, idempotent seed), CI green; report `_claude/builds/reports/build-studio-rules-table.md`.

## Log (UTC)

- 06:22 — Started: read Claude settings, Build Studio's server/web/PIPELINE.md. Why: orient. Result: store is one document (build_studio_items/_steps) + archive table; next: design the rules rows.
- 06:24 — New CI check framework/cli/check-action-commands.mjs (menu / row / context-menu actions must name a registered action = a console-control function). Why: goal 4; console-control's checks cover buttons, toolbars, app menu but not in-page menu items. Result: found 4 dead Build Studio right-click items (Send to… used 'build-studio.arrow-right', Show used 'build-studio.sliders'; icon names in place of verbs) — fixed to send / filter; 0 findings left, no baseline needed.
- 06:28 — Server: rules.py (rows, order, on/off, open scopes, undo, idempotent seed that never revives a deleted seed, rules_for = the one read, brief), routes rules / rules/brief / rule-add|edit|on|scope|move|remove|undo / rules-seed, voice (new rule, turn on/off rule, delete rule, undo rule), build-studio@1 rules(); plans get scopes; pipeline.for_pipeline puts rules + every step's brief on accept() and pipeline/next; stub keeps rule ids on build.pipeline; axf-data table build_studio_rules (rules list of the same DocTable). Why: goals 1, 3. Result: test.py all ok (local + cutover). Goals re-read: on track; next web Rules tab.
- 06:33 — Web: Rules tab (rules.tsx: grid with #, Rule, Applies to, On, Updated, Created; editor with on switch, title / rule / why (wrapping), Applies to checkboxes, earlier / later, delete + undo), Rules toolbar asset, right-click on a rule (edit, on/off, Applies to ▸, Move ▸, copy, delete) + Rules background menu, 11 build-studio.rule-* / new-rule / scope actions, plan editor 'Kind of build' scopes; PIPELINE.md rules part, pipeline.ts BuildRule + brief, README; help for 4 new controls. Why: goals 2, 3. Result: tsc clean; action-commands, console-control, toolbars, theme, controls, chrome, page-toolbars, help, data-tables, json-data-writes, plugin-commands all green. Goals re-read: on track; next menu-reach, wider CI sweep, shots, report.
- 06:34 — Committed 8364ea89c, pushed, opened PR #1175. No pull_request run started (broker push); dispatched android.yml once on the branch. Why: goal 5 (CI green). Next: screenshots + UI Review while CI runs.
- 06:37 — Shots (vite preview + mocked state from the real model code): rules grid, editor, right-click, phone, plan 'Kind of build'; saved to the report folder and sent to UI Review (single option: same grid style Brett asked for). Next: CI result, report.
- 06:38 — Report written (_claude/builds/reports/build-studio-rules-table.md, shots), decision + STATUS lines, THREADS PR #1175. Re-read goals before commit: 1-5 covered; seeding the live table waits for the deploy. Result: lifecycle clean.
- 06:51 — CI red on 8364ea89c: check-page-toolbar-voice (voice inventory missing the new Rules toolbar's buttons). Fixed with --write (fixtures/page-toolbar-voice.json, 112 phrases). Ran the rest of that CI step locally: only local-env failures (ESM module paths, no react for check-windows, untracked hub-synced _claude files for settings-open). Pushing + one dispatch.
- 07:12 — Merged #1175 (8b257dbb1, CI run 48943912491 green). /opt/axf reset to origin/main; axf-data backup 07:10Z verified; rebuilding axf-data (install-data.sh) for build_studio_rules, then axf-console-update.
- 07:19 — Deployed: axf-data rebuilt (build_studio_rules live), console rebuilt via install-console.sh; Build Studio routes 200, no errors in the log, bundle has the Rules tab. Seeded the live table: 1 rule added, second seed added 0; Postgres has the one row. Signed-in browser check not possible headless (hub login). Done.
