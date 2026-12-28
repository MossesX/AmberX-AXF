# Names fit their background in every skin, and every label shows

Build `p-5e9e2713`, step `s-d67bc1ea` (Dec 28 2026). Rules version d28-17da43a4.

Brett: "sometimes the letters on the desktop apps don't fit in the background; they overflow. And it doesn't show
all the labels."

## What was wrong (measured at a phone's width, 412 px)

| Where | Before | Picture |
| --- | --- | --- |
| Names under the icons, Meadow, small icons | "Phone Connect", "Pipeline" and "Sandbox" were cut: a name could not be wider than 48 px and was clamped to two lines with the rest hidden | `shots/before-meadow-small-icons.jpg` |
| Plate and bubble names (Arctic, Sandstone, Neon, Diner, Funnies) | the plate had no room above and below the letters, so a tall face stood out of it | |
| "Put the wallpaper back as it was" (Desktop settings) | a button's words could not wrap, so they ran 24 px out of the button | `shots/before-wallpaper-button.jpg` |
| Dock, Meadow | apps snapped to the middle of the row, so the last one in sight sat half cut, and nothing said there were more | `shots/before-meadow-dock.jpg` |
| Dock, Coral (big controls) | the desktop's four buttons took the whole width: no app could be reached in the dock at all, and the desktop icons lay over each other | `shots/before-coral-dock.jpg` |

## What changed

- `apps/devconsole/desk/icons.css`: a name wraps onto as many lines as it needs and is never cut (no clamp, a word wider
  than its place breaks instead of running out); its background, padding included, is never wider than the icon's own
  place in the grid; small icons get names one size smaller; a plate and a bubble have room above and below the letters;
  an icon is never wider than its place in the grid.
- `apps/devconsole/desk/dock.css`, `dock.mjs`: an app snaps to the start of the row, clear of the edge; the edge with
  more apps past it fades, and a count on its corner says how many more ("+5"), kept right while the row is scrolled and
  when its room changes; the dock comes back where it was scrolled after a draw. On a phone the dock's icons get smaller
  when a skin's controls are big, so the four buttons and an app with the start of the next always fit.
- `apps/devconsole/desk/phone.css`: on a settings page a button is never wider than its row and wraps its words.
- `apps/devconsole/skins-gallery.clickthrough.test.ts`: the new part `words` (runs with the pictures, or alone with
  `--parts words`). In every skin of the library, at a phone's width: every name under an icon at all four icon sizes
  (whole, inside its background, inside the screen, clear of the next name), every button of Desktop settings, and the
  dock with every app open (inside the screen, says there is more at the start and at the end, every app whole once
  scrolled to). A failure names the skin, the size, the words and why, and saves a picture.

After: `shots/after-meadow-small-icons.jpg`, `shots/after-meadow-dock.jpg`, `shots/after-meadow-dock-scrolled.jpg`,
`shots/after-wallpaper-button.jpg`, `shots/after-coral-dock.jpg`.

## Proof

- Before the fix, the new part on Meadow and Sage: 8 of 24 failed (the cut names in Meadow at small icons, the
  buttons, both docks).
- After: `npx -y tsx apps/devconsole/skins-gallery.clickthrough.test.ts --parts words`, all 25 skins: all 277 checks
  passed.
- The whole drill (pictures and words, a phone and a computer, light and dark) on Meadow and Coral: all 86 checks passed.
- `node framework/cli/framework-rules.mjs check`: 17 rule checks passed. `node framework/cli/ci-scope.mjs tests --run`:
  155 of 184; the 29 that failed are old-console plugin and server tests that cannot start on the build box (Node 20
  has no `--experimental-strip-types`, no `python`, no `esbuild`, and `step:token-control`'s grant on the old Build
  Studio store). Every new-console test passed (devconsole-host, users, desktop-leave, tips, widgets, skins-library,
  check-theme, check-controls, console-control, action-commands, the rule checks).

## Known gaps

- The gallery test needs Docker (a throwaway Postgres) and Playwright, so it is a drill a build runs, not a CI job;
  CI does not start it. A skin added without running it is not stopped by CI.
- The "+5" on the dock is drawn with the dock's existing count badge asset (`badge:amberx.dock-count`, named "Windows
  open" in the asset map); it has no map entry of its own.
- The rule "Words always fit their background, in every skin" is not in `framework/schemas/framework-rules.json` on
  this branch; this step did not add it.
- Not looked at on a real phone; measured in Chromium at 412 x 915.
