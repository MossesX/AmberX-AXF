# land-overlay-mic-build-merge-main-pr s2: PR #1125 fix survives the merge

Build: B-0015 overlay drop-down (PR #1120, head `lander/overlay-drop-down-mic-mute-call-record`).
Fix checked: PR #1125 `fix/overlay-drop-down-mic-mute-call-2`, merged to main as `bfb39d79e`.
Merged lander head checked: `849b27241` (step s1: merge of origin/main `048951727` plus one follow-up commit touching only test_overlay_menu.py, AndroidManifest.xml and OverlayMenu.kt; contains `bfb39d79e`). The same check was run on `048951727` before the push, with the same result.

## Method

Each hunk of `gh pr diff 1125` was reverse-applied (`git apply --reverse --check`, per file) against the
merged lander tree. A clean reverse-apply means every line the fix added is still present with its context.
Where a hunk did not reverse-apply, the file was compared line by line with origin/main.

## Files checked

| File | Result |
|---|---|
| apps/console-web/plugins/phone-connect/assets/toolbar/phone-connect-overlay-menu.json | intact (all hunks reverse-apply; identical to the fix) |
| apps/console-web/plugins/phone-connect/help.json | intact (all hunks reverse-apply; identical to the fix) |
| apps/console-web/plugins/phone-connect/plugin.json | intact (both added lines present; the build's commands and settings sit on top) |
| apps/console-web/plugins/phone-connect/web/OverlayMenuView.tsx | intact (all hunks reverse-apply; identical to the fix) |
| apps/console-web/plugins/phone-connect/web/overlay-menu.css | intact (all hunks reverse-apply; identical to the fix) |
| framework/spec/fixtures/page-toolbar-voice.json | intact. The file is byte-identical to origin/main. The `count` hunk no longer reverse-applies only because main has since regenerated the fixture (count 150 -> 155, phrases 155). Both phrases the fix added (`toolbar:phone-connect-overlay-menu/button:open`, `.../button:refresh`) are present. |

Beyond the fix, the merged tree adds the build's own phone-connect web files on top
(`OverlayMenuSettings.tsx`, `index.tsx`, `settings.tsx`); none of them touch a line of the fix.

## Result

No hunk of PR #1125 was undone by the merge. Nothing restored, no commit pushed to the lander branch.
