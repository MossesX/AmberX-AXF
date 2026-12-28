# Proved on a phone-sized touch screen: the five things in Brett's video

Build `p-5e9e2713`, step `s-5f2f6b0a` (Dec 28 2026). Rules version d28-17da43a4 (the framework's shipped defaults).

Each thing Brett showed was done again the way he did it, by presses: with a finger on a phone-sized touch screen
(412 x 915, touch, an on-screen keyboard) and with a mouse on a computer (1440 x 900). The same drill ran twice, on the
code before this build's fixes (`09f1444a8`) and on the code after them (`e56d6ae5a`), against the real new console on
a throwaway Postgres 16.

    npx tsx deploy/devconsole-touch.drill.ts --label before|after --shots <dir>

| | Before | After |
| --- | --- | --- |
| Checks passed | 39 of 56 | 56 of 56 |
| Failed | 17, every one a thing Brett showed | none |

Skin: Meadow, light (the skin of the video), except where the bug is about another one.

## 1. "When you click use, it doesn't use it"

Done: the dock's Skins button, Try on on Meadow, then Use on Arctic.

| | Phone, touch | Computer |
| --- | --- | --- |
| Before | Arctic's card says In use, the desktop still wears Meadow | the same |
| After | the desktop wears Arctic at once; what is saved and what is worn are the same | the same |

![phone](prove-it-on-a-phone-sized-touch-screen/shots/phone-use.jpg)
![computer](prove-it-on-a-phone-sized-touch-screen/shots/computer-use.jpg)

## 2. "You can't close the keyboard. It flashes and pops right back up"

Done: the dock's Settings button, Desktop settings, a press on its search, "dock" typed, the keyboard closed with the
phone's Back key, then the field pressed again.

| | Phone, touch |
| --- | --- |
| Before | the keyboard came up by itself when the dialog opened (nobody pressed a field); closed, it came up again 5 times in 2.5 seconds |
| After | no keyboard until the search is pressed; closed, it stays closed, the field keeps the focus and "dock"; the next press on the field brings it up |

On a computer nothing changed and nothing was wrong: the dialog opens with the cursor in its search, and typing goes on
while the page draws again (before and after).

![phone](prove-it-on-a-phone-sized-touch-screen/shots/phone-keys.jpg)
![computer](prove-it-on-a-phone-sized-touch-screen/shots/computer-keys.jpg)

## 3. "The letters on the desktop apps don't fit in the background ... it doesn't show all the labels"

Done: Meadow with small icons; every app opened, so the dock has more than fit; Desktop settings scrolled to "Put the
wallpaper back as it was".

| | Phone, touch | Computer |
| --- | --- | --- |
| Before | "Phone Connect", "Pipeline" and "Sandbox" cut; the dock shows 2 of 7 apps and nothing says there are more; "Put the wallpaper back as it was" and "Put the desktop back as it was" run out of their buttons | nothing wrong (there is room) |
| After | all 7 names whole; the dock's edge fades and says "+5"; all 78 buttons of Desktop settings hold their words | the same as before, still right |

![phone](prove-it-on-a-phone-sized-touch-screen/shots/phone-names.jpg)
![computer](prove-it-on-a-phone-sized-touch-screen/shots/computer-names.jpg)

## 4. "All the settings dialogues blink"

Done: Desktop settings opened by presses, then a press on a switch inside it (the answer draws the whole page again).
Every open dialog, backdrop and menu was watched frame by frame. Then a menu on the desktop: a held finger on the
phone (near the dock), a right click on the computer.

| | Phone, touch | Computer |
| --- | --- | --- |
| Before | the dialog went down to 0 % solid on the press; the hold menu started at 55 % solid, so the dock showed through it while the finger was down; 0 % on the next draw | dialog 0 %; menu from 11 %, and it moved again on the next draw |
| After | 100 % solid on every frame; the menu solid from its first frame, nothing showing through it, and still solid on the next draw | the same |

A still picture cannot show a blink, so for the first picture the page's animations were slowed to a tenth and the
picture taken just after the press: before, the dialog is half gone and the page under it shows through; after, it is
solid.

![phone](prove-it-on-a-phone-sized-touch-screen/shots/phone-blink.jpg)
![computer](prove-it-on-a-phone-sized-touch-screen/shots/computer-blink.jpg)

## 5. The Settings page on the green gradient

Done: the green gradient wallpaper (Sea), then the dock's Settings button.

| | Phone, touch | Computer |
| --- | --- | --- |
| Before | the page is 0 % solid: its 38 pieces of words sit straight on the wallpaper | the same |
| After | a sheet of its own, 100 % solid; all 38 pieces read on it at AA (4.5 to 1) | the same |

![phone](prove-it-on-a-phone-sized-touch-screen/shots/phone-place.jpg)
![computer](prove-it-on-a-phone-sized-touch-screen/shots/computer-place.jpg)

## What could only be checked on Brett's real phone

None of this ran on his Galaxy S26 Ultra. It ran in Chromium on the build box, set to a phone's size with touch.

- **The keyboard is a stand-in.** The test browser has no on-screen keyboard. The drill's own comes up when a field
  that takes typing gets the focus or is pressed (unless the field says `inputmode="none"`), takes the lower 340 px
  away from the page, and goes away on Back with the focus left where it is. That is modelled on what the video
  showed; whether Samsung's keyboard and the app's web view honour `inputmode="none"` on a field that already has the
  focus, and bring the keyboard up on the next press, is only known on the phone. This is the one to try first.
- **A keyboard that floats over the page** (it does not give the page its room back when it closes) cannot be told
  from one that is still open. The fix does not cover that case (said by the step that made it); only the phone shows
  which kind his is.
- **The held finger** was a touch sent to the browser, held 750 ms. How long his phone waits, and whether the phone's
  own text selection or the app gets in first, is only seen there.
- **How it feels**: whether a blink is gone to the eye at his screen's 120 pictures a second, and how fast a press
  answers on his connection. The frames here were counted on a server.
- **The Phone Connect app's own frame** (its bars, its tabs, the notch): the page was tested by itself, not inside
  the app.
- **His own wallpaper picture**: the gradient of the video was used. The picture case was checked by the earlier
  step with a striped stand-in, not with a photo of his.

## Tests

- `deploy/devconsole-touch.drill.ts` (new, the only code this step adds): before 39 of 56, after 56 of 56.
- `node framework/cli/framework-rules.mjs check`: 27 rule checks passed. `check-theme`, `check-json-data-writes`: pass.
- `node framework/cli/ci-scope.mjs tests --run` for this step's files: 125 of 151 pass. The 26 that are red are old-console plugin tests that cannot start on the build box and read none of this step's files, the same 26 as in the steps before: Node 20 has no `--experimental-strip-types` (13), no `python` command (6), the hub tests' missing packages (6), and `token-control/test.mjs`.

## Known gaps

- The drill needs Docker and Playwright, so CI does not run it; it is run by hand before a change to the desktop lands.
- One skin (Meadow, light) and one wallpaper. The earlier steps' drills cover all 25 skins, light and dark.
- Voice was not part of this step (the video was all presses); the earlier steps tested Use by voice.
