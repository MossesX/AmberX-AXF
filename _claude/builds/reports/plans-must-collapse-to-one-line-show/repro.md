# Plans must collapse to one line: repro and cause (step s1)

Build `plans-must-collapse-to-one-line-show`, step s1. No code changes. main at `f032deb7e`.

## How it was measured

- `apps/console-web` built from main (`npm ci`, `npm run build`, through the heavy slot), served with `vite preview`.
- Playwright Chromium, phone context: 390 x 546 px viewport, `isMobile`, touch, DPR 2. Console → Plan Studio 2.0 opened
  with `axfConsoleControl({ verb: 'open', address: 'view:plan-studio-2' })`.
- The plugin API is a mock that behaves like `tree.mjs`: `GET state` answers `live-core.mjs` `liveView(stored, builds)`;
  `POST collapse` runs `tree-core.mjs` `setCollapsed` on the **stored** tree (as `tree.mjs:508` does). So a reload
  shows what the server would really have kept.
- Collapse all = the page toolbar button (`handler:plan-studio-2.collapse`). Then a full page reload.
- Page height = `scrollHeight` of the scrolling region (`main.fx-region.fx-main`, 496 px client height under the top bar).
- Script: `repro-measure.mjs` in this folder (`node repro-measure.mjs <worktree> <out> fixture|real`).

Two data sets:

