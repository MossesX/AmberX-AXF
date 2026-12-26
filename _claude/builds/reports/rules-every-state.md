# Rules: every state, on every screen size

Step *Layout → Every state, on every screen size* of the Rules plugin (new console, `apps/devconsole`).
Branch `claude/pv1-p-9a3c1c05`. Dec 25 2026. Model: Fable.

Every state of the Rules screen is now designed: each says what happened and what to do next. The screen was run in
a real browser (Chromium, the Dev Console host in-process on stand-in walls) at every size below, looked at, and
fixed where it was wrong.

## What each state shows

| State | What shows | The way on |
| --- | --- | --- |
| Loading | Grey shapes where the real things will be: the desktop's icons before the first answer, the list's rows on the same grid, the opened rule's name, states and parts | none needed |
| No rules | **No rules yet**, and what a rule is | **New rule** (keyboard lands in its name) |
| Nothing found | **Nothing found**, what was searched | **Show every rule**; **Search every rule for "…"** |
| One rule / 500 rules | The same list; a long one is drawn 60 rows at a time | scroll, or **Show more** |
| Very long text | Names end cleanly in the list, wrap in full in the opened rule | open the rule |
| An error | **Rules could not be shown**, nothing was changed, it is logged, and what the screen said | **Try again**, **Back to the desktop** |
| Offline / no answer | A strip at the top: **Offline** or **No answer**, the time the screen is from, what is kept | **Try now**; clears by itself |
| Rules store away | The shipped rules, read only, with a note; the top line says **Not known** | **Try again** in the note |
| Not allowed | **You may not see Rules** (screen), **You are signed out** / **Not allowed** (session) | **Back to the desktop**, **Sign in on axHub** |

Before (a grey sentence, a raw exception, a crowded phone toolbar): ![before](rules-every-state/before.png)

## Screenshots

Each sheet holds, in order: no rules, nothing found, first load, list loading, rule loading, one rule, 500 rules,
500 rules at the end, long names, long names in comfortable rows, a long rule, error, not allowed (screen), not
allowed (session), offline, store away.

