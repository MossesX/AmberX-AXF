# Plans must collapse to one line, and show their steps as steps

Build `plans-must-collapse-to-one-line-show` (Pipeline 2.0), 5 steps, one PR through the lander. Brett, Dec 3 2026
(voice): plans in Plan Studio 2.0 do not fold to one line (his phone page was 36293 px tall for a 546 px view, and
the plans still big after Collapse all all said Landed), and items added to a plan read "Added by Brett" instead of
the step.

## Result

**The check is not green yet.** With all four sibling steps merged, 20 of 23 checks pass. The 3 that fail are
one remaining bug: a folded sent or landed plan still draws its build panel header (about 40 px: the build number,
the state badge and the status line) under the one-line row. Folding hides only the steps table. One line in
`web/ui.tsx` fixes it (see Known gaps). With that line added in a scratch tree, **23 of 23 pass**.

| Tree | Result |
|---|---|
| main (`f032deb7e`) | 11 passed, **12 failed** (every cause below shows up) |
| main + s2 + s3 + s4 | 20 passed, **3 failed** (the build panel header on a folded sent plan) |
| main + s2 + s3 + s4 + the one-line fix below | **23 passed, 0 failed** |

The test passes only when the sibling steps are merged in the same PR, **and** the one-line fix is in. On main and
on any single step's branch it fails.

## Cause

Reproduced and measured on a phone viewport in step s1:
[plans-must-collapse-to-one-line-show/repro.md](plans-must-collapse-to-one-line-show/repro.md) (before screenshots in
`plans-must-collapse-to-one-line-show/shots/before/`). In short (paths under `apps/console-web/plugins/plan-studio-2/`):

- `web/ui.tsx`: a row got its fold arrow only when it had child rows. The orchestrator's step rows are filtered out of
  the tree rows and are not stored, so a sent or landed plan with no planning steps of its own had no arrow.
- `web/tree-core.mjs` `setCollapsed` (used by Collapse all, on the page and on the server) skips items with no stored
  children, so Collapse all never saved a landed plan as folded. It came back open on the next load.
- The build panel opened with `open={!r.item.collapsed}`, but folding hid only the steps table; the header, status
  line and clash box stayed drawn.
- Nothing folded plans by default.
- The editor showed the notes in a 5-row text field, and on a phone it sits under the tree.
- Comments added to a plan were stored as note rows whose title said who added them; the row showed that title.

## What changed, per item

| Item | Step | Change |
|---|---|---|
| 2. Every plan row folds to one line; a sent or landed plan always has a fold arrow; folding closes its build panel | s3 (`web/ui.tsx`, `web/plan-studio-2.css`) | Every plan row has the arrow, whatever its children. A folded row gets `axp-plan-studio-2__row--folded`: one line, title ellipsis, state badge and steps done kept. The build panel's `open` follows the same flag. **Gap:** the panel header is still drawn when folded (below). |
| 3. Collapse all folds every plan, saved | s2 (`tree.mjs`), s3 (`web/ui.tsx`) | `setFolded` sets `collapsed` on every plan Collapse all names, including sent, landed and childless plans, and saves it through the existing store write. On the page (s3), Collapse all also ends any deep-link override. |
| 4. Plans start folded; landed plans always fold on load; only a deep link unfolds one | s2 (`tree.mjs`), s3 (`web/ui.tsx`) | New plans are created folded. A plan with no saved fold state loads folded, and a landed plan always loads folded. A deep link unfolds its plan and the plan's ancestors for that view only, and nothing is saved. |
| 5. Long notes clamped with Show more | s3 (`web/notes.tsx`, `web/live.tsx`, `web/ui.tsx`) | `ClampedNotes`: notes longer than 4 lines or 280 characters show 4 lines (`__notes--clamped`) and a Show more button. In the editor, Show more opens the notes field. The sent-plan view also clamps. |
| 6. Added items show as steps, step text first | s3 (`web/ui.tsx`) | The row text is the item's own text. A title that only says who added it ("Added by Brett") falls back to the first line of its body. Who added it appears as a small `__row-meta` line on the selected row only. |
| 7. control@1 planner.plans: adding to a plan makes a real step row | s4 (`plans.mjs`, `server/__init__.py`, `plugin.json`) | POST /add and MCP `plan-studio-2_add` aimed at a plan (no kind, or step, note or comment) make a step row with the text. `by` holds who added it and `said` is kept in its notes. plans@1 `savePlan` with a `category` naming a plan adds step rows under it. |
| 8. API and console screen changes | s4 (server, `plugin.json`), s3 (screen) | New POST /collapse-all, POST /fold and GET /folds with REST, MCP and CLI parity. POST /collapse also returns the saved fold state. The screen changes are listed under items 2 to 6. |
| 9. Check | s5 (this step) | `test/collapse-one-line.test.mjs` (below). |

## Tests

### New: `apps/console-web/plugins/plan-studio-2/test/collapse-one-line.test.mjs` (s5)

Playwright against `vite preview` of the built console, at a phone viewport (390 x 546 px, mobile, touch). The hub is
mocked by running the plugin's own `tree.mjs` `api()` in the test process, on a scratch tree and a scratch builds
store (the same approach as `live.test.mjs`). So the fold rules, the landed build and the saved fold state go through
the real code. The repo's data and the hub are never touched.

