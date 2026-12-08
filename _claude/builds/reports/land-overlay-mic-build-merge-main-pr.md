# Land the overlay mic build (B-0015): merge main into PR #1120

Build land-overlay-mic-build-merge-main-pr (B-0047), step s5. Written Dec 8 2026, 14:15 UTC (9:15 AM ET).

## Result

**Not landed yet.** The merge of main into the PR branch is done and tests clean, but it had not been pushed when
this was written. PR #1120 is still open and still conflicts with main on GitHub. B-0015 is still held. There is no
new Phone Connect APK.

- The merge exists as commit `048951727` in step s1's worktree only. `origin/lander/overlay-drop-down-mic-mute-call-record`
  is still at `ed7d20f4e` (Dec 6).
- All checks below ran on `048951727`, not on a pushed head. If s1 adds commits before pushing, they are not covered.
- The merge itself is small: two files clashed, one line each. Nothing from B-0015 was dropped.
- The two CI steps that were red on Dec 6 now pass on the merged tree.

## Checks on the merged head `048951727`

Run in a clean clone inside a `node:22` container (Node 22.23.5, Python 3.11.2; CI uses Python 3.12), with
`AXF_DATA_DIR=off`. Nothing was fixed in this step.

| Check | Result | Detail |
|---|---|---|
| console-web typecheck (`tsc --noEmit`) | **pass** | no errors |
| console-web bake + build (CI console step 0: `npm ci && npm run build`) | **pass** | `✓ built in 21.79s` |
| "Alerts + MCP client + axf_server" (the console step that was red on Dec 6) | **pass** | 372 s |
| phone-connect `test.py` (runs `test_server.py`) | **pass** | `phone-connect: 336 checks passed` (334 on the pre-merge head) |
| phone-connect `server/test_overlay_menu.py` | **pass** | `overlay-menu: 99 checks passed` |
| phone-connect `test.mts` | **pass** | `phone-connect cli: 17 checks passed` |
| phone-connect `overlay-menu.test.mjs` | **pass** | `overlay-menu cli: 76 checks passed` |
| `framework/spec/check-overlay-menu.mjs` | **pass** | `overlay-menu@1: 582 checks ok` |
| phone-connect `test_overlay_menu.py` (route test from B-0015 s11) | **FAIL** | `overlay-menu: 43 FAILED, 49 passed`. Same count on the pre-merge head `ed7d20f4e`. Not in CI. See "Still open". |
| Every other plugin `test.py`, `toolbar.test.mjs`, `test.mts`; library templates; Python API + MCP smoke (console steps 6 to 10) | **pass**, one box-only failure | `codebase-changes/test.py` fails "the repo comes from the git remote" because my test clone's remote is a local path. Fails the same way on plain main `c760e163d`. |
| Node sweep, `AXF_BUILD_PROFILE=main-framework` (170 steps) | **167 pass, 2 fail, 1 skipped** | see below |
| `node framework/cli/help-coverage.mjs --check` (the sweep step that was red on Dec 6) | **pass** | sweep step 135 |
| `node framework/cli/builds-store.mjs verify` | **pass on the merged tree, FAIL on this VPS's own checkouts** | see below |

Not run: the Playwright step of the console job (theme swap and reach walker; s1 was running it when this was
written) and sweep step 107 (axf-data on Postgres; needs Docker inside the test container).

### The two Node sweep failures

