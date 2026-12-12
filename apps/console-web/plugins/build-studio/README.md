# Build Studio (build-studio@1, plans@1; uses build-pipeline@1)

Plans, the orchestrator and the archive in **one plugin and one store** (Brett, Dec 12 2026: "put everything in one
plug-in. The pipeline, Plan Studio, and the orchestrator, one plug-in."). Replaces Plan Studio 2.0.

| Part | Where |
| --- | --- |
| Statuses and who may move them | `contract.json` (read by the server and the page) |
| Model: plans, steps, undo, send / recall, queue, pipeline reports | `server/model.py` |
| Store: one document + the archive table, moves in one transaction | `server/store.py` |
| Pipeline hook (wired, not built) | `server/pipeline.py`, `web/pipeline.ts`, [PIPELINE.md](PIPELINE.md) |
| Rules table: the rules every build reads | `server/rules.py` (`rules_for` = the one read), `web/rules.tsx`; PIPELINE.md → The rules |
| One-time archive import | `server/importer.py`, route `import` |
| REST / MCP / CLI | `server/__init__.py` (plugin-commands@1: every route is a command) |
| Page: Plans, Orchestrator, Archive, Rules tabs | `web/` (`page.tsx`, `plans.tsx`, `orchestrator.tsx`, `archive.tsx`, `rules.tsx`) |
| Right-click menus (only the target's actions) | `web/ctxmenu.tsx`; every item is a `build-studio.*` action |
| Throttle tab: slots + load governor of the build slots (build-throttle@1) | `server/throttle.py`, `web/throttle.tsx`; host side `deploy/build-throttle.mjs` + host service `build-throttle` |
| Self-test | `python3 apps/console-web/plugins/build-studio/test.py` (CI) |

## Data (no JSON files of its own; data-store@1 → axf-data Postgres tables)

- `plugins/build-studio/store.json` → `build_studio_items` (one row per plan or build, one `status`),
  `build_studio_steps` (one row per step) and `build_studio_rules` (one row per rule, in order); the undo lists and the
  seeded rule ids sit in `store_heads`.
- `plugins/build-studio/archive/<id>.json` → `build_studio_archive` (one row per archived plan, step or old build
  record: id, kind, title, status then, source set, archived at / by, reason, the whole item). Nothing that loads live
  data reads it.
- A move between the two (archive, unarchive, send from the archive) is one **data-batch@1** write (`POST /v1/_batch`
  on axf-data): both keys land in one Postgres transaction or neither does.
- The namespace starts in `local` mode like every new one; cut it over with
  `node framework/cli/data-mode.mjs set plugins/build-studio cutover` once axf-data has the tables.

## Statuses

A new plan is **planned**. planned → **pending** or straight → **queued**; pending → queued; anything not started
(pending, queued) can be recalled to planned (queued → pending too); a failed build is re-planned. An emergency send goes
first and runs in its own lane (3 slots by default) outside the regular slots, so it starts even when every regular slot
is full. splitting, building, testing, built, fix-pr, landing, landed and failed are set only by the
pipeline's reports (PIPELINE.md).

## The one-time archive import

```bash
curl -X POST …/api/plugins/build-studio/import -d '{"sources": [
  {"set": "live",              "path": "/projects/amberx-axf/_data/plan-studio-2/tree.json", "format": "plan-tree"},
  {"set": "plan-tree-272",     "path": "<copy of plan-tree-default-20261211.json>",          "format": "plan-tree"},
  {"set": "plan-tree-nov29",   "path": "<copy of plan-tree-hub-nov29-before-restore-20261211.json>", "format": "plan-tree"},
  {"set": "builds-2026-12-11", "path": "<copy of builds-tables-20261211.sql.gz>",           "format": "builds-dump"}]}'
```

`dryRun: true` counts without writing. Idempotent: every row's id is its source set + the original id, so a second run
adds nothing. Counts on Dec 12 2026: live 100 plans (+3 loose items), 272 (+1), 190 (+1), 1,331 build records.

## Rules (the rules every build reads)

Brett, Dec 12 2026: "I want to build the rules in a table." Few rules; he adds the rest himself.

- One row per rule: id, title, the rule text, why, applies to (`all`, `ui`, `server`, `data` — contract.json →
  `ruleScopes`, an open list), on / off, order (its place in the table), created / updated (Eastern in the page) and who
  changed it last. **Only rules that are on count.**
- A plan says what kind of build it is (`scopes`, in the plan editor or the plan's right-click → Kind of build); it
  reads the `all` rules plus the rules for its kinds. A plan with no kind picked reads every rule that is on.
- Reached through the Rules tab (grid + editor, right-click on a rule, toolbar), REST / MCP / CLI (routes `rules`,
  `rules/brief`, `rule-add`, `rule-edit`, `rule-on`, `rule-scope`, `rule-move`, `rule-remove`, `rule-undo`,
  `rules-seed`), console-control functions `build-studio.rule-*` / `build-studio.new-rule` / `build-studio.tab:rules`, and
  voice ("new rule X", "turn off rule X", "delete rule X", "undo rule").
- The seed: exactly one rule, "Every action is a command" (UI builds), added by `POST rules-seed` (idempotent; a deleted
  seed rule stays deleted). Its CI check: `node framework/cli/check-action-commands.mjs`.

## Throttle (the build slots' load governor)

Brett, Dec 12 2026. The Throttle tab (`build-studio.throttle`, voice "emergency slots 2", "CPU cap 50") sets:

- **Slots**: regular and emergency counts (route `slots`, kept on the store's `control`; contract.json → `slotLimits`).
- **Load**: every headless build runs in its slot cgroup under `axfbuilds.slice` on the VPS (`deploy/claude-headless.sh`
  wraps it with `systemd-run --scope`; the console, axHub, Postgres stay outside). The parent gets `CPUQuota` (CPU cap,
  % of the box) and `MemoryHigh` (memory cap; slows, never kills); the emergency lane gets the emergency share of the
  CPU / IO weight and `MemoryLow` while it has work. Settings live in host service `build-throttle` (route
  `throttle-set` saves and applies them live through its `apply` action); the live view is its `status` action
  (route `throttle/live`).
- Raising anything (more slots, higher caps, throttle off) is Brett's own console click; commands only tighten.
