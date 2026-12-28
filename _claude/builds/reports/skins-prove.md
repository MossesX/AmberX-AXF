# Skins proven on a phone and a computer (pv1 plan `p-ccf05508`, step 4)

Rules version: d28-17da43a4 (the framework's shipped defaults).

The step: at phone and computer width, light and dark, by tap and by voice, as Brett and as a second user, open the
Skin Manager and try on every skin with three windows open; Keep one, put one back, use one, make a copy, change it,
share it, delete it while it is in use. Every window follows at once and loses nothing typed; the second user's desktop
never changes; the sizes, button side and wallpaper a user set stay as they were set.

## Result

`apps/devconsole/skins-prove.clickthrough.test.ts` (real console as its own process, Postgres 16, Chromium, two
signing doors): **145 / 145** on the final code. Four rounds:

| Round | How | Checks |
| --- | --- | --- |
| Computer, light | tap | 34 / 34 |
| Computer, dark | voice (`POST /api/shell/voice`, as Phone Connect sends it; the page is never reloaded) | 34 / 34 |
| Phone, light | tap (a finger's tap; the dock's tap-to-confirm honoured) | 34 / 34 |
| Phone, dark | voice | 34 / 34 |
| Set up + the second user's own desktop | | 9 / 9 |

In every round, with Build Studio (real rows), Sandbox and the Skin Manager open and words typed into two windows and
not sent: all **25 skins** are tried on in turn, and each one is worn at once, every window is still open, every window
reads the skin's tokens and type, the typed words are still there, and Brett's large window bar, buttons on the right,
large icons and sea wallpaper stay as he set them. Then: a settings dialog open with a search typed in it (a skin said
by voice is worn, the dialog stays open with its words, its title reads at AA on its head), Put it back, Keep, Use,
Make a copy, rename it and change its main color, its live picture follows, Offer it to everybody (it shows in the
second user's list), use it, delete it while in use (asked first, says it goes back to Harbor): the desktop goes back
to Harbor on the same side, and the copy leaves her list. At the end of every round her skin (Meadow, dark), side,
look key and window buttons are exactly what they were at its start.

## What was broken, and is fixed

Found by running the drill and looking at its pictures. None of these showed up in the earlier unit tests.

| What was wrong | Why | Fix |
| --- | --- | --- |
| **A skin said by voice (Phone Connect) never reached a desktop already open on the computer**, until something else redrew it (30 s with Build Studio open, never otherwise) | the page only drew again after its own presses | the host counts every command a shell runs (`turn`, `server/host.ts`, through `shell.ran`); `GET /api/shell/leave` and `GET /api/shell` carry it; the page reads it every 2 s, in a browser and in the app, and draws again when it moved (`desk/leave.mjs`). Not in the middle of a press, a drag or an open menu |
| **"Put it back" by voice went to edit mode** ("Edit mode is off") instead of putting the skin back | two commands share the exact phrase; the first by id won | `amberx-shell.ts` `voice()`: when the first exact match answers `invalid` (nothing to act on), the next command with that phrase is asked |
| **"Make the main color …", "set the corners to …" never worked by voice** | the phrase hands over only the value; the command wanted `part` | `skins.change` works out the part from the value (a colour code or a colour theme's name is the main color; else the part whose choice is called that; a word on no list says what it takes) |
| **"Confirm delete the skin" asked again forever** | an exact phrase hands over no words, so the confirm was never seen | phrases are `* delete the skin` / `* delete the skin copy` ("confirm" / "yes" come as the words) |
| A copy named by voice came out in small letters | voice words are lowered | a said name starts with a capital |
| **Make a copy put the copy's id on the clipboard** (silently on a computer; a warning toast on the phone) | the answer field was `copy`, which the page treats as words to copy | the answer is `made` |
| **A filled dialog head's title was dark on the accent** (Boardroom navy, Diner red): unreadable | the base sheet colours the head but its heading keeps `--fx-text` | `desk/skin.css` gives the heading `--fx-accent-text` (the base sheet itself is left alone: the old console bakes it) |
| **A field the page redrew while it was typed in saved half a word** (`#0f766` for `#0f766e`, refused with a 400) | Chrome fires `change` on the old field as a draw takes it away, while it is still on the page | page and settings fields skip a `change` fired during a draw (`painting`, `desk/draw.mjs`); the field drawn in its place keeps the keyboard and the words and saves when it is left |
| **amberx-shell test red on the branch**: the `desk-skin` engine (step 1) was not run by the shell | missing from `amberx-engines.ts` | registered |
| **X Gallery's type check red** (CI bakes framework/core into it) | `amberx-skin-library.test.ts` called `shell.emit`, which the shell has not got (it did nothing) | the line is gone |
| **Pitch's light side read like Graphite** (both plain white with grey hairlines) | | Pitch White's frames and dividers are ink black: the black side turned inside out. Fixtures regenerated. Before / after below |

Pictures looked at and found fine: the twenty-five on the contact sheet, every drill picture (try-on of Funnies and
Pitch, the dialog in Diner, the copy editor, the delete question, the end of each round, her desktop).

| | | |
| --- | --- | --- |
| ![](skins-prove/shots/pitch-light-before.jpg) Pitch light, before | ![](skins-prove/shots/pitch-light-after.jpg) Pitch light, after | ![](skins-prove/shots/graphite-light.jpg) Graphite light |

## The contact sheet: which stay?

All twenty-five as they really run (computer desktop light / dark, two windows with a row's menu light / dark, the
Settings page with a dialog, the phone light / dark), in the two groups. Shot again on the final code:
`skins-gallery.clickthrough.test.ts` **827 / 827**.

- [Professional (16)](skins-prove/contact-sheet-professional.jpg)
- [Fun (9)](skins-prove/contact-sheet-fun.jpg)
- [All twenty-five](skins-prove/contact-sheet.jpg)

A skin Brett turns down goes in `skins.declined` in `framework/libs/skins/library.json` and is offered nowhere.

## The drill's pictures

| | | |
| --- | --- | --- |
| ![](skins-prove/shots/desktop-light-tap-trying-funnies.jpg) Computer: Funnies tried on, three windows | ![](skins-prove/shots/desktop-dark-voice-dialog-diner.jpg) Computer dark: Diner said with a dialog open | ![](skins-prove/shots/desktop-light-tap-delete-question.jpg) Deleting the copy in use asks first |
| ![](skins-prove/shots/phone-dark-voice-trying-funnies.jpg) Phone dark: Funnies by voice, Keep / Put it back | ![](skins-prove/shots/phone-light-tap-copy-editor.jpg) Phone: the copy editor (title reads now) | ![](skins-prove/shots/second-user-desktop.jpg) The second user's desktop, hers alone |

Every picture: `skins-prove/shots/`.

## What CI runs, run here first

| Check | Result |
| --- | --- |
| framework/core type check as X Gallery bakes it (re-bake, `tsc --noEmit`, `npm run build`) | clean after the fix above; build ok |
| next-ts template (`axf init` + `npm install` + `npm run build`) | builds |
| old web console's theme checks: `check-theme.mjs`, and `theme-swap.mjs` on a re-baked, built copy in /tmp (the repo's console is not touched) | 1339 files conformant; every colour, transparency and size follows |
| `bash deploy/dryrun/devconsole.sh` as `nobody` (cannot write /root) | exit 0 |
| db walls (`db-walls.test.ts`) as `nobody`, throwaway Postgres 16 | 100 / 100 |
| `amberx-no-disk-writes` 149, `amberx-e2e` 59, as `nobody` | pass |
| walls proof (`walls-proof.test.ts`) as `nobody` | 376 / 376 |
| access check (`amberx-access.test.ts`) | 25 / 25 |
| every new-console and framework-core check in scope (59, from `ci-scope.mjs tests`) | 59 / 59 on the final code |
| `ci-scope.mjs tests --run` (everything: a shared asset changed) | 289 / 348 on this box. `asset-map-e2e` was mine (it compares `/api/shell` whole and the new `turn` moves): it now treats `turn` like a window's `z`, 9 / 9. The other 58 are this box, the same list as the last two reports: python / pip (PEP 668), Node 20 without strip-types (old console `.mts` plugin tests, `step:*`), no jsdom, `deploy-helpers`, `init-templates`, `check-windows` |
| `framework-rules.mjs check` | 27 rule checks pass |
| `check-theme-contrast` (62 themes), `check-skins-library` 233, `check-skin-coverage`, `check-appearance` 139, `check-design-language` 676, `check-skin` 500, `shared-assets check`, `axf validate --framework` 665, `check-json-data-writes`, `check-controls`, `token-registry check` | pass |
| unit tests: `amberx-shell` 221 (3 red before), `amberx-skin-library` 57, `skins.test` 57 (new: shared phrase, editor by voice, delete by voice, no clipboard field), `host.test` 278 (new: the turn moves with a command), `amberx-edit` 134, `desktop-leave` 45, `page-errors` 38 | pass |

apps/console-droid did not change, so its unit tests were not needed.

## Gaps, said plainly

- **UI Review**: the contact sheet is not submitted there. Its intake is the old console's plugin and data, which
  rule 24 keeps this build away from; the step's "goes to UI Review" and rule 24 disagree, and the rule wins. The
  sheet is here, in the two groups, and Brett sees the real thing in the sandbox (rule 23).
- The drill is a browser test (Chromium + Postgres): CI runs its unit-level parts (`skins.test`, `host.test`,
  `amberx-shell`), not the drill itself, the same as the other clickthroughs.
- A user's own window placement still puts the icons' tops under the windows in the computer shots (the shell places
  windows; the test does not drag them).
- Kotlin twin deferred (Android on hold, `framework/spec/PORTING.md`).