| Size | Sheet |
| --- | --- |
| Phone upright, 412 x 915, touch, light | ![](rules-every-state/phone-light.png) |
| Phone upright, dark | ![](rules-every-state/phone-dark.png) |
| Phone sideways, 915 x 412 | ![](rules-every-state/phone-sideways-light.png) |
| Small laptop, 1280 x 720, light | ![](rules-every-state/laptop-small-light.png) |
| Small laptop, dark | ![](rules-every-state/laptop-small-dark.png) |
| Large laptop, 1728 x 1000 | ![](rules-every-state/laptop-large-light.png) |
| Very wide, 2560 x 1200 | ![](rules-every-state/very-wide-light.png) |
| Large text (1.4 times the skin's text size) | ![](rules-every-state/large-text.png) |
| Every skin, light, laptop (a rule open, offline strip) | ![](rules-every-state/skins-light-laptop.png) |
| Every skin, dark, laptop | ![](rules-every-state/skins-dark-laptop.png) |
| Every skin, light, phone (nothing found) | ![](rules-every-state/skins-light-phone.png) |
| Every skin, dark, phone | ![](rules-every-state/skins-dark-phone.png) |
| Keyboard focus on the empty state's press | ![](rules-every-state/keyboard-focus.png) |

"Every skin" is the eleven a person can pick for an app: the default and Harbor, Meadow, Sandstone, Rosewood, Arctic,
Daybreak, Sage, Coral, Terminal, Neon, each in light and dark (22 looks).

## What was wrong and is fixed

Found by looking at the screens, not guessed:

1. **Empty, error, offline and not allowed were one grey sentence** (the error was the raw exception; offline was a
   toast that went away). Now a state block each: a word with its dot, a sentence, the presses.
2. **No loading state at all.** Now grey shapes, shown only after 150 ms without an answer. The rule's part is drawn
   where it will be and as wide as it will be: measured 410 = 410 px (phone), 480 = 480 px (laptops), 368 = 368 px
   (very wide), so nothing moves when the rule comes.
3. **Phone toolbar ran into its title** and could be squeezed to nothing (the part's head could shrink). Tools now go
   under the title where they do not fit.
4. **Phone held sideways showed one row**: the top line took the room. In a short window the top line now starts the
   list and scrolls away with the rows (4 rows in sight after a scroll).
5. **Tap targets under 44 px wide**: the ⋯ button (23 px), Undo (32), Fold (27), the grip (23). All at least 44 x 44.
6. **500 rules took over a second per press on a slow phone**: every press drew all 500 rows. The list is now drawn
   60 rows at a time. A local redraw on a 4 times slower CPU: 99 to 140 ms with 500 rules (53 rules: 56 to 81 ms).
7. **A long answer was not packed**: the server now gzips (stylesheet 244 KB to 44 KB, the shell's answer 44 KB to
   8 KB, measured on the real `server/main.ts`).
8. **Every list press said the whole summary in a toast with a long Undo** once anything had been changed (the list's
   own Undo tool was taken for a change). A list that is only asked for says nothing now.
9. **Roomy skins (Meadow, Sandstone, Coral, Rosewood) made every press 100 px or more on a phone**: the 44 px rule was
   13 steps of the skin's spacing. It is now 44 px whatever the skin (`max(row height, 2.75rem)`), and glyphs follow
   the text size.
10. **In skins with a bigger scale the name's column collapsed to nothing** beside an open rule (Neon, Meadow,
    Sandstone). After each draw the page measures the name's column and drops columns until the name has room; one
    more step (tiny) puts the state under the name.
11. **A press made while the page fitted its windows was lost.** It now runs right after. A double tap is still one.
12. **Keyboard focus could be lost** when another draw landed between a press and its answer. Where the keyboard goes
    next is kept until that control has it.
13. The store-away note sat against the edge with no way on; it has its edges and **Try again**.
14. With no rules the top line said "No rules yet. There are no rules yet."; the sentence now says what that means.

## Checked, with the result

| What | How | Result |
| --- | --- | --- |
| No sideways scroll, no page error, no press under 44 px on touch | every state x 5 sizes light, 2 sizes dark (112 screens) | none found |
| Light and dark, every skin; text contrast of the new parts (WCAG AA) | 22 looks, contrast worked out in the page | all new text 4.9 : 1 or more |
| Large text | text size x 1.4, phone and laptop | nothing clipped, no sideways scroll |
| Keyboard, focus in sight | Tab to each state's press, Enter; 150 Tabs down and 60 back through 500 rows | 22 of 22 checks; focus never under the column names |
| Screen reader | roles and names read from the page | empty and offline `status`, error and not allowed `alert`, loading `aria-busy`, shapes hidden |
| Voice | `POST /api/shell/voice` (the route Phone Connect uses) | "new rule" opens the form; "show every rule" clears the filters |
| Reduce motion | browser set to reduce | shapes do not pulse; with motion allowed they do |
| Fast | see 2, 6, 7 above | a quick answer never flashes the shapes |
| Nothing lost | offline with a rule open | the screen stays readable; it clears by itself when the connection is back |

Tests: `rules.test.ts` 240 checks (11 new: the empty states and their presses, the retry, the short window, the
layout a rule will open in, a failed screen's code, no rules at all), `host.test.ts` 244, `page-errors.test.mjs` 38
(1 new), `sandbox.test.ts` 78, `panes.test.ts` 38, `asset-map-e2e` 9. `framework-rules.mjs check`: 25 rule checks
passed. `ci-scope tests --run`: 244 of 301, the same 57 as the step before (no Docker, no pip, Node 20 flags on this
machine); nothing that passed before fails now.

## Not done here, written down

- **Three light skins' own primary button is 4.4 : 1** (Meadow, Sandstone, Arctic: button text on the accent), just
  under AA's 4.5. It is the skins' colour pair, on every primary button in every app, not this screen's. It needs a
  fix in those themes.
- **A person who is signed in but not an admin gets the host's JSON answer instead of a page** when loading the
  address. The page's own states cover a session that ends while it is open; the first load is the host's wall.
- **Try now on the desktop's own "did not answer" state is the page's retry, not a shell command**: with the shell
  away there is no command to run. Inside the Rules screen Try now is `rules.open`.
- In the roomiest skins on a small laptop with a rule open, the list shows the top line first and a row or two under
  it until it is scrolled or the filters are folded.
- Phone Connect: no new command was added (every new press runs a command that already exists), so nothing to update.

## Files

`apps/devconsole/main.mjs`, `apps/devconsole/plugins/rules/index.ts` and `rules.test.ts`,
`apps/devconsole/server/host.ts` (a failed screen keeps its code), `apps/devconsole/server/main.ts` (gzip),
`apps/devconsole/page-errors.test.mjs`, `apps/devconsole/README.md`, `framework/ui/axf.css`,
`framework/core/engines/console-assets.mjs` (the new parts in the asset map).