Seed:
- A plan sent to build, split into 2 orchestrator steps, and walked through the real flow states to **landed**
  (PR #915). It has no planning steps of its own and is stored unfolded.
- A plan with 12 lines of notes, a step added by Brett, and an older note titled only "Added by Brett". It has no saved
  fold state.

Checks (each one is reported separately, and the test exits 1 if any fails):
- On load, both plans are folded (`aria-expanded="false"`, no build panel visible), and the landed plan has a fold arrow.
- The arrows unfold both plans, and the landed plan shows its build panel.
- The added step's row text is the step text. The "Added by Brett" note shows its own text, and no row reads
  "Added by …".
- The selected plan's editor clamps the long notes (`__notes--clamped`, 5 lines or fewer, shorter than the full text)
  and shows Show more.
- Collapse all (the toolbar button, or its handler when the phone toolbar overflows) reaches the hub. Every plan row,
  the landed one included, is **no taller than one line**, has **no visible build panel**, and reads folded. One line
  is measured in the tree from the computed token `--fx-row-h`, or `--fx-size-icon-button-size` when that is taller,
  plus the row's border and 1 px of rounding. On this console that is 22.75 px.
- The hub's stored tree has every plan `collapsed: true`, the landed one included. After a reload, every plan is still
  folded to one line.

How it runs:
- Locally: `node framework/cli/agent-slots.mjs heavy -- node apps/console-web/plugins/plan-studio-2/test/collapse-one-line.test.mjs`
  after `npm run build` in `apps/console-web`. Optional settings: `PS2_TEST_PORT` (default 7095), `PS2_TEST_SHOTS=<dir>`
  for a screenshot of each stage, `PW_CHROMIUM`.
- It refuses to start if the port is already in use, so it never tests some other console's build. It also kills the
  whole preview process group when it ends.
- CI: wired into the console job in `.github/workflows/android.yml`, after the other browser checks of the Theme swap
  step (the console is built and Playwright is installed there). It runs as
  `node ../../framework/cli/agent-slots.mjs heavy -- node plugins/plan-studio-2/test/collapse-one-line.test.mjs` and the
  line is marked `# axf-plugin:plan-studio-2`. No other step of this build touches that file.

### Results (Dec 4 2026, through the heavy slot)

**main** (step s1's main build): 11 passed, 12 failed. The failures:
- Plans load open, the landed one included.
- The added step is hidden under its folded plan. The "Added by Brett" note shows "Added by Brett" as its row text.
- There is no clamp and no Show more.
- After Collapse all, rows are 25 px (more than one line) and the landed plan's build panel is still 40 px.
- The landed plan was not saved folded (`collapsed: false`).
- After a reload, the landed plan is open again with a 222 px build panel.

**main + s2 + s3 + s4**: 20 passed, 3 failed. All 3 are the folded landed plan's build panel header (40 px):
- `plans load folded: "Voice notes: retry a failed upload"` (aria-expanded=false, build panel visible)
- `after Collapse all "Voice notes: retry a failed upload" shows no build panel` (40 px visible)
- `after a reload "Voice notes: retry a failed upload" is still folded to one line` (panel 39.5 px)

The rows themselves are one line (24 px, 23.75 px against a 22.75 px line plus 1 px border).

**main + s2 + s3 + s4 + the one-line fix**: 23 passed, 0 failed. After Collapse all, the page is 792 px for a 496 px
view, and most of that is the selected plan's editor under the tree. Both plan rows are 24 px with no panel.

### Sibling tests (run by their own steps)

- s2: `test/fold-rules.test.mjs`: Collapse all with a landed childless plan, the defaults, landed always folded on load,
  and persistence across a reload.
- s4: `test/add-step-route.test.py`: an add to a plan makes a step row and not a comment (REST, plan-tree@1,
  control@1), and the fold routes save and report the fold state.

## Known gaps

1. **A folded sent or landed plan still draws its build panel header.** `web/ui.tsx` renders `<BuildPanel open={!folded}>`
   for every sent plan, and `web/build-panel.tsx` hides only the steps table when `open` is false. The header, the
   status line, the waiting and merge lines, and the clash box stay drawn. Step s1 measured 1031 px for one folded landed
   plan with a clash on the real data. The fix is one line in `web/ui.tsx`, which this step does not own:
   `{!q.trim() && sent && !folded && <BuildPanel … />}`. It was checked in a scratch tree, and the test then passes
   23 of 23. It needs to be added to this PR (a fix step on s3's file) before the check is green.
2. The test adds the step through the tree's add-step command (`tree.mjs api({ op: 'add', kind: 'step' })`), not
   through s4's control@1 `add planner.plans` route. s4's own Python test covers that route.
3. The deep link (only the plan it opens is unfolded, and nothing is saved) is not covered by this browser test. It is
   implemented in s3's `web/ui.tsx`.
4. The check runs at one phone size (390 x 546). Desktop is not measured. A folded row is a single flex line at every
   width, so one-line height does not depend on the viewport.
5. In CI the check runs only when the console job's Theme swap step runs, which is when `web` or `framework` changed.
   A change confined to the plugin's server is not re-checked in the browser.
6. UI Review shots for the screen changes belong to the step that changed the screen (s3). This step adds no UI.
