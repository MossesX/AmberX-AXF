# UI Review (console plugin, Angel build `ui-review`, Oct 30 2026)

Brett, Oct 30 2026 (voice, driving): rename the Design packs plugin and make it one all-in-one UI approval plugin.
Every UI a build makes goes there for his approval, separated by type, with design packs as one section.

## One schema: ui-review-item@1 (Nov 1 2026)

Brett: "ANYTHING that goes into UI Review (the approve/reject queue AND Screenshots), from ANY source … MUST have a
NAME and a TIMESTAMP and conform to ONE schema. No exceptions."

- **Contract**: `framework/core/ui-review-schema.mjs` (validator, intake `prepareItem`, `migrateLegacy`), registry
  snapshot `framework/schemas/ui-review.json` (the server's `server/schema.py` reads it), JSON Schemas
  `framework/schemas/json/ui-review-{item,group}.schema.json` (`axf schemas`), fixtures
  `framework/spec/fixtures/ui-review-item.json`, CI check `framework/spec/check-ui-review.mjs`.
- **Item**: `$axf: ui-review-item@1`, id, **name** (human: letters, not a file name or an id), **group** `{id, name}`,
  **createdAt** (ISO), kind (`review` | `screenshot`), source (`claude-chat`, `claude-voice`, `claude-code`,
  `headless`, `agent`, `console`, `plugin`, `manual`, `watch-live`), submittedBy `{type: session|build|agent|user, id}`,
  app, screen, viewport (`phone`, `desktop`, `tablet`, `mixed`), files `{before: [], after: []}`, status on review
  items (`pending`, `approved`, `rejected`, `changes`); optional note, pr, branch, build `{id, step}`, section (the
  queue's kinds below), comment, history, pairId. **Group**: `ui-review-group@1` {id, name, createdAt, source, …}.
- **Where it is enforced**: both stores convert at one boundary (`web/conform.mjs` = `server/conform.py`) and refuse
  to write a record that fails the schema; every intake (POST `submit`, POST `shots` incl. multipart and the Upload
  button, `review.mjs submit`, `shot.mjs`, `rebuild-shots --submit`, `ui-review@1.submit`, Send to review) answers
  `ui-review-item@1 rejected: name is missing — …; screen is missing — …`. The only defaults: `createdAt` = now and,
  with no group given, `<session/build/source> - <YYYY-MM-DD HH:mm>`. CLIs take source + sender from `--source` /
  `--by type:id`, else from the Claude Code session running them (`CLAUDECODE`; headless when unattended).
- **Served** as ui-review-item@1 too (`GET items`, `GET shots`); the page converts to its working shape in `conform.mjs`.
- **Migration**: `review.mjs migrate` (dry-run report) → `review.mjs migrate --apply` (backs both files up as
  `*.pre-schema-<time>`); names from titles (else screen / file name), timestamps from submittedAt / takenAt (else the
  file time), queue items grouped by build / day, screenshots keep their groups (else Screenshots' title-prefix rule).
  The server runs it on start (through node) and keeps the report as `schema-migration.md`; `POST migrate {apply}`.
  `review.mjs check` = every stored record conforms.

## What it is

- **Folder** `ui-review` (id `ai.amberx.axf.console.ui-review`, replaces `ai.amberx.axf.console.design-packs`).
  View → **UI Review**; View → **Design packs** opens the same page on its Design packs section.
- **Sections** = kinds, an open registry: the plugin's `kinds.json` (Design packs, Whole apps / programs, Screens &
  pages, Settings interfaces, Dialogs & popups, Menus & toolbars, Banners & cards, Other), plus `kinds.json` in its
  data folder, plus any kind an item names (shown with a label made from its id). No code change for a new kind.
- **Item** (working shape of a stored ui-review-item@1, see above): title, kind (= section), app, build, branch, PR, screenshots (`device` phone / desktop, from the
  file name), notes, status (waiting / changes asked / rejected / approved), his comment, history (who, when,
  what, comment). Unknown fields are kept.
- **Views** (remembered in settings): Grid (collapsible rows, a row opens to the screenshot browser + details +
  decisions), Tree (kind › app › item, tri-state checkboxes), Sub-grids (group by kind, app, status or build),
  Gallery (large shots, a card opens full width), Compare (selected items side by side, one screen index for all).
  Every view has checkboxes; the bulk bar (Approve / Ask changes / Reject + comment) sticks to the bottom.
  Search, status, app, phone/desktop shots, order (waiting first by default), counts per section (waiting/total).
- **Design packs**: the 18 packs (3 rounds, 12 shots each) in the plugin's `packs/`; Pick (max 3) stays; picks
  moved from the old data folder (`.axf-console/plugins/design-packs/picks.json`) into the new one on first start
  (server import and `install.mjs` both migrate, then delete the old folder and its console-state entry). A pack can
  also be approved / rejected like any item (decisions are saved as an overlay `pack:<id>`).

## How builds submit

```bash
node apps/console-web/plugins/ui-review/review.mjs submit --kind settings --name "Level bar" --app Console --screen Settings \
  --group "Level bar pass" --shots a-phone.png,a-desktop.png --branch claude/x --pr 180 --console
node framework/cli/rebuild-shots.mjs --repo . --out shots --shots shots.json --submit screen --name "…" --app Console --group "…" --pr 180 --console
curl -H "Authorization: Bearer $AXF_TOKEN" -d '{"kind":"screen","name":"…","app":"Console","screen":"Home","group":"…","source":"headless","submittedBy":"build:claude/x","files":[{"name":"x-phone.png","data":"<base64>"}]}' \
  https://console.amberxai.com/api/plugins/ui-review/submit
```

`--console` posts to the running console (`AXF_CONSOLE_URL` + `AXF_TOKEN`, or on the VPS the console's env file
`/opt/axf/.axf-console/env` when a headless session has neither), so Brett sees it at once; without it the
CLI writes this checkout's data folder (`AXF_UI_REVIEW_DIR` overrides). `rebuild-shots --submit` finds the submitter
by capability (`service:ui-review@1` + `review.mjs`), never by folder name.

## The one shots rule (build rule `ui-review-submit`, Dec 8 2026)

Two build rules said the same job: *Every UI change goes to UI Review (desktop and phone shots) before the PR is
ready* (`ui-review-submit`) and *UI Review items a build records are posted to the live console*
(`ui-review-posted`). The Tighten Up Watchdog review (rules 41 and 67, Dec 7 2026) merged the second into the first.
There is one rule now, and the VPS does it:

> **Every UI change has its desktop and phone shots in the live UI Review.** Every build that changes UI has desktop
> and phone shots of it in the live console's UI Review. The VPS does it (`deploy/ui-review-shots.mjs`): when a build
> that changed UI has no shots there, it captures the missing ones and submits them through `review.mjs`, and after
> the build is installed it checks that the submitted screens are really in the live console. A miss is a systems
> check item. A build session that has its own shots still sends them the same way (`review.mjs submit … --console`,
> desktop and phone).

- **Row**: id `ui-review-submit`, doer vps, kind mechanical, phase after, check `gate:ui-review`, autofix
  `ui-review-submit`, when ui. `ui-review-posted` stays in the store, switched off. The row's text lives in the job's
  header and in its `RULE` export (`node deploy/ui-review-shots.mjs rule --json`).
- **Send**: `node deploy/ui-review-shots.mjs run <build>` (or `sweep` for every recent build with a PR or a merge).
  Changed UI = the files the build's branches or its merge touched (no files to read: the build's `ui` flag, else its
  words). A viewport with no real picture in the build's live items (by build id, branch or PR; a predicted mockup or a
  "before" does not count) is captured with `rebuild-shots.mjs` under the agent cap, from the build's worktree or, once
  merged, the live checkout, and submitted as one item: kind `screen`, source `headless`, sender `build:<id>`, group
  `<build id> - <Mon D h:mm AM/PM>`, a `--single-option` reason. Shots are sent whether the merge hold is on or off.