Neither comes from the merge. Both fail the same way on plain main `c760e163d` in the same container, under both
`AXF_BUILD_PROFILE=main-framework` and `all` (CI's value).

- **Step 27, `node framework/spec/check-reaper.mjs`**: `AssertionError: ss sees the test server`. The container had
  no `ss` tool. With `iproute2` installed it passes: `✓ vps-reaper@1: 15 checks`.
- **Step 32, `node deploy/claude-workers.test.mjs`**: stops at `✗ cost and runs per account`. It passed in GitHub CI
  on main in run 48017232498 (Dec 8), so this is this box, not the code. I did not find the cause.

### builds-store verify

- Clean clone of `048951727`: **exit 0**. `ok: the store is a valid builds@1 (1023 records, 4 demo); 7350 checks,
  everything from the old files is in the store`.
- This step's worktree (plain main): **exit 1**, 386 lines (`✗ all pending …` ×332, `✗ all queue …` ×54).
- `/opt/axf` (live checkout, plain main): **exit 1**, 54 lines (`✗ all queue x.…`).

The failures are on unmerged main and list old pending and queue entries missing from the VPS's local store. They are
not caused by this merge, but `verify` is red on the VPS today.

## Files that clashed and how each was resolved

From the merge commit message and `git show --cc 048951727`. Parents are main `c760e163d` and the PR head
`ed7d20f4e`, so all 21 build commits are kept and nothing was force-pushed.

Two files clashed, both add/add: main already had them and the build added them too.

| File | Clash | Resolution |
|---|---|---|
| `apps/console-web/plugins/phone-connect/assets/toolbar/phone-connect-overlay-menu.json` | line 21, button label | kept main's `"Open phone menu"` over the build's `"Open menu on phone"`; the rest is identical |
| `apps/console-web/plugins/phone-connect/web/OverlayMenuView.tsx` | line 214, same button label | kept main's `Open phone menu`; the rest is identical |

`git show --cc` prints no combined hunks, which confirms each file was taken whole from one parent (main). Both
merged files are byte-identical to main's.

One correction to the merge commit message: it says main got these files from PR #1129. GitHub shows they came from
PR #1125 (commit `bb0501fa0`, "Fix CI: overlay menu help, voice inventory, token manifest and a voice-reachable
button label"). PR #1129 is the text thread viewer.

Everything else merged without a clash. `plugin.json` carries main's version plus the build's commands (444 lines
added over main, 1 changed).

## PR #1125 fix is intact

PR #1125 (merged Dec 6 16:18 UTC, `bfb39d79e`) touched six files. In the merged tree:

| File | State |
|---|---|
| `phone-connect/assets/toolbar/phone-connect-overlay-menu.json` | identical to main (`6f40cf1b`) |
| `phone-connect/help.json` | identical to main (`45d9b6c4`) |
| `phone-connect/web/OverlayMenuView.tsx` | identical to main (`dcd9f415`) |
| `phone-connect/web/overlay-menu.css` | identical to main and to the PR head (`59fe4792`) |
| `framework/spec/fixtures/page-toolbar-voice.json` | identical to main (`91d4dda5`) |
| `phone-connect/plugin.json` | every line #1125 added is present, with the build's commands on top |

The two steps #1125 was written to fix both pass on the merged tree (table above).

## What the merge broke

Nothing found. No fix commit sits on top of the merge in s1's worktree at writing time.

| Check that was red on `ed7d20f4e` | Failing step then | Now |
|---|---|---|
| Build engine sweep (Node) | `node framework/cli/help-coverage.mjs --check` | passes; the help entries came in with #1125 from main |
| Web Dev Console (React/TS) + Python API | "Alerts + MCP client + axf_server…" | passes; the voice fixture and button label came in with #1125 from main |

## Dropped or redone from B-0015

Nothing dropped, nothing redone. The only build line that changed is the button label, which now reads
"Open phone menu" (main's wording from the #1125 fix).

## Release, PR #1120 and B-0015 status

- **Release:** not done at writing time. B-0015 is still under the Dec 6 pipeline-doctor-1 hold.
- **PR #1120:** `OPEN`, `mergeStateStatus: DIRTY`, head `ed7d20f4e`, last updated Dec 6 12:06 UTC. No CI has run on the merge.
- **B-0015 in the store:** `Fix landed · PR 1120`, "2nd to merge, waiting for B-0013 to merge", all 11 steps `in-pr`.
  It is not on the landing line.
- **This build (B-0047, PR #1153):** s4 completed; s1, s2, s3 and s5 building.

What is needed, in order:

1. s1 pushes `048951727` to `lander/overlay-drop-down-mic-mute-call-record` (a plain push; it is a fast-forward).
2. Main has moved to `2969efea9` since the merge. A trial merge of that into `048951727` is clean and none of the new
   main changes touch phone-connect or the overlay files, so no second conflict round is expected.
3. B-0015 is released from its hold so the lander takes PR #1120. CI runs once on it.

## Overlay menu commands

Checked on the live console (axf-console, port 7090), read-only:

- `GET /api/plugins/phone-connect/overlay-menu`: **404**
- `GET …/overlay-menu/capabilities`: **404**
- `GET …/overlay-menu/settings`: **404**

They do not answer, because the build is not on main. Main's `plugin.json` has no `overlay-*` commands. The merged
tree has all 14: `overlay-status`, `overlay-command`, `overlay-menu-open`, `overlay-mic-mute`, `overlay-mic-unmute`,
`overlay-mic-toggle`, `overlay-call-record-start`, `overlay-call-record-stop`, `overlay-bg-video-start`,
`overlay-bg-video-stop`, `overlay-bg-audio-start`, `overlay-bg-audio-stop`, `overlay-settings`,
`overlay-capabilities`. No command was sent to the phone.

## Android run and Phone Connect APK

**No new APK.** No Android run exists for the merged code.

The only APK with this build's work is from the Dec 6 run on the old PR head:
https://github.com/MossesX/AmberX-AXF/actions/runs/47645502605 (artifact `phone-connect-debug.apk`, not expired).
That run failed overall and predates the merge. Do not treat it as the new app.

After PR #1120 lands, the app to download is `phone-connect-debug.apk` from the `android.yml` run on main for that
merge commit.

## Still open at writing time

1. The merge is not pushed; PR #1120 is unchanged on GitHub.
2. B-0015 is not released, not landed.
3. No CI run on the merged head; the Playwright console step and the Postgres sweep step were not run here.
4. **`phone-connect/test_overlay_menu.py` fails 43 of 92 checks**, before and after the merge. B-0015's own report
   says it was never run against the real server code. CI does not run it (CI globs `test.py` only), so it will not
   block landing, but the overlay command routes are not proven by it: every `overlay.* is accepted / is queued /
   reaches the phone` check is red.
5. **The two manifest names B-0015's report flagged still do not match their classes** in the merged tree:
   the manifest declares `ai.amberx.phoneconnect.bgvideo.BackgroundVideoService` and
   `ai.amberx.phoneconnect.bgaudio.BgAudioReceiver`; the classes are in `ai.amberx.axf.phoneconnect.*`. The new APK
   is expected to crash on the first Background video or Background audio tap until that is fixed.
6. `builds-store.mjs verify` exits 1 on the VPS checkouts of main (not from this merge).
7. `deploy/claude-workers.test.mjs` fails on this VPS and in a local container, on main too; cause not found.

## Notes from the other steps

Only s4's part was on origin: `_claude/builds/reports/parts/land-overlay-mic-build-merge-main-pr-verify.md`
(branch `claude/land-overlay-mic-build-merge-main-pr--s4`). It checked at 13:20 UTC and found the same state: PR
#1120 open and dirty, B-0015 not on the landing line, overlay routes 404, no new APK. With a signed-in session it
also saw the rest of Phone Connect working: phone paired and online, recorder idle. Its facts are folded in above.

No parts from s1, s2 or s3 were on origin. From their live logs: s1 had the merge committed locally and was running
the full CI jobs before pushing; s2 had checked the #1125 fix against s1's local merge (intact) and was waiting for
the push; s3 was waiting for the push.