1. **fixture**: 4 top-level plans. "Voice notes: retry a failed upload" is landed (build #36, 4 orchestrator steps)
   and has **no planning steps of its own**. "Console idle load fix" is landed with no steps read back at all.
   "Ideas for December" is a normal plan with 2 steps, one comment note and 4157 characters of notes.
2. **real**: a copy of the live store (`_data/plan-studio-2/tree.json`, 1061 items, 190 plans) with the cached
   builds (`sent-builds.cache.json`, 77 builds) laid over it. 8 plans are landed; 7 of them have no stored
   children. Target row: "EMERGENCY CHECK: Can these plugins go?" (landed, B-3405, no planning steps of its own).
   Read only: nothing was written back.

## Before measurements

Row line height on the phone: **25 px**. A plan "on one line" is 25 px.

### Fixture

| moment | page height | screens (546 px) | landed plan block (row + build panel) | steps table |
|---|---|---|---|---|
| open | 1170 px | 2.1 | **468 px** (row 25 + panel 443) | open |
| after Collapse all | 666 px | 1.2 | **65 px** (row 25 + panel 40) | closed |
| after reload | 1145 px | 2.1 | **468 px** (row 25 + panel 443) | open again |

"Console idle load fix" (landed, no step rows): **65 px** at every moment, and no fold arrow at all (`is-leaf`).

### Real data

| moment | page height | screens (546 px) | target landed plan block | open steps tables |
|---|---|---|---|---|
| open | **28377 px** | 52 | **5437 px** (row 25 + panel 5412) | 5 |
| after Collapse all | 3926 px | 7.2 | **1056 px** (row 25 + panel 1031) | 0 |
| after reload | **8307 px** | 15.2 | **5437 px** (row 25 + panel 5412) | 1 |

Collapse all stored only 11 changes (`{"all":true,"collapsed":true}` → `changed: 11`); the landed plans without
stored children were not among them. Brett's phone measured 36293 px; the gap is his wider tree state and viewport,
the shape is the same.

Screenshots in `shots/before/`:

- `fixture-1-open-top.png`, `real-1-open-top.png`: page on open.
- `fixture-2-landed-before-collapse.png`, `real-2-landed-before-collapse.png`: the landed plan, build panel open.
- `fixture-3-after-collapse-all-top.png`, `real-3-after-collapse-all-top.png`: after Collapse all.
- `fixture-4-landed-after-collapse-all.png`: folded landed plans still 3 lines (row + build head + status line).
- `real-4-landed-after-collapse-all.png`: folded landed plan still 1031 px: clash note, clash options and the
  per-step defer list stay drawn.
- `fixture-5-editor-long-notes.png`: the editor on a phone, under the tree.
- `fixture-6-plan-note-row.png`: a comment on a plan, shown as a note row whose title starts with who said it.

## Causes, checked against the code

File paths are under `apps/console-web/plugins/plan-studio-2/`.

### 1. The fold arrow is drawn only when a row has child rows: CONFIRMED, with a correction

- `web/ui.tsx:164`: `{kids ? <IconButton chevron …> : <span className="…__fold is-leaf" />}`.
- `kids` comes from `web/tree-core.mjs:157` (`children(s, it.id).length`) run over the **live view**, and the view
  adds the orchestrator's step rows as children of a sent plan (`web/live-core.mjs:353-354`). So a sent plan whose
  build has steps *does* get an arrow in the browser (the fixture's landed plan has one). A sent plan with no
  planning steps **and** no step rows read back has none ("Console idle load fix"; on real data "Land audit steps
  s3 to s18 …").
- Correction, and the real reason a landed plan will not stay folded: the fold is saved by `tc.setCollapsed`, which
  only flips items that have **stored** children (`web/tree-core.mjs:366`,
  `… && children(s, i.id).length && …`). The browser runs it on the view (`web/api.ts:131`), so the plan folds on
  screen; the server runs it on the stored tree (`tree.mjs:508`), where a landed plan without planning steps has no
  children, so nothing is saved. The next state read (reload, live update) opens it again:
  fixture 468 → 65 → **468 px**, real 5437 → 1056 → **5437 px**. The same rule makes Collapse all skip these plans
  on the server.

### 2. The build panel uses `open={!r.item.collapsed}`: CONFIRMED, and folding does not close all of it

- `web/ui.tsx:109`: `<BuildPanel … open={!r.item.collapsed} … />`, drawn for every sent plan whatever its fold.
- `open` only gates the steps table (`web/build-panel.tsx:131`, `{open && steps.length > 0 && …}`). Always drawn,
  folded or not (`web/build-panel.tsx:108-130`): the build head (number, state chip, split badge, attempt, PR,
  steps done), the status line (`:120`), the waiting line (`:121`), fix PRs (`:122`), the merge line (`:123`) and the
  clash note with its options (`:124-130`). A folded landed plan is therefore 65 px (fixture) and 1031 px (real
  B-3405, clash options listing every step) instead of 25 px.

### 3. Orchestrator step rows are filtered out of the tree rows: CONFIRMED

- `web/ui.tsx:77`: `tc.flatten(state).filter((r) => r.item.origin !== live.ORIGIN && …)`; they are shown only inside
  the build panel table (`web/ui.tsx:80` `stepRows`). They still count as `kids` for the arrow (cause 1).

### 4. Nothing folds by default: CONFIRMED

- A new item is stored with `collapsed: !!r.collapsed` → `false` (`web/tree-core.mjs:78`); nothing on load folds
  anything. The only automatic fold change is the deep link, which *opens* ancestors (`web/ui.tsx:52-53`). On real
  data 104 of 190 plans were folded only because Collapse all had been run before.

### 5. The editor shows the whole notes text: CORRECTED

- `web/ui.tsx:218`: Notes is a `TextField` with `rows={5}`. It does not grow: 4157 characters show in a 103 px box
  that scrolls inside itself (`scrollHeight` 532 px). There is no read view, no clamp and no Show more, and long
  lines did not wrap in the shot.
- On a phone the editor (334 px) sits under the whole tree, then Say and Trash: the nav layout stacks the sections
  (`web/layout.tsx:104`, `web/layout-core.mjs:23-28`), so it is reached only after scrolling past every plan.

### 6. Comment rows show "Added by Brett" in place of their text: CORRECTED

- The string "Added by" is not rendered anywhere in console-web or the framework on main (repo grep; the only hit is
  a code comment in `apps/expenses`).
- What Brett sees: anything added to a plan through control@1 `planner.plans` act `comment`
  (`../token-control/lib/planner.mjs:78-82`) goes through `savePlan` comments and is stored as a **note**, not a step
  (`plans.mjs:113-114`, `kind: 'note'`, `title: c.text.slice(0, 300)`). The callers write who said it first: on the
  live store **121 of the 139 notes directly under plans start with "Brett, <date> (voice): …"**
  (by `claude` 73, `mcp` 41, `Claude voice (Gizmo)` 13, …).
- The row shows only the first part of the title on one line (`web/plan-studio-2.css:31`, `nowrap` + ellipsis):
  the fixture note shows "Brett, Dec 3 (voice): plans should collap…", 276 of 649 px. On a 390 px phone with the
  real titles, the visible text is mostly the attribution and date. The row has a note icon and no checkbox
  (`web/ui.tsx:165`), so it does not read as a step.
- Also on a phone the row meta (steps done, model, minutes) is hidden below 560 px container width
  (`web/plan-studio-2.css:33-34`), so a folded plan row shows no "steps done" today.

## What the next steps need to change (for s2 to s9)

- Fold state of a sent plan must be storable without stored children: `tree-core.mjs:366` (and its caller
  `tree.mjs:508`), and the arrow in `ui.tsx:164` must show for every sent plan (`isSentPlan`, `ui.tsx:81`).
- Folded = one line: `BuildPanel` must draw nothing below the row when folded, not only hide the table
  (`build-panel.tsx:108-130`); the state chip and steps done belong on the row itself, visible on a phone
  (`plan-studio-2.css:33-34`).
- Default fold on load (landed always folded, deep link the only exception): `ui.tsx:47-55` and the state load.
- Notes clamp with Show more: `ui.tsx:218`.
- `planner.plans` adds steps, not notes: `token-control/lib/planner.mjs:78-82`, `plans.mjs:113-114`; rows lead with
  the step text, `by` moves to the expanded row.