- **Check**: once the build is installed (`landed.installOk` on its record, or a console deploy on the deploy log that
  has its merge commit), every item the job submitted is in `GET items`, the build holds a desktop and a phone
  picture, and every picture answers on `GET shot?path=`.
- **A miss** (nothing reaches the screen, the capture or the submit failed, an item or a picture is not in the live
  console after the install) is kept as a finding in the job's state
  (`/opt/axf/.axf-console/ui-review-shots/state.json`, `findings`) and raised once per episode through the alert hub
  with the systems check's key `system:ui-review-shots:<build>`, with the command that fixes it. The first clean pass
  closes it. `node deploy/ui-review-shots.mjs findings` lists the open ones (exit 1 when there are any).
- **Test**: `node deploy/test-ui-review-shots.mjs` (17 cases: the row, UI detection, coverage, capture plan, submit
  arguments taken by the real `review.mjs`, the check after the install, misses raised once and closed).

## Screenshots tab (`ui-screenshot@1`, Nov 1 2026)

Brett: UI Review only showed planned build screens waiting for a decision; there was no place for ad-hoc pictures.
The **Screenshots** tab (View → Screenshots, or the tab strip under the page title) holds them. They **never enter
the approve / reject queue** (separate store, never counted by `ui-review@1` state) unless he taps **Send to review**,
which copies the picture into a normal waiting item (the screenshot stays and remembers the item).

