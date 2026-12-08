# Verify: landing of B-0015 (overlay-drop-down-mic-mute-call-record)

Build land-overlay-mic-build-merge-main-pr, step s4. Checked once on Dec 8 2026, about 13:20 UTC (8:20 AM ET). No waiting or polling.

## Result

**Not landed.** PR #1120 is still open and conflicts with main. B-0015 has not landed. The overlay-menu commands do not exist on the live console. No Android run on main contains this build, so no new Phone Connect APK has been built from it yet.

## PR #1120

- https://github.com/MossesX/AmberX-AXF/pull/1120
- `state: OPEN`, `mergedAt: null`, `mergeCommit: null`, `mergeStateStatus: DIRTY`
- Head `lander/overlay-drop-down-mic-mute-call-record` is still at `ed7d20f4e` (Dec 6 11:45 UTC). The PR was last updated Dec 6 12:06 UTC.
- No merge of main has reached the lander branch yet. Steps s1 to s3 of this build work on their own `claude/land-overlay-mic-build-merge-main-pr--s*` branches, and the lander has not folded them into the PR.

## Build store / landing line / fix-pr

- `builds-store.mjs view`: `B-0015 overlay-drop-down-mic-mute-call-record: Fix landed · PR 1120`. "2nd to merge, waiting for B-0013 to merge". All 11 steps are `in-pr`.
- `builds-store.mjs history`: the latest entries are lander touches every ~50 s (build revs 2633 to 2661, 12:54 to 13:19 UTC). There is no landed entry.
- `landing-line.mjs status`: B-0015 is **not on the landing line**. The line holds only B-0090 (fix-archive-build-detail-reach-rows, running-ci) and B-0046 (Fix PR #1154 open).
- `deploy/lander/fix-pr.mjs status`: attempt 2, PR #1125 `Fix landed` (Dec 6 16:18 UTC). Attempt 1, PR #1123, was CI red.
- Not landed or complete. To move it, the hold from pipeline-doctor-1 (Dec 6) must be released. Then the lander has to push the merged branch onto PR #1120 and run CI.

## Phone Connect commands on the live console (axf-console, port 7090)

The plugin itself is loaded: `phone-connect` v0.2.0, `server: loaded`, no error. Only GET routes were probed. No POST commands were sent to the paired phone.

| Command / route | Answer |
|---|---|
| `GET /api/plugins/phone-connect/status` | 200: paired, device `phone-b01dff06…` |
| `GET /api/plugins/phone-connect/recorder/status` | 200: `running:false, parts:0, mic:false, presence: online` |
| `GET /api/plugins/phone-connect/commands` | 200: the phone command queue (latest 13:12 UTC) |
| `overlay-status`: `GET /api/plugins/phone-connect/overlay-menu` | **404 Not Found** |
| `overlay-capabilities`: `GET …/overlay-menu/capabilities` | **404 Not Found** |
| `overlay-settings`: `GET …/overlay-menu/settings` | **404 Not Found** |
| `overlay-command` / `overlay-mic-mute` / `-unmute` / `-toggle` / `overlay-call-record-start` / `-stop` / `overlay-bg-video-start` / `-stop` / `overlay-bg-audio-start` / `-stop` / `overlay-menu-open`: all `POST …/overlay-menu/command` | Not sent. The route is not mounted, so it is the same 404 as above. |

The plugin.json on main has no `overlay-*` commands. Main's phone-connect commands with recording in the name are only `recorder-start`, `recorder-stop` and `recorder-status`. The full overlay command set above exists only on the PR head `ed7d20f4e`. The same holds for `framework/spec/OVERLAY-MENU.md`, which is not on main.

## Android CI / Phone Connect APK

- `gh run list --workflow android.yml --branch main`: no run for a PR #1120 merge commit, because none exists. Recent main runs:
  - 48026875367 (PR #1150 merge, Dec 8 09:11, success, 22 s): no artifacts (no Android paths changed)
  - 48017232498 (PR #1148 merge, Dec 8 08:11, **failure**): has `phone-connect-debug.apk`, but that APK is main without B-0015
- The only APK that contains the build's work is from the pre-merge run on the lander branch: https://github.com/MossesX/AmberX-AXF/actions/runs/47645502605. It is `workflow_dispatch` on `lander/overlay-drop-down-mic-mute-call-record` at `ed7d20f4e`, Dec 6 11:45 UTC, and the run **failed** overall. The artifact is `phone-connect-debug.apk` (id 15986640234), not expired. It is 162+ commits behind main and was built before the merge. It is not the landed app.
- **No new Phone Connect APK yet.** After PR #1120 lands, it will be the `phone-connect-debug.apk` artifact of the `android.yml` push run on main for that merge commit.

## What is needed

1. Release B-0015 from the pipeline-doctor-1 hold (Brett's order on Dec 6). Only a release or an archive moves it.
2. The lander merges the s1 to s3 work (merge of main plus conflict fixes) into `lander/overlay-drop-down-mic-mute-call-record` and pushes it to PR #1120. CI then runs once.
3. When it is green and landed, run this check again. The overlay-menu GETs should return 200, and the main android.yml run for the merge commit should carry `phone-connect-debug.apk`.
