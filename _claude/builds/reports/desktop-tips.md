# Tips when the desktop opens, with a switch in everybody's settings (Dec 27 2026)

Plan p-912962bd. Brett, Dec 26 2026 (voice): "Make sure every time you open the desktop, some tips will pop up. In the
administrator settings, and every user's settings, you'll be able to enable or disable the tips. And when you log in
and the desktop opens, it will show a list of important tips such as triple tap exiting. Other stuff that you come up
with too that you think should be there."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

**When somebody signs in or opens the desktop, one dialog shows a short list of tips**: at most five at a time, one
plain line each with its icon and, where it helps, **Show me**, which runs the tip's command or opens the menu the
tip is about. Its buttons are **Got it** (also Escape, the phone's Back, or a press beside it), **More tips** (the
next ones, then round again) and **Don't show tips**. The head says which ones these are ("1 to 5 of 13").

**The most important come first, then the ones the person has not seen.** The triple tap that leaves the desktop
(the one Brett named) and the desktop's hold menu always lead; the rest follow in their order, the ones already seen
last. What was seen is kept per person.

**It never comes up over something.** Not over a dialog, a menu, an open window, Desktop settings, the Settings place
or the skin preview, and not while the page is out of sight. A desktop that opened under something gets the tips on
its next open: being skipped does not count as shown. **A reload within the hour does not bring it back.** Come up by
themselves, the tips show on the page the desktop opened on and not on the person's other pages (the phone opening
the desktop does not pop a dialog on the laptop); asked for, they show on all of them.

**Two switches.**
- Each person's own: Desktop settings → Desktop → **Show tips when the desktop opens** (Simple level, on by default).
  Don't show tips in the dialog is the same switch, with an Undo in what it says.
- Brett's: **Tips for users**, at the Administrator level of his own Desktop settings: *Each user chooses*, or *Off
  for everybody*. Off, a user's desktop opens with no tips, their own switch is greyed out and says why, and they have
  no such setting themselves. Brett's own tips follow his own switch. Tips anybody asks for still open.

**The desktop's hold menu has Tips** (after All settings). **By voice:** "show me the tips", "more tips", "got it",
"turn off the tips" / "don't show tips" / "turn on the tips", "tips for users off" / "on" (the owner), "how do I
change my password", "show me the look tip".

**A tip is data** (`framework/core/tips-list.ts`): its text (and other words where a computer does it another way:
right-click for hold), an icon, what Show me does, who it is for (everybody, or the owner), where it works (the phone
app, a browser) and what it needs (commands this desktop has, features the phone app announces, apps installed, a
setting that is on). **A tip shows only where what it says works, for that person on that device.** A user never gets
a tip about something only Brett has; a browser never gets the triple tap; an older phone app never gets what it
cannot do; with the triple tap switched off its tip is not shown.

**A tip that names a command that does not exist fails the check** (`tipFindings`), as does one without plain words,
over 160 characters, with an icon the packs lack, or a spoken example nothing answers to. It runs against the real
console's commands (`walls-proof.test.ts`) and on every app and plugin manifest (the plugin contract, the app
manifest check).

**An app or a plugin may ship its own tips** in its manifest (`tips`, added to amberx-app@1 and amberx-plugin@1).
They show only while it is installed, may run only its own commands (an app's: its plugins'), and never come first.
Phone Connect ships one ("Not sure your phone gets the console's notices? Send it a test one."), version 1.0.1.

### The tips that ship

| Tip | For | Where | Show me |
| --- | --- | --- | --- |
| Tap an empty spot three times, quickly, to put the app away. Back does the same once nothing is open. | everybody | the phone app that can leave, while the triple tap is on | – |
| Hold (right-click) an empty spot of the desktop for its menu: appearance, wallpaper, settings and these tips. | everybody | both | opens the desktop's menu |
| The look is set in one place: Appearance, at the top of Settings. Every app on the desktop wears it. | everybody | both | opens Settings at Appearance |
| Hold (right-click) an icon for its menu: open it, or go straight to its settings. | everybody | both | – |
| Hold (right-click) the bottom bar to set it up: icon size, what is on it, and whether it hides by itself. | everybody | both | opens the bar's menu |
| Anything on screen can be said out loud. Try "desktop settings" or "show me the tips". | the owner | both | – |
| Hold (right-click) an entry of an app's menu or its navigation and pick Edit this to move it, rename it or hide it. | the owner | both | – |
| Hold the app's icon on the phone, or its floating button, to go between the new desktop and the old console. | the owner | the phone app that has it | – |
| The wallpaper can be a colour, a gradient or one of your own pictures. | everybody | both | opens the Wallpaper settings |
| The gear in a window's bar opens that app's settings. All settings lists every page in one place. | everybody | both | opens All settings |
| Your password is changed on axHub, under Account. It asks for the one you have now. | everybody | both | opens axHub |
| These tips are always in the desktop's menu, under Tips. | everybody | both | – |
| Not sure your phone gets the console's notices? Send it a test one. (Phone Connect's) | the owner | both | sends a test notice |