- **Record** (working shape of a stored ui-review-item@1, kind `screenshot`): id, title (= name), source (the schema's), session, build, agent, app,
  screen/route, viewport (phone / desktop, from `--viewport` or the file name), takenAt, addedAt, before/after `pair`
  + `side`, note, branch, PR, by, promoted (review item ids). Unknown fields kept. Pure core `web/shots-core.mjs`
  (= `server/screenshots.py`).
- **Files**: `<data folder>/screenshots/index.json` + `screenshots/files/<id>.<ext>` (the console data volume).
- **Intake** (console token or a signed-in admin, like every plugin route):
  `node framework/cli/shot.mjs <file>… --name "…" --app Breakroom --screen /breakroom --group "…" [--source …] [--by type:id]
  [--viewport phone] [--pair <id> --side before|after] [--note …] [--pr N]` (also `axf shot …`; posts to the console
  when `AXF_CONSOLE_URL` + `AXF_TOKEN` are set, else writes this checkout; `list`, `promote <id>`, `migrate`, `paths`),
  `POST /api/plugins/ui-review/shots` (JSON with `data` base64 / data URL or `files: [...]`, or multipart
  `curl -F file=@x.png -F title=… -F app=…`), and the tab's **Upload** button (camera roll on a phone).
  A pair with no side: the first is *before*, the next *after*.
- **Routes**: `GET shots`, `POST shots`, `GET shots/file?id=`, `POST shots/update`, `shots/remove`, `shots/promote`,
  `shots/migrate`.
- **Page**: framework DataGrid (search, app / source / device filters, sortable columns incl. the *Taken* date,
  column menu) grouped by app, screen, source or day (or none), or a thumbnails layout; tap → full-screen viewer
  (swipe, ← →, Esc), before/after slider when paired, Copy link (`?ui-shot=<id>` opens it), Send to review, Delete.
- **Migration**: review items titled `Breakroom check: …` (a check session that used the review queue) move into
  Screenshots on start and with `POST shots/migrate` / `shot.mjs migrate` (one screenshot per picture, source
  `check`, the item and its folder removed; note in `screenshots/migrated.json`; idempotent).
- **Rule** (shared RULES, build briefs): non-review screenshots use `axf shot`, never `review.mjs submit`.

### Groups (`shot-group@1`, Nov 1 2026)

Brett: Screenshots fills up fast, so every screenshot belongs to **exactly one named, timestamped group**, and Claude
asks him for the name before sending (shared rule *Screenshots go in a named group*; headless sessions name it after
their build).

- **Group**: id (`g-<date>-<hex>`), name, createdAt, source, session, build, agent, app, note. Kept in the same
  `screenshots/index.json` (`groups: [...]`); each screenshot carries `group` (an id). Pure core `web/groups-core.mjs`
  (= the group helpers in `server/screenshots.py`).
- **Intake**: `--group "<name>"` (CLI) / `group` (API) picks the group of that name made **the same day** (case and
  spaces ignored), else makes it; `--group-id` / `groupId` = an existing group. One upload = one group. No name =
  `<session/build/source> - <YYYY-MM-DD HH:mm>`. Days and times are in the console's zone (`AXF_SHOT_TZ`, default
  America/New_York; a rule-based Eastern fallback when the image has no tzdata).
- **Routes**: `GET shots` (also `groups`), `POST shots/groups` (make / reuse), `shots/groups/update` (rename),
  `shots/groups/merge {from, into}`, `shots/groups/delete {id, into?}` (with `into` the shots move; without, they are
  deleted), `shots/move {ids, group | groupName}`. `shots/update` never changes a group.
