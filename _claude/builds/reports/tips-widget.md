# The tips are a small widget on the desktop, not a dialog

Build pv1, plan `p-0ca060be`, step "The tips are a small widget on the desktop, not a dialog" (Fable, headless, Dec 27
2026). Brett (voice, on his phone in the console app): "They're supposed to just come up over the desktop, bro.
They're not supposed to take up the whole" screen. Then: "the tips should be a widget, dude."
Rules version: d27-e5782169 (the framework's shipped defaults).

## What changed

- **The tips dialog is gone**: no dialog, no backdrop, nothing dimmed or blocked. `tipsDialog` and its rules are
  removed from `apps/devconsole/main.mjs` and `desktop.css`, and the mapped asset `dialog:amberx.desktop-tips` from
  the asset map.
- **The tips are the first desktop widget** (the type the step before this one made): a small card the desktop draws
  over the wallpaper and **under every window**. The icons, the bottom bar and the desktop's hold menu work while it
  is up, and it **takes no keyboard focus** when it comes up. A screen reader is told quietly: one polite line with
  the tip, again when it is turned.
- **One tip at a time**: its icon, its words, which one it is ("2 of 9"), **Show me** where the tip has one, the one
  before and the next (two presses, a swipe sideways over its words, the arrow keys, "next tip" / "previous tip"), an
  **X** in its corner and a small menu (its More button, a hold or a right-click) with Size, Move to and **Don't
  show tips**.
- **The X puts it away** until the next time the desktop opens under the rules there were: at most once an hour, both
  switches, never by itself under something that is open. Escape on the card and "close the tips" do the same.
- **Dragged** by finger or mouse, it stays inside the screen and never covers the dock, and **each person's spot is
  remembered** in their own row on axHub: one for a narrow screen, one for a wide one, carried to any other size by
  its share of the way across and down.
- The desktop's hold menu (**Tips**) and "show me the tips" bring it back; "close the tips" and "turn off the tips"
  keep working. Settings dialogs are not changed.
- **The card is a plain reusable piece of the framework.** What makes a widget such a card is now part of
  desktop-widget@1 for any widget (`framework/core/engines/desktop-widget-rules.mjs`): a read may answer `icon`,
  `pages` (`{ at, of, next, previous }`), `close`, `menu`, `snug` and `away`. The Brief (p-98490831) puts its cards
  on the desktop with the same fields; neither The Brief nor a widget manager was built here.
- A card starts on the first tip the person has not seen; once they have seen them all, on the one seen longest ago
  (one tip at a time would otherwise show the same first tip every hour).
- Phone Connect is 1.0.2 (its tip is shown on the card; the new phrases reach it like every other command).

## Size, as measured in the browser

| Screen | The card | Of the screen |
|---|---|---|
| Phone upright, 412 x 915 (Galaxy S26 Ultra size) | 198 x 186 px with its tallest tip | 48% of the width, 20% of the height |
| Phone on its side, 915 x 412 | 358 x 100 px (its presses share the top line with its name) | 39% of the width, 24% of the height |
| Computer, 1440 x 900 | 174 x 163 px | 12% of the width, 18% of the height |
| Phone upright, the words 30% bigger | 197 px wide, taller as the tip needs | never the full width |

Every press on a phone is at least 44 px. The look is the skin's tokens only; no rule names a skin.

## How it was tested

| What | Where | Result |
|---|---|---|
| The card, what its widget shows, one tip at a time, the first tip, both switches, the hour, under something open, Show me, every phrase by voice, the spot per person and per shape of screen, a second user's spot apart | `npx -y tsx framework/core/desktop-tips.test.ts` (CI: `desktop-tips-test`) | 166 passed |
| What a card is for any widget (`icon`, `pages`, `close`, `menu`, `snug`, `away`), in no Widgets list, never removed, read again when it changes, never the full width of a narrow screen | `npx -y tsx framework/core/desktop-widgets.test.ts` (CI: `desktop-widgets-test`) | 113 passed |
| Real browser, phone 412 x 915 with touch (upright and on its side) and computer 1440 x 900, light and dark: no dialog, no backdrop, no focus taken, the polite line, an icon and the bottom bar pressed and the hold menu opened while it is up, a window on top of it, never over the dock, the size limits, every tip whole, next / before, swipe, Show me, its menu, drag and the remembered spot, the screen turned, the text size turned up (the words alone, and the look's own size), the X and the hour, back from the hold menu, voice, the keyboard, a second user's spot apart, both switches | `AXF_PLAYWRIGHT=… npx -y tsx apps/devconsole/tips.clickthrough.test.ts --must-run` | 214 passed |
| The widgets' own click-through, unchanged, still passes | `AXF_PLAYWRIGHT=… npx -y tsx apps/devconsole/widgets.clickthrough.test.ts --must-run` | 124 passed |
| The host, the page and the image; the page's own script on a stand-in page | `apps/devconsole/server/host.test.ts`, `node apps/devconsole/page-errors.test.mjs` | 257 and 38 checks passed |
| Neighbours: settings pages, desktop settings, dock, look, leave, access, plugin contract, Phone Connect, users' desktops, icons, dock windows, walls proof | their own tests | passed |
| Exactly what CI runs for this change (shared core changed, so everything) | `node framework/cli/ci-scope.mjs tests --run` | 283 of 342 passed; the 59 that did not are this machine's (see the notes), none of the new console's or the framework core's |
| The rules' own checks for this change | `node framework/cli/framework-rules.mjs check` | 24 of 25 passed; the one named is not from this change (see the notes) |

The browser runs are not in CI (CI has no browser, like the other click-throughs).

## Pictures

Phone upright (412 x 915), light and dark:

![The card, phone, light](tips-widget/01-the-card-phone-light.jpg)
![The card, phone, dark](tips-widget/01-the-card-phone-dark.jpg)
![A window over it, phone](tips-widget/02-a-window-over-it-phone-light.jpg)
![Show me opened the desktop's menu; the card stays](tips-widget/03-show-me-phone-light.jpg)
![Its menu](tips-widget/04-its-menu-phone-light.jpg)
![Dragged to another spot, clear of the icons](tips-widget/05-dragged-phone-dark.jpg)
![Put away with its X](tips-widget/08-put-away-phone-light.jpg)

Phone on its side (915 x 412):

![On its side, light](tips-widget/06-the-screen-turned-phone-light.jpg)
![On its side, dark](tips-widget/06-the-screen-turned-phone-dark.jpg)

The text size turned up (the words 30% bigger; then the look's own size 30% up):

![Words 30% bigger, phone, light](tips-widget/07-text-size-up-phone-light.jpg)
![Words 30% bigger, phone, dark](tips-widget/07-text-size-up-phone-dark.jpg)
![The look's size 30% up, phone](tips-widget/07b-look-text-size-up-phone-light.jpg)
![Words 30% bigger, computer](tips-widget/07-text-size-up-computer-dark.jpg)

Computer (1440 x 900), light and dark:

![The card, computer, light](tips-widget/01-the-card-computer-light.jpg)
![The card, computer, dark](tips-widget/01-the-card-computer-dark.jpg)
![A window over it, computer](tips-widget/02-a-window-over-it-computer-dark.jpg)
![Its menu, computer](tips-widget/04-its-menu-computer-light.jpg)
![Dragged, computer](tips-widget/05-dragged-computer-light.jpg)

## Notes, and what is left

- **Not seen on his phone.** Everything above is a browser at his phone's size with touch. The sandbox approval is
  the first time it runs on the real one.
- **"An icon behind it."** A card nobody placed keeps clear of every icon, and an icon beside it is pressed as ever
  (tested). An icon the person drags the card on top of is under the card, like under any widget; the card moves away
  with one drag.
- **On its side the card is about a quarter of the short side** (two lines: its presses, then the words). It cannot
  be lower while every press stays 44 px.
- **Three things outside this step's files still speak of the dialog** and were left as they are:
  `deploy/devconsole-desktop.drill.ts` (the desktop drill looks for `[data-axf-tips-dialog]`, Got it and More tips:
  its tips part will fail until it looks for the card), `framework/spec/PORTING.md` (the deferred Kotlin twin's notes
  describe the dialog, and do not list the card fields of desktop-widget@1), and the generated schema
  `framework/schemas/json/desktop-widget.schema.json` (unchanged and still right: the card fields are what a read
  answers, never asset data).
- **Where the card's asset is.** The step before this one meant it as `framework/assets/desktop-widget/tips.json`.
  That folder is outside this step's files, so the same asset@1 document is `TIPS_WIDGET_ASSET` in
  `framework/core/desktop-tips.ts`, checked by the type's validator in the test. Moving it is a file move.
- **One flaky neighbour, not from this change**: `apps/devconsole/server/walls-proof.test.ts` failed once on "changes
  a link every way … none opens" (file links, random flips) and passed on the next two runs.
- **`framework-rules check` on this machine** names rule 8 (the check `plugin-lifecycle`) for a line in
  `apps/text-threads/_claude/shared/rules/RULES.md`. That file is a git-ignored copy `claude-sync` wrote when this
  session started; it is not in the repo and CI does not have it. On a clean copy of this commit the same check
  passes (64 plugins checked).
- **The 59 checks of the CI sweep that did not pass here** are the old console's and the other apps', and fail on
  this machine for its own reasons: no `python`, Node 20 (`--experimental-strip-types`, `jsdom` and `react` not
  installed), `/tmp/sweep` left by another run, and the same git-ignored `apps/*/_claude/shared/` copies
  (`plugin-lifecycle`, `check-settings-open`). Every check of the new console, the framework core, the asset map,
  the themes and the commands passed (`desktop-tips-test`, `desktop-widgets-test`, `devconsole-host`,
  `amberx-walls-proof`, `asset-map-e2e`, `settings-page-test`, `desktop-settings-test`, `check-theme`,
  `check-console-control`, `check-action-commands`, `check-json-data-writes`, `check-controls`).
- **The Brief.** A card of The Brief is a desktop widget its plugin lists in its manifest, whose read answers the
  same card fields (`snug`, `pages`, `close`, `menu`, `away`). If its cards should also come and go without being in
  the Widgets list, the host hands them to `createDeskWidgets` as `cards`, as the tips are.
