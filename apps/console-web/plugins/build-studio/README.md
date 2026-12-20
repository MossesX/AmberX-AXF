# Build Studio (build-studio@1, plans@1; uses build-pipeline@1)

Plans, the orchestrator and the archive in **one plugin and one store** (Brett, Dec 12 2026: "put everything in one
plug-in. The pipeline, Plan Studio, and the orchestrator, one plug-in."). Replaces Plan Studio 2.0.

| Part | Where |
| --- | --- |
| Statuses and who may move them | `contract.json` (read by the server and the page) |
| Model: plans, steps, undo, send / recall, queue, pipeline reports | `server/model.py` |
| Store: one document + the archive table, moves in one transaction | `server/store.py` |
| Pipeline hook (live: the build-pipeline@1 adapter) | `server/pipeline.py`, `web/pipeline.ts`, [PIPELINE.md](PIPELINE.md) |
| Rules table: the rules every build reads | `server/rules.py` (`rules_for` = the one read), `web/rules.tsx`; PIPELINE.md → The rules |
| One-time archive import | `server/importer.py`, route `import` |
| REST / MCP / CLI | `server/__init__.py` (plugin-commands@1: every route is a command) |
| Page: Plans, Orchestrator, Archive, Rules tabs | `web/` (`page.tsx`, `plans.tsx`, `orchestrator.tsx`, `archive.tsx`, `rules.tsx`) |
| Right-click menus (only the target's actions) | `web/ctxmenu.tsx`; every item is a `build-studio.*` action |
| Self-test | `python3 apps/console-web/plugins/build-studio/test.py` (CI) |

## Data (no JSON files of its own; data-store@1 → axf-data Postgres tables)

- `plugins/build-studio/store.json` → `build_studio_items` (one row per plan or build, one `status`),
  `build_studio_steps` (one row per step), `build_studio_rules` (one row per rule, in order) and `build_studio_apps`
  (one row per app in the app list); the undo lists and the seeded rule and app ids sit in `store_heads`.
- `plugins/build-studio/archive/<id>.json` → `build_studio_archive` (one row per archived plan, step or old build
  record: id, kind, title, status then, source set, archived at / by, reason, the whole item). Nothing that loads live
  data reads it.
- A move between the two (archive, unarchive, send from the archive) is one **data-batch@1** write (`POST /v1/_batch`
  on axf-data): both keys land in one Postgres transaction or neither does.
- The namespace starts in `local` mode like every new one; cut it over with
  `node framework/cli/data-mode.mjs set plugins/build-studio cutover` once axf-data has the tables.

## Model assignment

The splitter picks **Fable or Opus for every step** (Brett, Dec 19 2026): model-policy@1's one word list read over the
step's title and text, Fable wherever the step might need it (`model.py` → `advise_model`, `step_model`). A pick made by
hand wins: for one step (`step.model`), else for the whole build (`item.model`, the build's default), else the
splitter's pick. Right-click or long-press a plan, a build or any step → **Model assignment** → the Model dialog:
"Select for entire build" and "Select for step", every step listed with the suggested model and why. Assigning on a
build that was already split splits it again with the assignments (PIPELINE.md §1). The same through REST and MCP
(`GET models`, `POST models-assign`), the actions `build-studio.models`, `build-studio.model`, `build-studio.step-model`
(and `models-scope` / `models-pick` / `models-apply` / `models-cancel` for the open dialog), and voice ("use fable for
step 3 of X", "set the model of X to opus", "let the splitter pick for X"). Every step's Model column says the model it
runs on and who decided.

## Type and App

Every plan carries a **type** (`fix`, `feature`, `new-app`; contract.json → `types`) and an **app** (`framework`,
`console`, a plugin's or app's folder name such as `build-studio` or `media-drop`; an open list, contract.json →
`apps`). Blank = not said yet. Both are set with `add` / `edit` (`type`, `app`) and kept with the plan's row.

A plan made before the fields existed is backfilled when the store loads (`model.py` → `infer_type`, `infer_app`), and
the next write keeps it: the type from the title (the contract's words, whole words only), the app from the files the
steps touch (the most files wins), else paths written in the notes and steps, else an app or plugin named in the title.
What can't be told is left blank to fill in later; a blank that was saved is never worked out again.

On the Plans tab both are pickers on the new-plan row and in the plan editor (the App picker lists the app list and
takes a new name through *Another app…*), a Type column in the grid, and filters on the Plans toolbar: a toggle per
type, and a toggle per app from the app list (a live toolbar group, provider `build-studio.apps`). The two filters
combine with each other and with the status toggles (Fixes + Media Drop = every fix for Media Drop); nothing picked in
one = every plan passes it, and *Every type and app* clears both. Remembered per device
(`build-studio.filters.plans.type` / `.app`). The same as console actions: `build-studio.type:<plan>:<type|none>`,
`build-studio.app:<plan>:<app|none>`, `build-studio.filter-type:<type|none|all>[:on|off]`,
`build-studio.filter-app:<app|none|all>[:on|off]`, `build-studio.filter-clear`, and
`build-studio.new-plan:<title>[:<type>[:<app>]]`; the right-click menu has them too.

**By app** (the Plans toolbar's toggle, `web/byapp.tsx`) swaps the grid for the apps: one row per app on the app list
(then any app a plan names that isn't on it, then *No app yet*), with its counts by status. A row opens the way a
build's row does in the Orchestrator to show its plans (planned, pending) and its builds (queued and on) underneath.
The App filter narrows the apps and the Type filter what is under them; every status is counted. **Add feature** on an
app's row (and in its right-click menu) puts that app and the type Feature on the new-plan row. Remembered per device
(`build-studio.plans.byApp`, `.appsOpen`). Console actions: `build-studio.by-app[:on|off]`,
`build-studio.app-open:<app|none|all>[:open|closed]`, `build-studio.add-feature:<app>[:<title>]` (a title makes the
plan at once).

## The app list

The apps a plan can be built in are a managed list in the same store (`server/apps.py`; axf-data table
`build_studio_apps`, one row per app): **id** (the slug a plan's `app` holds), **name**, **description**, plus where the
row came from (`seed`, `plan:<plan id>`, or by hand) and who changed it last.

- **Seed:** the framework, the console and Media Drop (contract.json → `apps.seed`), put in once when the store loads. An
  app that was removed is not seeded again.
- **New apps:** a plan of type `new-app` that names an app adds it to the list (named from the title, "New app: Media
  Drop" → Media Drop; described by the first line of its notes), however the plan was made: the page, REST, MCP, voice,
  plans@1, the Node plan writer. Once per plan: a listed app is left as it is, a removed one is not put back by that plan.
- **Commands** (REST, MCP, `axf build-studio …`): `GET apps`, `POST app-add {name, description?, id?}`,
  `POST app-edit {id, patch: {name?, description?}}`, `POST app-remove {id}`. `state` carries the list as `apps`;
  capability build-studio@1 `apps()` reads it for other plugins.

### Type, App and By app as commands

Every control the Type and App work added is a command (Build Studio rule 1), so it runs by voice, REST and MCP as well
as by a tap:

| Control | Console-control action | Server command (REST, MCP `build-studio_*`, CLI) |
| --- | --- | --- |
| Type / App picker, new plan | `build-studio.new-plan:<title>:<type>:<app>` (no title = set the pickers) | `add {title, type?, app?}` |
| Type / App picker, plan editor | `build-studio.type:<plan>:<type or none>`, `build-studio.app:<plan>:<app or none>` | `edit {id, patch: {type?, app?}}` |
| Type and App filters | `build-studio.filter-type:<type>`, `build-studio.filter-app:<app>`, `build-studio.filter-clear` | page state only |
| By app toggle, an app's row | `build-studio.by-app`, `build-studio.app-open:<app>` | page state only |
| Add feature | `build-studio.add-feature:<app>:<title>` | `add {title, type: "feature", app}` |

Voice (`say`, the same parser for REST, MCP and the voice catalog): "new fix X", "new feature for Media Drop called X",
"add feature X to Media Drop" (the last words must name an app on the list), "set the type of X to fix",
"mark X as a feature", "set the app of X to Media Drop" (or "to none").

A plan's `app` stays an open field: the list is what is offered and described, never a lock, and removing an app
leaves the plans that name it alone.

## Statuses

A new plan is **planned**. planned → **pending** or straight → **queued**; pending → queued; anything not started
(pending, queued) can be recalled to planned (queued → pending too); a failed build is re-planned. An emergency send goes
to the front of the queue. splitting, building, testing, built, fix-pr, landing, landed and failed are set only by the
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

- One row per rule: id, title, the rule text, why, applies to (`all`, `ui`, `server`, `data`, `app`, `plugin` — contract.json →
  `ruleScopes`, an open list), on / off, order (its place in the table), created / updated (Eastern in the page) and who
  changed it last. **Only rules that are on count.**
- A plan says what kind of build it is (`scopes`, in the plan editor or the plan's right-click → Kind of build); it
  reads the `all` rules plus the rules for its kinds. A plan with no kind picked reads every rule that is on.
- Reached through the Rules tab (grid + editor, right-click on a rule, toolbar), REST / MCP / CLI (routes `rules`,
  `rules/brief`, `rule-add`, `rule-edit`, `rule-on`, `rule-scope`, `rule-move`, `rule-remove`, `rule-undo`,
  `rules-seed`), console-control functions `build-studio.rule-*` / `build-studio.new-rule` / `build-studio.tab:rules`, and
  voice ("new rule X", "turn off rule X", "delete rule X", "undo rule").
- **One list (Dec 17 2026):** the Rules tab manages the framework rules themselves. Every rule in
  `framework/schemas/framework-rules.json` is brought into the table when the store loads (once each; a deleted one stays
  deleted, undo brings it back; `POST rules-seed` answers what is new). A framework row shows *From: Framework*, the CI
  checks that enforce it (always the file's) and which fields were edited here: an edited field keeps the console's
  value when the file changes, the rest follows the file. Rules added here sit in the same list. The pipeline reads only
  this list (`rules_for`), so the brief and the table never disagree. Build Studio's old seed row
  (`r-every-action-is-a-command`) becomes the framework rule `every-action-is-a-command`, off staying off. CI
  (`framework-rules.mjs check`) still runs the file's checks.