- **CLI**: `shot groups [--q …]`, `shot group new|rename|merge|delete`, `shot move <ids> <group id | name>`, `shot list --group <id>`.
- **Page**: the group list comes first (newest first; cover thumbnail, name, apps, time, count, source; grid or
  thumbnails), searched by name, date (`Oct 31`, `2026-10-31`), app or source. Tap a group for its shots (the old grid /
  thumbnails, filters and viewer), with **Rename**, **Merge** (into another group), **Select** (tap shots, then *Move
  to* a group or a new one) and **Delete** (with its shots). Upload asks for the group name first (default
  `Upload - <Mon D h:mm PM>`); inside a group it uploads there.
- **Migration**: screenshots from before groups are put in `'<title prefix> - <YYYY-MM-DD HH:mm of their first shot>'`
  groups on the next read (so the Breakroom check pictures become `Breakroom check - 2026-10-31 20:20`), one group per
  prefix and day; the Breakroom item migration does the same right after moving them. Idempotent.

## Predicted looks (`ui-prediction@1`, Nov 3 2026)

Brett: UI Review must show what a build will probably look like **before** it is built, so he approves the look before
an agent spends money. Core `framework/core/ui-predict.mjs` (pure; checks `framework/spec/check-ui-predict.mjs`), CLI
`framework/cli/ui-predict.mjs`, server `server/predicted.py`, page `web/mockup.tsx`.

- **Mockup** (`ui-mockup@1`): from the build's title, detail and steps (+ the files its worktree or branch touched so
  far) the core picks the screens it touches (an open registry + the console plugins its files sit in) and one block
  per UI step: settings rows (quoted labels), toolbar, badges, action buttons (`Approve look / Ask changes / Reject`
  runs), list with demo rows, card, dialog. Plumbing steps (tests, report, CLI, backfill…) draw nothing. Made by rules:
  no model, **$0**, recorded on the item (`prediction.cost`). The page `?ui-mockup=<spec>` (view `ui-mockup`) draws one
  screen with the framework's own controls in the console's chrome under the current theme.
- **Capture**: `ui-predict.mjs predict <build>` runs `rebuild-shots.mjs` (no new capture system) under the agent cap:
  `before-<screen>-<phone|desktop>.png` (the screen now, reached with the console's search, from the checkout the
  capture runs in = main) and `predicted-<screen>-….png` (the mockup). The spec hash is cached
  (`<data>/predictions/<build>.json`): same look = no new pictures.
- **Item**: one review item per build, group `Predicted looks - <Mon D>`, status shown as *Predicted - approve the
  look*, badge **Predicted**; `prediction` = `{ $axf: ui-prediction@1, build, state: predicted|real, hash, screens,
  cost, look: {status, by, at, comment}, refreshes, addenda }` (optional field of ui-review-item@1, both validators).
  **Approve look / Ask changes / Reject look** are the normal decisions; on a predicted item they decide the look too.
  An Ask changes comment becomes an addendum: the server runs `ui-predict.mjs addendum` (a note on the orchestrator
  build) and the launcher adds it to the brief. A predicted item carries no branch / PR and never holds a merge.
- **Gate** (Settings → Plugins → UI Review → *Predicted looks*: **Wait for my look approval before UI builds start**,
  default off, kept in `<data>/settings.json` so the host reads it): `deploy/claude-headless.sh` asks
  `ui-predict.mjs gate` before a start. A UI build with no prediction gets one made in the background. Setting on +
  look not approved = the launch queues (`.axf-look-wait.log`) and starts by itself once he approves; changes asked =
  starts with the addendum; rejected = held (exit 3, never started, setting on or off). `AXF_LOOK_GATE=off` skips it.
- **While running / at the end**: the launcher runs `ui-predict.mjs follow` next to the session: every 5 min it
  re-predicts (only when the spec changed, e.g. the diff grew; `prediction.refreshes`), and when the session ends it
  captures the real screens from the worktree and posts them (`predict/real`): badge **Real**, the item waits for the
  real OK (now with branch / PR), the look decision stays, and the detail's switch shows *Real*, *Now (main)*,
  *Predicted* and *Predicted vs real*.
- **Commands** (declared once in `plugin.json` → REST `/api/plugins/ui-review/…` + control@1 MCP / CLI):
  `GET predicted[?build=]`, `POST predict`, `POST predict/real`, `POST approve-look {build|ids, decision, comment}`,
  `GET|PUT settings`. CLI: `ui-predict.mjs predict | real | list | approve | settings | gate | wait | follow |
  addendum | addenda | which | backfill | spec`.