**Not written, because they are not on this branch** (plan p-12c1d5ff): "the X by the plus in the tab bar closes the
app and keeps the tabs", and "what a double and triple tap on the bubble do". The step says a tip is written only if
what it says exists; neither does here, and I do not know the feature names that plan's app will announce. Each is
one entry in `DESK_TIPS` with that feature in `needs` once it lands. The voice tip is the owner's only, because a
user has no way to speak to the console today (voice comes in through axHub and Phone Connect, which are Brett's).

## Where

| Part | Files |
| --- | --- |
| tips-list@1: a tip as data, the tips a manifest ships, the check | `framework/core/tips-list.ts` (new; imports nothing, so the plugin contract may read it) |
| desktop-tips@1: the desktop's own tips, whether a tip works for a person on a device, the order and five at a time, the dialog, the menu item, the two settings, the commands `amberx.tips.arrive / show / more / close / on / do / password / users`, the desk-tips@1 row, the owner's say for everybody else | `framework/core/desktop-tips.ts` (new), test `framework/core/desktop-tips.test.ts` (new, CI check `desktop-tips-test`) |
| Desktop settings and the desktop's menu carry them; the pages hand over the tips of every installed app and plugin | `framework/core/desktop-settings.ts`, `framework/core/settings-page.ts` (`deskTips()`, `deskTipsOpen()`), menu expectations in `desktop-settings.test.ts` |
| `tips` in both manifests, checked | `framework/core/amberx-plugin-contract.ts` (+ `AMBERX-PLUGIN-CONTRACT.md`, its test's import rule), `framework/core/amberx-apps.ts` |
| Who may run what: the tips are everyone's, `tips.users` the owner's (and it is in no user's shell) | `framework/core/amberx-access.ts` |
| The host: `deskTips` in the shell view (never while only looking at somebody's desktop), `tipsOpen` in `GET /api/shell/leave`; the owner's policy handed to his shell and, read only, to every user's | `apps/devconsole/server/host.ts`, `main.ts`, `user-desks.ts` |
| The page: says the desktop opened and where it runs, draws the dialog, opens the menu a Show me is about | `apps/devconsole/main.mjs`, layout in `desktop.css` |
| The dialog in the skins' asset map (`dialog:amberx.desktop-tips`, with its parts) | `framework/core/engines/console-assets.mjs` |
| Phone Connect's own tip, 1.0.1 | `apps/devconsole/plugins/phone-connect/plugin.json`, `README.md` |
| Checks | `framework/cli/ci-checks.mjs` (`desktop-tips-test`), `apps/devconsole/server/walls-proof.test.ts` (the shipped tips against the real console's commands), `apps/devconsole/clickthrough.test.mjs` (step 17: the tips by voice) |
| Docs | `apps/devconsole/README.md` (Tips when the desktop opens, with the voice table), `framework/spec/PORTING.md` (Kotlin twin deferred) |

What is kept is on axHub only: the person's own row `desk-tips.json` (the switch while off, the tips seen, when the
dialog last came up) and the console's one row `desk-tips-users.json` (only while tips are off for everybody). The
page keeps nothing: which page of the browser it is lives in memory for that load.

## How it was tested

| What | Result |
| --- | --- |
| `npx -y tsx framework/core/desktop-tips.test.ts` (new). Pure: whether a tip works for a person on a device, the words with and without a touch screen, the order, five at a time, what is kept, a manifest's tips, the check (ten MUST FAIL cases, the first of them a tip that names a command that does not exist), the dialog, the menu item, both settings. Live: a first sign-in, the same desktop opened again, a reload within the hour and 54 minutes later, an hour later, never over a menu / a window / Desktop settings / the Settings place, More tips, Got it, Show me (a menu, a command, an app's own), every command by voice, Don't show tips and its undo, the person's switch and its Reset, a phone / a computer / an older phone app / the triple tap off, an app's own tip, a user with no owner's tips, Tips for users off and on, a second person's own, a desktop with no store | **120 / 120** |
| `desktop-settings` (menu list updated), `desktop-leave`, `desktop-look`, `desktop-dock`, `settings-page`, `amberx-plugin-contract` (its import rule now lets `tips-list` in), `amberx-apps`, `amberx-access`, `amberx-plugin-loader`, `phone-connect`, the host (`host.test.ts`) | 72, 45, 68, 84, 143, 118, 88, 25, 125, 96, 251: all pass |
| `npx -y tsx apps/devconsole/server/walls-proof.test.ts` (the real console process on a real Postgres 16 and file service, the owner and two users): every tip that ships names commands the real console has; the check fails a tip that does not; a user's shell has the tips of their own desktop and not the owner's say for everybody; every route and command still says who may use it | **372 / 372** (369 before, 3 new) |
| Asset map: `asset-map-rules.test.mjs`, `asset-map-e2e.test.mjs` (every press on every screen is a command with words to say) | 15 / 15, 9 / 9 |
| Real browser: this checkout's host on a throwaway Postgres 16, Chromium at phone (390 × 844, touch, a stand-in app bridge), laptop (1440 × 900), very wide (2560 × 1080) and a phone on its side, light and dark, as the owner and as a user | **89 / 89** (below) |
| `node framework/cli/framework-rules.mjs check` | 24 of 25 pass. Rule 8's `plugin-lifecycle` fails on gitignored local copies (`apps/*/_claude/shared/rules/RULES.md`, the "Sync my chats" line) that CI never sees; the last step's report shows the same on the commit before this one |
| `node framework/cli/ci-scope.mjs tests --run` (341 checks: shared code changed, so everything) | **281 pass** in the sweep. No check fails that passed in the last step's run on this machine (279 / 340 then): the 59 others are the same ones, this machine's (the old console's plugin and server tests need Node 22 or `python`, pip is blocked, shared `/tmp` and containers left by other sessions, gitignored local copies). One was mine: `amberx-walls-proof` could not load because a star re-export through `desktop-tips.ts` did not link under its loader. The re-exports are named one by one now and the test reads the check from `tips-list.ts`; run on its own afterwards it passes 372 / 372 (the whole sweep was not run a second time) |
| Theme and data checks: `check-theme.mjs`, `check-controls.mjs`, `check-json-data-writes.mjs` | pass (1326 files; none new) |

The browser run, at each scheme (light, dark). **Phone app, the owner, first sign-in:** the tips come up by themselves;
five lines, each with its icon; the triple tap first, then the hold menu; Don't show tips, More tips, Got it; every
button at least 44 px; nothing outside the screen. More tips shows the next ones. Got it closes them at once. A reload
does not bring them back. The hold menu has Tips and it opens them; Back closes them before anything else. Show me on
the menu tip opens the desktop's menu; on the look tip, Settings at Appearance. "show me the tips" and "got it" said
somewhere else reach the page within three seconds. Don't show tips closes them and says where they still are, with
Undo; with the switch off nothing comes up and Desktop settings shows it off. Never over an open window, never over
Desktop settings; with nothing open they come on the next open. **Computer, the owner:** nothing about the phone app,
right-click in place of hold, the keyboard on Got it, Tab stays inside, Escape closes; through every page his own tips
and Phone Connect's, never the phone's; Show me on the bottom bar tip opens the bar's menu; Tips for users at the
Administrator level. **A user on a phone:** with Tips for users off, no tips, the switch greyed out with why, no Tips
for users setting, and the command refused; after "tips for users on", the tips at the first open, and through every
page nothing of the owner's. **Very wide:** the dialog stays a readable width in the middle.

Trying to break it: a browser driven by a test gets no tips by themselves; tips that came up on the phone do not show
on the same person's other open page; More tips pressed seven times fast still shows one sound page; Got it pressed
twice closes once and does nothing else; Desktop settings opened by voice over the tips is what shows; a phone turned
on its side fits. No page error anywhere.

Two things the first browser run caught, both fixed before this report: the dialog's buttons were 12 and 27 px high
on a phone (now 46), and the tips' icons drew at no size (now on a small tinted tile). Then, looking at the
screenshots, Show me under its tip made the spacing uneven on a phone, so it sits at the end of its line at every width.

Screenshots (`desktop-tips/`): `phone-light-1-first-open.png` / `phone-dark-1-first-open.png` (first sign-in in the
app), `phone-*-2-more.png`, `phone-*-3-hold-menu.png` (the hold menu with Tips), `phone-*-4-show-me-menu.png`,
`phone-*-5-dont-show.png` (what Don't show tips says, with Undo), `phone-*-6-setting.png` (Show tips when the desktop
opens), `phone-*-7-user-locked.png` (a user's switch greyed out), `phone-*-8-user-tips.png` (a user's tips),
`phone-light-9-on-its-side.png`, `laptop-*-1-first-open.png`, `laptop-*-2-more.png`, `laptop-*-3-show-me-dock.png`,
`laptop-*-4-tips-for-users.png` (the owner's Tips for users), `wide-*-1-first-open.png`.

## Not checked on a phone, or not done (plain words)

- **Nothing was seen on the phone itself.** There is no device here. The phone app is a stand-in bridge in Chromium
  at 390 × 844 with touch, announcing the features console-droid 0.4.0 announces.
- **Approvals.** The step says never over an approval. In the app an approval is the app's own card or axHub's page,
  drawn over the web page; the page cannot see it. What the page can see (a dialog, a menu, a window, settings, the
  page out of sight) holds the tips back. If a card sits over the desktop at the moment it opens, the tips can come
  up under it. Closing that gap needs the app to tell the page a card is up: one bridge call, for the app's plan.
- **Tab bar and bubble tips** are not written (see above).
- **Tips said somewhere else reach a browser page on its next draw**, not within seconds: only the page in the app
  asks every two seconds (the read it already made for leaving the desktop now also says whether tips are open).
- **A user who says "tips for users off"** turns their own tips off (their shell has no such command, so the words
  fall to their own switch). Harmless, and they can turn them back on.
- **The old console's UI Review** was not used: this step may not touch the old console (rule 24), and the sandbox
  approval (rule 23) is where Brett sees it.
- **The browser harness** lived in `/tmp` (a stage script and a Playwright script); it is described above, not kept.
