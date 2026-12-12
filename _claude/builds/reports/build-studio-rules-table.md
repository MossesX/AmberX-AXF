# Build Studio: rules in a table

Brett, Dec 12 2026 (voice), after asking whether a rule must make every screen's actions reachable as commands:
"Yeah, I want to build the rules in a table." Few rules (the old setup's "80 something" were bloat); he adds the rest
himself. Hand build (Opus 5.5), branch `claude/build-studio-rules-table`, PR #1175. Log:
`_claude/memory/docs/build-studio-rules-table-log.md`.

## What was built

| Goal | Result |
| --- | --- |
| 1. Rules table | One row per rule in Build Studio's one store (the same document as the plans; axf-data table `build_studio_rules`, rows in order, the undo list and seeded ids in `store_heads`): id, title, rule text, why, applies to (`all`, `ui`, `server`, `data`; contract.json → `ruleScopes`, an open list: any short slug is a scope), on / off, order (its place in the table), created / updated (Eastern in the page) with who. Only rules that are on count. Model: `apps/console-web/plugins/build-studio/server/rules.py`. <!-- axf-plugin:build-studio --> |
| 2. Rules tab | Fourth tab of Build Studio. Same grid as Plans: three-line rows (#, Rule, Applies to, On, Updated, Created; hide and sort columns, remembered), drag to reorder. Editor beside it (under it on a phone): on switch, title, rule and why as wrapping multi-line boxes, Applies to checkboxes, Earlier / Later, Delete with undo. Page toolbar asset `build-studio-rules` (New rule, Undo delete, Rules that are off, Reload). Right-click a rule: Edit, Turn on / off, Applies to ▸, Move ▸, Copy text, Delete; on the empty background: New rule, Undo, show off rules, Reload. |
| 3. Builds read it | `rules.rules_for(doc, scopes)` is the one read. `pipeline.for_pipeline(item, doc)` hands the adapter every build with `rules` (on, in order, for its scopes) and a `brief` on every step (the rules as numbered text, then the step). Used by `accept(item)` on send-to-queued, `GET pipeline/next` and `build-studio@1.next()`. The stub adapter answers with the rule ids it got (kept on `build.pipeline.rules`, note "Waiting for pipeline · N rules in every step's brief"). PIPELINE.md → "The rules" and `web/pipeline.ts` (`BuildRule`, `QueuedBuild.rules`, step `brief`) are the contract. A plan names its kind of build (`scopes`: plan editor "Kind of build", plan right-click, action `build-studio.scope`); none picked = every rule that is on. |
| 4. Seed + CI check | Exactly one rule, seeded by `POST rules-seed` (idempotent; a seeded rule Brett deletes stays deleted). New CI check `framework/cli/check-action-commands.mjs` (android.yml): every menu, right-click and row action in the console's code and menu assets must name a registered action, i.e. a console-control `function:<id>`. console-control's own checks cover views, settings, toolbars, grids, buttons and the app menu, not in-page menu items, so this one is new, not a duplicate. |
| 5. Tests | `test.py` (local + cutover on in-process axf-data): CRUD, order, on / off, scope filtering (UI build, server build, no scopes), undo, idempotent seed, deleted seed stays deleted, `rules/brief` and `build-studio@1.rules()` = the same read, `accept()` and `pipeline/next` carry the rules and every step's brief, the store's item untouched, voice. `services/axf-data/test_pg.py`: the rules land as rows of `build_studio_rules` on Postgres 16. |

## Found and fixed on the way

The new check's first run found 4 dead clicks on main: Build Studio's right-click **Send to… ▸ Pending / Queued /
Emergency** dispatched `build-studio.arrow-right` and **Show ▸ …** dispatched `build-studio.sliders` (the icon names where
the verbs belong), so they did nothing for a finger and were unreachable for voice. Fixed to `build-studio.send` and
`build-studio.filter`. After that: 0 findings, so the check has no baseline: every finding fails CI.

## How it's reached

- Console: Builds ▸ Rules every build reads (Build Studio), or Build Studio → Rules tab.
- console-control functions: `build-studio.tab:rules`, `build-studio.new-rule[:title]`, `build-studio.rule-select:<ref>`,
  `build-studio.rule-on:<ref>[:on|off]`, `build-studio.rule-scope:<ref>:<scope>[:on|off]`, `build-studio.rule-edit:<ref>:<title|text|why>:<text>`,
  `build-studio.rule-move:<ref>:<-1|1|top|bottom>`, `build-studio.rule-remove:<ref>`, `build-studio.rule-undo`,
  `build-studio.rule-copy:<ref>`, `build-studio.rules-show-off`, `build-studio.scope:<plan>:<scope>` (ref = id, number or title words).
- REST / MCP / CLI (plugin-commands@1): `GET rules`, `GET rules/brief?scopes=ui`, `POST rule-add | rule-edit | rule-on |
  rule-scope | rule-move | rule-remove | rule-undo | rules-seed` under `/api/plugins/build-studio/`.
- Voice (`say`): "new rule X", "turn off rule X" / "turn rule X on", "delete rule X", "undo rule".
- In process: `build-studio@1.rules(scopes)`.

## The seeded rule

| | |
| --- | --- |
| Title | Every action is a command |
| Text | Every action on every screen (buttons, right-click items, toolbar items, menu items, row actions) is registered as a console-control@1 command with an address, so it can be done by voice, REST and MCP, not only by tapping. A build that adds UI adds the commands with it. |
| Applies to | UI builds |
| On | yes |
| Why | Brett, Dec 12 2026 (voice): every action reachable by voice, like Build Studio's right-click actions. CI: framework/cli/check-action-commands.mjs. |

## Shots

![Rules](build-studio-rules-table/shots/rules-desktop.png)
![Rule editor](build-studio-rules-table/shots/rules-editor-desktop.png)
![Right-click on a rule](build-studio-rules-table/shots/rules-menu-desktop.png)
![Plan: kind of build](build-studio-rules-table/shots/plan-kind-desktop.png)
![Phone](build-studio-rules-table/shots/rules-phone.png)
![Phone: editor](build-studio-rules-table/shots/rules-editor-phone.png)

## Known gaps

- Brett adds the other rules himself; only the seed exists.
- The pipeline itself is still not built (PIPELINE.md); the rules reach it the day an adapter is installed.
- The old rules text in CLAUDE.md / `_claude/rules/` is untouched (sessions still read it); moving any of it into the
  table is Brett's call.

## After the merge (VPS, Dec 12 2026)

- PR #1175 merged as 8b257dbb1 (CI run 48943912491 green; the first run was red on the toolbar voice inventory, fixed
  by regenerating `framework/spec/fixtures/page-toolbar-voice.json`).
- `/opt/axf` reset to `origin/main`; axf-data backup 07:10Z (verified) before the deploy.
- axf-data rebuilt (`deploy/install-data.sh`): `build_studio_rules` exists next to the other `build_studio_*` tables.
- Console rebuilt (`deploy/install-console.sh`, the same call `axf-console-update` makes; the updater itself would have
  skipped because the checkout was already current). Build Studio's `state`, `rules`, `rules/brief`, `pipeline/status`
  answer 200, no errors in the console log, and the deployed bundle carries the Rules tab. A signed-in browser check of
  the page needs Brett's hub login, so it was not done headless.
- Seeded: `POST rules-seed` added `r-every-action-is-a-command`; a second run added nothing. Postgres holds exactly one
  row in `build_studio_rules` (on, UI builds). The archive still has 1,898 rows.
