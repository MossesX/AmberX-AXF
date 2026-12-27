# No Dev Console icon on the desktop: its plugins each have their own

Build pv1, plan `p-912962bd`, branch `claude/pv1-p-912962bd`. Brett, Dec 26 2026 (voice): "When we're in the desktop,
let's get rid of the dev console icon altogether."

Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

- **An app may have no icon** (amberx-app@1, `"desktop": false` in `app.manifest.json`). It has no tile on the desktop
  and no pin in the dock, on a desktop that had them and on a new one. Nothing is migrated: the tile and the pin are
  left out when the desktop is read, so a saved order or pin from before cannot bring them back, and neither does
  "reset the desktop". The next save of the dock drops the old pin for good.
- **Its plugins each have their own.** Every plugin of such an app that has a page (`<id>.screen`) has its icon on by
  itself; a plugin added later needs nothing in its manifest. `"desktop": false` on a plugin still keeps it off, and
  the icon can still be taken off and put back by hand (Show on desktop).
- **The Dev Console is such an app.** Build Studio and Sandbox each have their icon and their window. The app is not
  uninstalled and nothing it or its plugins saved is touched.
- **Sandbox has a page of its own** (page@1, asset `page:sandbox.status`, `plugins/sandbox/screen.ts`) and
  `"desktop": true`. Until now it had no page: its window said "has no page of its own yet".
- **What opened a plugin inside the Dev Console opens the plugin's own window**: its nav command by a tap, by voice
  ("build studio", "open the sandbox") and by REST. A command that names who asked (`by`: the pipeline, axHub) still
  moves no window.
- **"open the dev console" still opens it.** Its window keeps the nav (Build Studio, Sandbox) and the menu, and says
  that each part opens in its own window. It draws no plugin page, so nothing is on screen (and addressed) twice. It
  has no Pin button and no "Pin to the dock" menu item. While open it has a button in the dock; closed, nothing.
- **The desktop's Settings list** has no row for the Dev Console; Build Studio's and Sandbox's rows stay.
- "pin dev console" / "put dev console on the desktop" are refused in plain words that say where its screens are.

## Everything that could only be reached through the Dev Console, and its way in now

| What | Way in now |
| --- | --- |
| Nav entry: Build Studio | its icon, its dock button, "build studio", `build-studio.open` |
| Nav entry: Sandbox | its icon, its dock button, "sandbox" / "open the sandbox", `sandbox.open` |
| App menu → Sandbox, Approvals, History (where, reset, cancel, waiting, approve, deny, reviews, history, clear) | each is a press on the Sandbox page (and still a voice command) |
| App menu → Build Studio's groups | Build Studio's own nav bar with drop-downs (unchanged) |
| Settings of Build Studio and of Sandbox | the gear in each one's window, right-click on its icon or title bar, its row in the Settings list, "sandbox settings" |
| Dev Console settings → Users (open to users, starter set, shared apps) | also on the Users plugin's settings page now (`server/main.ts`) |
| Dev Console settings → Appearance, Notifications, About, Files, Reset | "dev console settings page" by voice, or the gear in its window after "open the dev console" |
| App menu → Uninstall Dev Console | "uninstall dev console" (asked twice), or its menu after "open the dev console" |
| Edit mode and Changes on the Dev Console's own nav and menu | the dock's Edit, after "open the dev console" |
| Notices | Phone Connect's "waiting for your answer" links to the sandbox site itself; none opened the Dev Console |
| Phone Connect (voice) and axHub (the MCP door) | they run commands: "build studio" and "sandbox" now open the plugin's window; the door's calls name who asked and move no window |

## The Sandbox page

Top to bottom: which console this is (a word and a sentence), Go to the sandbox, Settings, Help; a note while a fresh
copy is asked for or being made (Cancel until it starts); the build waiting for an answer (what changed, the proof,
its files, the queue; Approve asks first, Deny takes a note; outside the sandbox both say where a build is answered);
the test copy (what it runs, the last reset, a fresh copy from a branch, asked first); builds approved and denied;
the resets (Clear asks first). New commands: `sandbox.screen`, `sandbox.visit` ("go to the sandbox"), `sandbox.help`
("what is the sandbox"). Its settings (branch, history kept) were already listed; the page is the framework's.

States covered by `desktop-icons.test.ts`: nothing waiting, builds on the way, a build waiting (live and in the
sandbox), an answer given, a reset asked, cancelled, very long text, a phone-width window, a console that is the
sandbox, the live one.

## The sandbox end-to-end test (`.github/workflows/sandbox-e2e.yml`)

It pressed the first icon on the desktop and expected the Dev Console. It now opens the Dev Console by its address
(`amberx.open { app: "devconsole" }`, what "open the dev console" runs) and goes on as before. Nothing later in the
script needed changing: it works on the Dev Console's window, nav and edit bar, which are all still there.

The live click-through (`apps/devconsole/clickthrough.test.mjs`, run on the VPS after a deploy) picked "the first
app's icon" too. It now finds the app by what it is, checks each plugin's icon opens its own window, opens the Dev
Console by its name, expects no row for it in the Settings list, and closes the plugin windows it opened.
`deploy/devconsole-prove.drill.mjs` no longer opens the Dev Console before Build Studio.

## Tests

RESULTS

## Phone Connect

Nothing in Phone Connect names the Dev Console's icon or window: the phone speaks to `/api/shell/voice`, where the new
commands (`sandbox.visit`, `sandbox.help`) already answer, and its approval notice links to the sandbox site. No new
version was needed. `apps/phone-connect` (Android) is outside this step's files.

## Left for Brett

- A plugin's settings page still opens inside the Dev Console's window (settings-page@1 draws the page of a plugin of
  an app in its app's window). It works from every way in, but the window that comes up is called Dev Console. Moving
  it into the plugin's own window is a change to settings-page@1 and was not in this step.
- The asset map still lists the Sandbox page under the app (`in: app`), as before.
