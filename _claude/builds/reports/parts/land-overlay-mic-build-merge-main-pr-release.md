# B-0015 release: hand-back to the lander (step s3)

Build `land-overlay-mic-build-merge-main-pr`, step s3. Checked Dec 8 2026, 14:46–14:48 UTC.

**Result: release refused (active place). B-0015 is still on pipeline-doctor-1's hold and has not been handed to the lander.
Nothing was worked around and nothing was merged by hand.**

## What is ready

| Check | State |
|---|---|
| Lander branch `lander/overlay-drop-down-mic-mute-call-record` | head `849b27241` = s1's merge of main `048951727` + s1's fix-up `849b27241` |
| s2 (PR #1125 fix intact) | passed, pushed nothing (report `land-overlay-mic-build-merge-main-pr-fix1125.md`); #1125 commit `bfb39d79e` is an ancestor of the head |
| `gh pr view 1120 --json mergeable,mergeStateStatus,headRefOid` | `{"headRefOid":"849b272411b0afc0f18812d49b65dbc3bef799f0","mergeStateStatus":"CLEAN","mergeable":"MERGEABLE"}` (no longer dirty) |
| CI on the new head | the broker-token push started no run (`android.yml` has no `pull_request` / `lander/**` push trigger). Dispatched once: `gh workflow run android.yml --ref lander/overlay-drop-down-mic-mute-call-record` → run [48085431875](https://github.com/MossesX/AmberX-AXF/actions/runs/48085431875) (workflow_dispatch, head `849b27241`, in progress at 14:48 UTC). Do not re-run it. The lander dispatches only when the head has no run (`deploy/lander/run.mjs`, `ci.ci === 'none'`), so it will read this run and will not start a second one |
| `node framework/cli/main-hold.mjs status` | `Main is patched: every open build merges main before it continues or lands.` / `state patched since 2026-12-08T09:12:34.858Z` / `re-pull owed since 2026-12-08T09:12:34.858Z (main 900d368ac40b) · 4 build(s) merged it`. Not a red-main hold; PR 1120's head contains `900d368ac` |

## Expected state

```
$ node deploy/expected-state/expected-state.mjs launch overlay-drop-down-mic-mute-call-record --why "merged main into PR 1120, releasing for landing"
expected-state: The allowed lists were removed (one build ID, Nov 30 2026): the watchdog judges by the builds store. A session may run for a build that has an ID and is not complete; nothing is put on a list. To let a rejected build run, un-reject it; the Pipeline Autofixer is never touched.
exit=3
```

The `launch` subcommand is retired. There is nothing to record: the watchdog reads the builds store.

## The release, and what refused it

The pipeline's release is `pipeline2.mjs act <build> release` (`apps/console-web/plugins/build-orchestrator/pipeline2.mjs`,
`actBuild` → `case 'release'`). It is not owner-only. `pipeline.mjs release` only covers queued builds
(`framework/core/build-pipeline.mjs` `isHeld` requires `status === 'queued'`), so it does not apply to a stopped build.

```
$ node apps/console-web/plugins/build-orchestrator/pipeline2.mjs act overlay-drop-down-mic-mute-call-record release \
    --why "merged main into PR 1120 (head 849b27241, mergeable/clean, CI run 48085431875 started), releasing for landing" \
    --by "land-overlay-mic-build-merge-main-pr/s3"
land-overlay-mic-build-merge-main-pr has the active place: release overlay-drop-down-mic-mute-call-record once that build has landed, or cancel it
exit=2
```

Why: B-0015 is `failed` from `running-ci`, so `P2.holdsActive` counts it as wanting the active place. The guard in `case 'release'`
refuses while another build has that place. The build doing this repair (`land-overlay-mic-build-merge-main-pr`) has it.
This is circular: the repair build cannot finish its s4 (verify B-0015 landed) until B-0015 lands, and B-0015 cannot be
released until the repair build has landed.

`run-ci`, which would put B-0015 back at Running CI after the release, is refused on a held build too ("on hold: release it first").
That is why it was not tried.

## What is needed (who clicks what)

Brett, once `land-overlay-mic-build-merge-main-pr` has landed or left the active place:

1. Build orchestrator → **B-0015** (overlay-drop-down-mic-mute-call-record) → **Release**, then **Run CI**.
   The same from a shell on the VPS:
   ```
   node apps/console-web/plugins/build-orchestrator/pipeline2.mjs act overlay-drop-down-mic-mute-call-record release --by brett --why "PR 1120 merged with main, CI started on 849b27241"
   node apps/console-web/plugins/build-orchestrator/pipeline2.mjs act overlay-drop-down-mic-mute-call-record run-ci --by brett
   ```
2. The lander then reads run 48085431875 on `849b27241` and lands PR #1120 on green.
   If main has moved by then, it pulls main into the PR first, which gives a new head and one new run. That is the lander's own step.

Faster alternative: if Brett wants B-0015 to land before this repair build, he can **Cancel** `land-overlay-mic-build-merge-main-pr` once s4 and s5 have
reported. That frees the active place, and the two commands above then work straight away. That choice is his, so it was not made here.

A console alert (systems check, source `build-orchestrator`, key `release-overlay-drop-down-mic-mute-call-record`) carries
these steps.

## Landing line at the time

```
$ node framework/cli/landing-line.mjs status
 1. fix-archive-build-detail-reach-rows-2 (build B-0101) · running-ci · fixes archive-build-detail-reach-rows-tagged (attempt 2)
 2. archive-build-detail-reach-rows-tagged (build B-0046) · Fix PR open · 2nd to merge, waiting for build B-0101
      └ fix 1: fix-archive-build-detail-reach-rows #1154 · fix/archive-build-detail-reach-rows · CI red
      └ fix 2: fix-archive-build-detail-reach-rows-2 #1155 · fix/archive-build-detail-reach-rows-2 · Fix PR open
```

B-0015 is not on the landing line: it stays held until it is released.