## State for other plugins (`ui-review@1`)

`plugin_services.get("ui-review@1")` → `state(branch, pr)`, `holds(branch, pr)`, `items(branch, pr)`, `submit(fields,
shots)`. HTTP: `GET /api/plugins/ui-review/state?branch=&pr=`. CLI: `review.mjs state --pr N --exit-code` (exit 3 =
held). The state is the strictest of the branch's / PR's items: rejected > changes > waiting > approved; `none`
when nothing was submitted. `holds` is true for waiting, changes and rejected.

**Merges wait for UI Review (Nov 1 2026, orchestrator `ui-review` s9):** the push banner reads `ui-review@1` `state()`
before every merge: a PR whose items are waiting, have changes asked or are rejected is skipped by auto-merge (the
next PR gets its turn) and refused by Merge, until Brett approves it here. PR numbers count for AmberX-AXF only (items
carry no repo); other repos match by branch. If this plugin errors, the PR is held, never merged blind.

## Checks

`python apps/console-web/plugins/ui-review/test.py` (89 checks: migration, kinds, submit, shots, decide, bulk, packs,
remove, picks, state, capability; Screenshots: intake JSON + multipart, auth through the real console, never in the
queue, promote, Breakroom migration, delete; groups: create / reuse / auto name / next day, rename, merge, move, delete
with and without into, repair of ungrouped shots) · `node --experimental-strip-types apps/console-web/plugins/ui-review/test.mts`
(20 groups: core, packs, CLI end to end, rebuild-shots option, screenshots core, migration, shot CLI, groups core
(create / reuse, rows + search, rename / merge / move, migration), shot CLI groups, capability) · console `tsc` + `vite build` · `check-theme`,
`check-controls`, `check-plugin-pages`, `plugin-lifecycle check ui-review`, `menu-reach`: all pass.

## Screenshots (demo data: 9 submitted items + the 18 packs)

| View | Phone | Desktop |
|---|---|---|
| Grid, a row open | ![](../../../../_claude/memory/docs/ui-review/shots/after/grid-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/grid-desktop.png) |
| Tree, two ticked (bulk bar) | ![](../../../../_claude/memory/docs/ui-review/shots/after/tree-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/tree-desktop.png) |
| Sub-grids by kind | ![](../../../../_claude/memory/docs/ui-review/shots/after/subgrids-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/subgrids-desktop.png) |
| Gallery | ![](../../../../_claude/memory/docs/ui-review/shots/after/gallery-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/gallery-desktop.png) |
| Compare | ![](../../../../_claude/memory/docs/ui-review/shots/after/compare-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/compare-desktop.png) |
| View → Design packs | ![](../../../../_claude/memory/docs/ui-review/shots/after/design-packs-phone.png) | ![](../../../../_claude/memory/docs/ui-review/shots/after/design-packs-desktop.png) |

Captured with `AXF_APPEARANCE_HUB=off AXF_UI_REVIEW_DIR=<demo> node framework/cli/rebuild-shots.mjs --shots
_claude/memory/docs/ui-review/shots/shots.json …` (views switched with `AXF.navigate` + the View dropdown).

## Choices (ui-choices@1)

A build ships at least 3 options for a UI: `review.mjs submit --name "…" --choices <file.json>`, or `choices` on `POST submit`.
Pictures are the item's shots named `opt-<option id>--…`. Each option is a real asset of its type: the CLI writes it to
`plugins/<owner>/assets/<type>/` (it ships in the PR), the API keeps it in the data folder under the same path. All of
them join the asset library, picked or not. Brett picks in the item's Choices tab; `choices/decision` reads it, and the
build waits like any hold. Multi-pick is offered only for the types in `MULTI_VIEW_TYPES`
(`framework/core/ui-choices.mjs`); the first pick is the default view. `choices/ask` asks him how many options to make
when that setting is on. Routes are listed in `server/choices.py`.

## Phone notifications (Nov 6 2026)

Every submit raises one console alert per group (`server/notify.py`, source `ui-review`, key `ui-review:group:<id>`):
title `<build>: <n> items waiting`, link `?axf-review-group=<id>`. AmberX's watch reads `/api/alerts` and shows it on its
high-importance channel, within its check interval (30 s by default). A tap opens UI Review filtered to that group. New
items update it, deciding everything takes it away. Plain code, no model. Switch: Settings → Plugins → Claude →
Notifications → *UI Review ready*.
