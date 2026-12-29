# AmberX Dev Console (devconsole.amberxai.com)

The AmberX shell (`framework/core/amberx-shell.ts`: every framework engine, the plugin loader and contract, the
AmberX desktop) running in its own container. It is not the old console (`apps/console-web`, container
`axf-console`, console.amberxai.com): the two share no container, image, router, volume or database, and nothing
here changes the old one.

| Part | Where |
| --- | --- |
| Host (HTTP in front of the shell, amberx-host@1) | `server/host.ts` |
| Page (the desktop in a browser: wallpaper, icon grid, floating dock, windows) | `index.html`, `main.mjs`, `desktop.css` (its layout, tokens of the look only); the script and the layout are kept as parts, a file per job, in `desk/` (amberx-page-parts@1: `main.mjs` and `desktop.css` start them, `page-parts.mjs` puts them together, the host serves each whole; what is in each part: `desk/README.md`) |
| Page errors (amberx-page-errors@1: what goes wrong on the page is a row on axHub; a shell that does not answer is asked again) | `page-errors.mjs`, `page-errors.test.mjs` |
| The app this host ships (amberx-app@1: a name, an icon, its plugins) | `app.manifest.json` |
| App registration (install, uninstall, each app's nav and app menu) | `framework/core/amberx-apps.ts` |
| What ships in the image and is read at start (the page, `axf.css`, the look's assets) | `server/files.ts` |
| The look (amberx-look@1: the starter skin, light and dark) | `framework/core/amberx-look.ts`, `framework/assets/skin/amberx-starter.json` |
| The ten preset skins and the skin preview (amberx-skin-preview@1) | `framework/assets/skin/`, `framework/core/amberx-skins.ts` |
| Process (Postgres pool, the shell, one port) | `server/main.ts` |
| Image | `Dockerfile` (context: the repo root), `Dockerfile.dockerignore` |
| Installer (container, routing, wall, database) | `deploy/install-devconsole.sh` |
| Plugins it ships (amberx-plugin@1), loaded through the shell's plugin loader | `plugins/<folder>/`, `server/plugins.ts` |
| The sandbox (sandbox.amberxai.com, off a test copy of the repo) | `plugins/sandbox/`, `deploy/install-sandbox.sh` |
| The sandbox gate (a build that changes a screen merges only after Brett approved that commit in the sandbox; one that changes none merges by itself on green CI) | `plugins/sandbox/`, `deploy/sandbox-gate.mjs`, `.github/workflows/merge-gate.yml`, `deploy/branch-protection.mjs` |
| Edit mode (tap a piece of a screen and change it there; saved as asset changes) | `framework/core/amberx-edit.ts` |
| The selection matrix (check the logged tweaks, land just those through CI) | `framework/core/amberx-edit-land.ts`, `deploy/devconsole-land.mjs`, landed assets in `assets/` |
| Settings pages (every app and plugin lists its settings; the framework makes the page) | `framework/core/settings-list.ts`, `settings-page.ts`, `framework/schemas/settings-list.json`; the CI check: `framework/core/settings-check.mjs` |
| A plugin's own page (page@1: the page of any plugin as data, drawn by the port; its nav bar with drop-downs, grids, forms, status badges, dialogs) | `framework/core/engines/page.ts`, drawn by `main.mjs` (`drawPage`) with `fx-page*` in `framework/ui/axf.css` |
| Build Studio (plans, the orchestrator with the step slots, testing with the Fix Library, the archive; a plugin of this app) | `plugins/build-studio/` (its page: `screen.ts`) |
| Rules (every rule and gate a build follows; a plugin on its own, with its own icon and window) | `plugins/rules/`, `framework/core/rules-store.ts`, `rules-book.ts`, `rules-commands.ts`; its screen: `framework/core/engines/panes.ts` |
| The console as its own service on axHub (amberx-mcp@1: what Claude reaches, by text or by voice) | `framework/core/amberx-mcp.ts`, `server/hub-service.ts`, `deploy/axhub/devconsole.downstream.json` |
| Users (the owner's screen for every account: add, pause, room, remove, view as; a plugin on its own) | `plugins/users/`, `framework/core/amberx-people.ts`, `server/hub-users.ts` |
| Phone Connect (what the console tells the phone; a plugin on its own) | `plugins/phone-connect/`, its carrier on the host: `deploy/devconsole-phone.mjs` |
| Tests | `server/hub-service.test.ts`, `plugins/phone-connect/phone-connect.test.ts`, `deploy/devconsole-phone.test.mjs`, `plugins/build-studio/screen.test.ts`, `framework/core/engines/page.test.ts`, `server/host.test.ts`, `framework/core/settings-page.test.ts`, `framework/core/settings-check.test.mjs`, `framework/core/amberx-edit.test.ts`, `plugins/sandbox/sandbox.test.ts`, `framework/core/amberx-apps.test.ts`, `deploy/dryrun/devconsole.sh`, `deploy/dryrun/sandbox.sh` |

## What it answers

- `GET /`: the page. It draws the AmberX desktop from `/api/shell` with the framework's stylesheet classes: an icon
  per installed app, a window per open app and the dock. Every press runs one of the shell's registered commands
  through `/api/shell/run`
- `GET /main.mjs`, `/axf.css`, `/look.css`, `/desktop.css`: the page's script, the framework's base stylesheet, the look's variables and the desktop's own layout (tokens only)
- `GET /api/health`: up, and whether the shell has its database
- `GET /api/shell`: the desktop, its windows and dock (`workspace`), the installed apps, every command (id,
  console-control@1 address, spoken phrases), the engine ids and the look in force; also each open app's own nav
  and app menu (`appViews`) and the apps that can be installed (`available`); edit mode (`edit`): each open app's screen as edited and,
  while it is on, the pieces that can be tapped and the bar of changes; the selection matrix (`landing`): each open
  app's Changes button and, while it shows, every logged tweak with its checkbox; each open window's own screen
  (`appScreens`): what its app answers to `<app>.screen`, or the page of the plugin showing in it (`<plugin>.screen`;
  `appViews.<app>.page` names the plugin)
- `POST /api/shell/run` `{ "command": "…", "args": {…} }`: run a command
- `POST /api/shell/voice` `{ "text": "…" }`: run what was said
- `POST /mcp`: axHub's way in (below). Not for a browser and not behind a session: it takes only axHub's own token

## Reached through axHub

Claude (a chat, a voice session, Claude Code) reaches the old console through axHub's service `axf-console`. This
console is its own service there, `devconsole`: the hub proxies `POST /mcp` to `http://devconsole:7310/mcp` inside
Coolify's network with a token the installer makes (`AMBERX_MCP_TOKEN`; root only, in `/etc/devconsole/env` for the
container and `/etc/devconsole/axhub.env` for axHub). The sandbox gets no token and is offered nothing.

- **Every offered command is a tool.** A plugin offers itself by saying what its commands do: `effect` on a command
  in its `plugin.json` (`read`, `change`, `remove` or `host`; amberx-plugin@1). The tool is `<plugin>_<command>` with
  dots as underscores (`build-studio.plan.add` → `build-studio_plan_add`); its description is the command's label,
  what it `takes` and how it is said. Build Studio, the Pipeline and Phone Connect offer themselves. A plugin that
  says nothing has no tool: the Sandbox's approve and deny stay a person's.
- **The same approvals as the old one.** A `read` runs at once, a `change` is a veto call (held for the hub's
  countdown), a `remove` is approved call by call (deleting from the archive, handing the driver over or back, the
  pipeline's switch, giving up on a build). `host` commands (a pipeline's report, the carrier's two) are never
  tools. `deploy/axhub/devconsole.downstream.json` lists every tool and which are held or asked about; it is written
  from the door itself (`npx -y tsx server/hub-service.test.ts write`) and the test fails when they differ.
- **Who is in charge.** Until the driver is switched over the old Build Studio is in charge and this one shows a copy.
  Every answer about plans and builds carries `inCharge` (`here`, the `service` to use, and why); a change here is
  refused and names `axf-console`; the tool `in_charge` says it in one call. After the switch the answers say this
  one is in charge and that nothing changed in the old one is built. The old console is not changed by any of this,
  so what it answers after the switch is still its own words.
- **By voice.** `say` `{ text }` runs what was said, as his own voice does in the console (the screen follows). It
  runs only offered commands, and never one that is asked first: those are run by their own tool. `commands` lists
  every tool with what it takes and how it is said; `plan_park` is "put it in a plan for later".
- **A call from outside never moves the screen**: it carries who asked (`by`), and an app's window opens only for him.

## When something goes wrong

The page never stops on an error and never goes blank (the crash of Dec 23 2026: a tab of the Android console app
left with an empty desktop when a request to the shell failed, and a tab has no reload button).

- **The shell does not answer** (no network, a request cut off, the container being deployed): what is on screen
  stays, the page says so once and asks again by itself (2 s, 4 s, 8 s, 16 s, then every 30 s; at once when the
  network is back or the tab is in front again). A press made meanwhile says it was not done.
- **Every error of the page** (an uncaught exception, an unhandled promise, a draw that threw, a shell that did not
  answer) is sent to the shell as the command `amberx.page.error` and saved as a row in the shell's rows on axHub
  (Postgres, table `page-errors`, the newest 200). One that cannot be sent waits and goes when the shell is back; the
  same error is sent once per load and a load sends 20 at most. A row is the message, where in the script it was
  thrown, the page's path (no query), the browser and screen size, and whether it ran in the Android app.
- **Read them**: say "show the page errors", or run `amberx.page.errors` (`{ "limit": 10 }`) through
  `/api/shell/run`.

## The desktop

The home screen is a desktop. Tapping an app's icon, or saying "open <app>", opens it in a window; the dock along the
bottom lists the pinned apps first, then the open ones.

- **Windows** are the framework's windows engine (`framework/core/engines/windows.ts`), run by the shell: one window
  manager, each open app the one tab of its floating window. The engine places a new window (cascade), keeps the
  stacking order, and minimizes, maximizes and closes. The page only draws the rectangle it is given.
- **The dock's pins** are a dock@1 snapshot (`framework/core/engines/dock.ts`: one group, a tab per pinned app), saved
  as one row in the shell's part of the store on axHub (`dock.json`). Open windows are not saved: they are the running
  shell's, and a restart starts with none.
- **The screen**: the page tells the shell how big the screen is and how much of it is above the dock
  (`amberx.windows.fit`). A window that does not fit (a phone) fills that room; on a bigger screen it gets its own
  size back.

| Say | Command | On the page |
| --- | --- | --- |
| "open notes" | `amberx.open` | an app's icon, its dock button |
| "close notes" | `amberx.window.close` | the window's Close |
| "minimize notes" | `amberx.window.minimize` | the window's Minimize, the dock button of the app on top |
| "maximize notes" | `amberx.window.maximize` | the window's Maximize / Restore |
| "pin notes" / "unpin notes" | `amberx.pin` / `amberx.unpin` | the window's Pin |
| "show the desktop" | `amberx.desktop` | the dock's Desktop (puts every window away) |
| "fit the windows" | `amberx.windows.fit` | sent by the page when the screen changes |

Not here yet: dragging or resizing a window by hand (a window is cascaded, maximized or restored).

**A plugin's own icon** (Brett, Dec 25 2026). A plugin of an app that has a page of its own (it answers
`<plugin>.screen`) can have an icon on the desktop too: **Show on desktop**, per plugin. Its icon opens the plugin in a
window of its own (brought to the front when it is already open, and in the dock), and the plugin stays in its app's nav.
Build Studio's is on (`"desktop": true` in its `plugin.json`); a plugin without it starts off. Turning it off takes the
icon away and nothing else (an open window stays open); the icon keeps its place for when it comes back. The switch is
in the Opens in section of the plugin's settings page, on a right-click (or hold-down) of its nav entry, of its icon and
of its window's title bar, and by voice. A plugin with no page of its own is not offered it. Which plugins are on is in
the desktop's arrangement on axHub (`desktop.json`: `hidden`, and `shown` for the ones put on by hand).

**An app with no icon** (Brett, Dec 26 2026: "let's get rid of the dev console icon altogether"). An app whose manifest
says `"desktop": false` has no icon on the desktop and no pin in the dock, on a desktop that had them and on a new one,
and resetting the desktop does not bring it back. Each of its plugins that has a page has its own icon and window
instead (one that says nothing of `desktop` is on by itself, so a plugin added later needs nothing). The Dev Console
is such an app: Build Studio and Sandbox each have their icon. The app stays installed with everything it saved, and
"open the dev console" still opens its window: its nav and its menu, the ways to its plugins. A plugin's nav command
(a tap, "build studio", "open the sandbox", REST) opens the plugin's own window; no plugin's page is drawn in the
app's window, so nothing is on screen twice. The desktop's Settings list has no row for the app and keeps its
plugins' rows; "dev console settings page" still opens the app's own page. "pin dev console" and "put dev console on
the desktop" are refused and say where its screens are.

| Say | Command | On the page |
| --- | --- | --- |
| "put build studio on the desktop" | `amberx.tile.show` | Show on desktop (settings, right-click on the nav entry) |
| "take build studio off the desktop" | `amberx.tile.hide` | Take off the desktop (right-click on the icon, the nav entry or the window) |
| "open build studio" from the icon | `amberx.open` `{ app: "build-studio" }` | its icon, its dock button |

**The desktop's menu** (Brett, Dec 26 2026: "There's no context menu on the desktop."; desktop-menu@1,
`desktopMenu()` in `framework/core/desktop-settings.ts`). A right-click on an empty spot of the desktop, a hold there
(half a second, in a browser and in the AXF Console app), the menu key or Shift+F10, or the hidden *Desktop menu*
button (the page's first Tab stop, for the keyboard and screen readers) opens the shell's own menu where the pointer or
finger is, pulled inside the screen. The shell says what is in it (`desktopMenu` in `GET /api/shell`), only what works
now: **Appearance** (a submenu: the skins, then Light, Dark, Follow the device, the ones in force ticked), **Desktop
settings**, **All settings**, then **Show a hidden icon** (a submenu, only when an icon is hidden), **Put the desktop
back as it was** (only when it differs; the first press asks, the second does it), **Fit the windows to the screen**
(only while a window is on screen). A user's menu is made from their own desktop; nobody's while only looking at it.
A hold picks no text, starts no drag and shows no browser menu, and the tap the finger lifts into is not a press.
Escape, Back, or a press beside it closes it. By voice each item is its own command: "appearance", "make the desktop
dark", "desktop skin harbor", "desktop settings", "all settings", "show rules", "put the desktop back", "fit the
windows".

**Setting up the dock** (Brett, Dec 26 2026: "I want to be able to hold down on the navigation menu at the bottom and
configure that, like the icons, the behavior, animations."; desktop-dock@1, `framework/core/desktop-dock.ts`). A hold
or a right-click on the dock (or the menu key on one of its buttons) opens its menu, upward from the dock: **Icon
size** (Small, Medium, Large), **Hides by itself**, **Animations** (Off, Light, Full), **Desktop buttons** (Desktop,
Edit, Skins, Settings), **Same window more than once**, then **Dock settings** and, when anything differs, **Put the
dock back as it was** (asked first). A hold on one app's icon opens that app's menu: Open (or Show), its windows when
it has more than one, **New window** where it can, Pin or Unpin, Close (and Close all, asked first).

Dock settings is the Dock section of Desktop settings: icon size; each of the desktop's buttons on or off and which
end of the dock they sit at; the order of everything on it (the buttons among themselves, the pinned apps among
themselves); spacing (Tight, Normal, Roomy); always there or hides by itself (the pointer or a finger at the bottom
edge brings it back; while hidden, windows get the whole height); animations (Light drops the lift and press-in, Off
moves nothing, and a device that asks for less motion gets none whatever is picked); the same window more than once;
what is pinned; and the dock back as it was. A pick shows on the dock at once. **Desktop and Settings never both come
off** (the second one is locked and says why), and the settings stay reachable whatever is hidden: a hold on an empty
spot of the desktop (Desktop settings) and "dock settings" by voice. Each person has their own dock: one row in their
own part of the store on axHub (`dock-prefs.json`, dock-prefs@1), none while it is as it started. On a narrow phone a
large dock is held inside the screen's width, and every dock button stays at least 44 px.

**The same window more than once** is a switch, off at first. On, New window opens another window of an app or a
plugin: it starts on the page of the window it came from, then keeps its own place (which page, the scroll, what is
typed) and shares the app's data and settings. Windows are keyed per window: the first keeps the app's id
(`view:amberx-desktop/panel:<app>`), the next ones are `<app>--2`, `<app>--3` (at most 9). The dock shows one icon with
the count; a press on it lists the windows (the one picked comes to the top) and New window. Turning the switch off
leaves windows that are open alone. An app or plugin that cannot run twice says `"single": true` in its manifest and
is never offered New window: on this host **Build Studio, Rules and Users** (their open item, dialogs and typed drafts
are held by the plugin, not per window, so a second window would show and change the very same thing). Sandbox,
Pipeline and Phone Connect may be open twice.

| Say | Command | On the page |
| --- | --- | --- |
| "dock settings" | `amberx.dock.settings` | the dock's menu: Dock settings |
| "make the dock icons large" / "dock icons small" | `amberx.dock.size` | Icon size |
| "hide the dock" / "always show the dock" | `amberx.dock.hide` / `amberx.dock.keep` (`amberx.dock.show`) | Hides by itself |
| "dock animations off" | `amberx.dock.motion` | Animations |
| "dock spacing roomy" | `amberx.dock.spacing` | Spacing (Dock settings) |
| "hide the edit button" / "show the edit button on the dock" | `amberx.dock.button.hide` / `.show` (`amberx.dock.button`) | Desktop buttons |
| "put the dock buttons at the end" | `amberx.dock.side` | Where the buttons sit |
| "move settings to the front of the dock" | `amberx.dock.first` / `amberx.dock.last` (`amberx.dock.move`, `amberx.pin.move`) | Order on the dock |
| "allow more than one window" / "turn off more than one window" | `amberx.dock.multi` | Same window more than once |
| "new notes window" | `amberx.window.new` | an icon's menu: New window; a window's title bar menu |
| "next notes window" | `amberx.window.show` | the list a press on an icon with a count shows |
| "put the dock back" | `amberx.dock.reset` | Put the dock back as it was |

**Windows, icons and wallpaper** (Brett, Dec 26 2026: "move the close and minimize buttons ... all the way to one side
... change the size of the icons on the desktop. Change the size of the bar at the top that has the X and the minus."
and "definitely wallpaper"; desktop-look@1, `framework/core/desktop-look.ts`). A window's bar has **Close in the
corner, then Minimize, then Maximize**, nothing outside them: on the left (as it starts) or on the right, with Settings
and Pin at the other end. The way back to the desktop is the dock's: a window's bar has it only while the dock can't be
seen (it hides by itself, or its Desktop button is off), and then at the Settings end, never in the corner. The bar is
Small, Medium (as it was) or Large; its lights, buttons and name grow with it, and on a phone every button stays at
least a finger's size (44 px). The desktop's icons are Small, Medium (as they were), Large or Extra large, with or
without their names (a screen reader still says them); the grid makes room by itself. The **wallpaper** is the look's
own (as it starts), one plain colour of the look, a gradient of two of its colours, or a picture of the person's own
from their files on axHub (amberx-files@1: the pictures already there, no upload and no file manager here), with Fill,
Fit or Centre and how dim (none, a little, half, a lot); the same for light and dark or one of each. Colours are the
look's tokens by name, so another skin repaints them; a picture shows from a link that runs out and is made again
(kept until shortly before it does), and a picture that left their files shows the look's own wallpaper and says so.
On anything but the look's own wallpaper an icon's name sits on a glass label of the look. All of it is in Desktop
settings (Desktop: icon size and names; Wallpaper: a preview, the wallpaper, a different one for dark, put it back;
Windows: the buttons and the bar), shows as it is picked, and the desktop's menu has Icon size, Names under the icons
and Wallpaper…. Each person's own: one row in their part of the store on axHub (`desk-look.json`, desk-look@1), none
while everything is as it started. A settings page's dialog now stays scrolled where it was after a pick.

**Edit this.** A hold or right-click on a menu of an app's menu bar, an item of it, a nav section or a nav entry offers
**Edit this**: edit mode comes on with that piece picked, and the edit bar shows what can be done to it
(`amberx.edit.this`). A list row that has a menu of its own keeps it, with Edit this at the end, where the row is a
piece of the app's own screen.

| Say | Command | Same as |
|---|---|---|
| "put the window buttons on the right" / "move the close button to the left" | `amberx.window.buttons` | Windows: Close, Minimize and Maximize |
| "make the window bar large" / "title bar slim" | `amberx.window.bar` | Windows: Window bar |
| "make the desktop icons extra large" / "desktop icons small" | `amberx.desktop.icons` | Desktop: Icon size; the desktop's menu |
| "hide icon names" / "show the icon names" | `amberx.desktop.names` | Desktop: Names under the icons |
| "wallpaper cool" / "set the wallpaper to the sea gradient" / "wallpaper picture sunset hills" / "wallpaper the look's own" | `amberx.wallpaper` | Wallpaper |
| "dim the wallpaper a lot" / "wallpaper fit the screen" / "centre the wallpaper" | `amberx.wallpaper.dim` / `amberx.wallpaper.fit` | How dim / How it fills the screen |
| "use a different wallpaper for dark" / "the same wallpaper for light and dark" | `amberx.wallpaper.split` | A different one for dark |
| "dark wallpaper plain" | `amberx.wallpaper.dark` | Wallpaper (dark) |
| "wallpaper settings" / "which pictures can be the wallpaper" / "put the wallpaper back" | `amberx.wallpaper.settings` / `.pictures` / `.reset` | the desktop's menu: Wallpaper… |
| "start editing the share section" | `amberx.edit.this` | Edit this |

**Leaving the desktop** (Brett, Dec 26 2026: "I want another way to exit out of the desktop. ... Triple. Triple tap.";
desktop-leave@1, `framework/core/desktop-leave.ts`). In the AXF Console app, **three quick taps on an empty spot** of
the desktop put the app away, whichever way it was opened: the floating full screen folds to its small floating
button, the ordinary app goes to what was behind it. Tabs, voice and open windows stay as they were. Only empty
desktop counts: never an icon, a window, the dock, a dialog or the Settings place, and never while something is
dragged or held; one or two taps do nothing, and taps that are slow (over 450 ms apart) or far apart start the count
again. The phone's **Back** does the same once the desktop has nothing left to close: the app asks the page first
(`window.axfDesktopBack()`), which closes a menu, then a dialog (an unsaved settings page asks first, as its Close
does), then puts away the window on top, and only then answers `leave`. The desktop's hold menu ends with **Leave the
desktop**. Desktop settings → Desktop → **Triple tap leaves the desktop** (Basic, on by default) turns the triple tap
off; Back and the menu item work either way. Each person's own: one row on axHub (`desk-leave.json`) only while it is
off. By voice, **"leave the desktop"** (`amberx.desktop.leave`) from anywhere: the page in the app reads
`GET /api/shell/leave` every 2 s while it is on screen and leaves if the ask is new and under 10 s old. The same read
says the shell's `turn` (how many commands ran, whoever ran them): a page in the app or in a browser that sees it
move draws again, so a change made elsewhere (a skin said to the phone, REST, MCP) shows at once, every window and
what is typed in it kept. It all goes
over the bridge the page and the app share: the app announces feature `leave` and answers `leave()`
(`{ok, left: "fold" | "away"}`); an older app (0.3.0 and before) has neither, and the page says plainly to install
the newest one from axHub's Apps page. **In a plain browser there is nothing to leave to**: the menu item and the
setting carry `onlyIn: 'app'` and are left out, and taps do nothing. This is not the triple tap on the Phone Connect
bubble (it mutes the console), and the tab bar's button stays the way out for pages that are not the desktop.

| Say | Command | Same as |
|---|---|---|
| "leave the desktop" / "exit the desktop" / "put the desktop away" | `amberx.desktop.leave` | a triple tap; Back with nothing open; the hold menu's Leave the desktop |
| "turn off the triple tap" / "turn on the triple tap" | `amberx.desktop.tripletap` | Desktop: Triple tap leaves the desktop |

**Tips when the desktop opens** (Brett, Dec 26 2026: "every time you open the desktop, some tips will pop up. In the
administrator settings, and every user's settings, you'll be able to enable or disable the tips."; desktop-tips@1,
`framework/core/desktop-tips.ts`, the tips as data in `framework/core/tips-list.ts`).

**The tips are a small widget on the desktop, not a dialog** (Brett, Dec 27 2026: "They're supposed to just come up
over the desktop, bro. They're not supposed to take up the whole" screen; "the tips should be a widget, dude."). The
card is a desktop widget (desktop-widget@1, `TIPS_WIDGET` in `desktop-tips.ts`, read from `amberx.tips.widget`) that
the desktop draws like any other: over the wallpaper, **under every window**, in a layer that takes no press itself.
There is no backdrop and nothing is dimmed or blocked: the icons, the bottom bar and the desktop's hold menu work
while it is up, and **it takes no keyboard focus when it comes up**. A screen reader is told quietly (one polite
line with the tip, again when it is turned).

- **One tip at a time**: the tip's icon, its words, which one it is ("2 of 9"), **Show me** where the tip has one
  (it runs the tip's command or opens the menu the tip is about; the card stays), **the one before and the next**
  (two presses, a swipe sideways over its words, the arrow keys, or "next tip" / "previous tip"), an **X** in its
  corner, and a small menu (its More button, a hold or a right-click) with Size, Move to and **Don't show tips**.
- **The X puts it away** until the next time the desktop opens under the rules below. Escape on the card and "close
  the tips" do the same. It has no Remove and is in no Widgets list: it comes and goes by itself.
- **It can be dragged** by finger or mouse to another spot (by its top line or anywhere that is not a button; a
  sideways move over its words turns the page instead). It stays inside the screen and **never covers the dock**
  (the widgets' layer ends where the dock begins), and **each person's spot is remembered** in their own row on axHub
  (`desk-widgets.json`): one spot for a narrow screen and one for a wide one, carried to any other size of screen by
  its share of the way across and down.
- **Size**: on a phone held upright it is two of the screen's four columns (about half the width, never the full
  width, even if Wide was picked on a computer) and as tall as its tip needs (about a fifth to a quarter of the
  height); on a phone on its side it is half the width and two lines (its presses share the top line with its name);
  on a computer it is a small card. Every press is at least 44 px for a finger. Its look is the skin's tokens only.
- The first tip a card starts on is the first the person has not seen (the important ones first: the triple tap that
  leaves the desktop, the desktop's hold menu); once they have seen them all it starts on the one seen longest ago.
- It **does not come up by itself** while tips are off, under a dialog, a menu, an open window, Desktop settings or
  the Settings place, or **within the hour** of the last time; a desktop that opened under something else gets it on
  its next open. Asked for (the hold menu's **Tips**, "show me the tips") it always comes.

What makes a widget such a card is part of desktop-widget@1 (`framework/core/engines/desktop-widget-rules.mjs`), for
any widget: a read may answer `icon`, `pages` (`{ at, of, next, previous }`), `close`, `menu`, `snug` and `away`,
and the desktop draws them. The Brief's cards use the same.

A tip is data: `text` (and `mouse` where a computer does it another way: right-click for hold), `icon`, `show` (a
command, or one of the desktop's menus), `for` (everybody, or the owner), `where` (the phone app, a browser) and
`needs` (commands this desktop has, features the phone app announces, apps installed, a setting that is on). **A tip
shows only where what it says works**, for that person on that device: a user never gets a tip about something only
Brett has, a browser never gets the triple tap, an older phone app never gets what it cannot do. The page says where
it runs when the desktop opens (`amberx.tips.arrive`: the app or a browser, touch or not, the app's features); the
shell picks. `tipFindings` is the check: **a tip that names a command that does not exist fails** (also one without
plain words, over 160 characters, with an icon the packs lack, or a spoken example nothing answers to); it runs on the
real console in `server/walls-proof.test.ts` and on every plugin and app manifest.

**An app or a plugin ships its own tips** in its manifest (`tips`, amberx-app@1 and amberx-plugin@1): `[{ id, text,
icon, show?: { command }, for?, where?, needs?, say? }]`. They show only while it is installed, run only its own
commands (an app's: its plugins'), and are never among the first. Phone Connect ships one (send a test notice).

Two switches. Each person's own: Desktop settings → Desktop → **Show tips when the desktop opens** (Simple, on by
default; the card's **Don't show tips** is the same switch), kept in their own row on axHub (`desk-tips.json`, with
the tips seen and when the card last came up). Brett's: **Tips for users**, at the Administrator level of his own
Desktop settings: Each user chooses, or Off for everybody (one row of the console's own, `desk-tips-users.json`, only
while off). Off there, a user's desktop opens with no card and their own switch is greyed out and says why; his own
tips follow his own switch, and tips anybody asks for still come. A browser driven by a test (`navigator.webdriver`)
gets no tips by themselves. Settings dialogs are as they were.

Tests: `npx -y tsx framework/core/desktop-tips.test.ts` (the card, its widget, both switches, the hour, voice, two
people's spots), `npx -y tsx framework/core/desktop-widgets.test.ts` (what a card is, for any widget) and, in a real
browser at phone size upright and on its side and at computer width, light and dark and with the text size turned up,
`AXF_PLAYWRIGHT=<playwright-core> npx -y tsx apps/devconsole/tips.clickthrough.test.ts --must-run`.

| Say | Command | Same as |
|---|---|---|
| "show me the tips" / "tips" / "open the tips" | `amberx.tips.show` | the hold menu's Tips |
| "next tip" / "more tips" | `amberx.tips.more` | the card's next press; a swipe to the left |
| "previous tip" / "the tip before" | `amberx.tips.previous` | the card's press for the one before; a swipe to the right |
| "close the tips" / "got it" / "put the tips away" | `amberx.tips.close` | the card's X |
| "turn off the tips" / "don't show tips" / "turn on the tips" | `amberx.tips.on` | Don't show tips in the card's menu; Desktop: Show tips when the desktop opens |
| "move the tips widget to the bottom left" / "make the tips widget wide" | `amberx.widget.move.*` / `amberx.widget.size.*` | a drag; Size in the card's menu |
| "tips for users off" / "tips for users on" (the owner) | `amberx.tips.users` | Desktop: Tips for users |
| "how do I change my password" | `amberx.tips.password` | the password tip's Show me (opens axHub) |
| "show me the look tip" | `amberx.tips.do` | a tip's Show me |

**Widgets on the desktop** (Brett, Dec 27 2026: "We're gonna make widgets for the desktop, right? So there's gonna be
a new asset type, right? Desktop widgets."; the asset type `desktop-widget`, desktop-widget@1,
`framework/core/engines/desktop-widget-rules.mjs`; the running half desktop-widgets@1,
`framework/core/desktop-widgets.ts`). A widget sits over the wallpaper, beside the icons and under every window. It
dims and blocks nothing around it, stays whole inside the screen and never covers the dock. **A widget is data, never
code and never a look of its own**: its name and icon, whose it is, what it shows (words, a number, a state as a word,
rows, buttons that run commands) or the command that answers what it shows now, the sizes it can be (Small, Wide, Tall,
Large: cells of the desktop's grid), its own settings, who it is for and how often it is read again. The desktop draws
it from one mapped asset (`desktop-widget:amberx.widget`) and it wears the skin through the tokens.

Where widgets come from: the desktop's own are assets of the type (`framework/assets/desktop-widget/<id>.json`); **an
app or a plugin ships its own in its manifest** (`widgets`, amberx-app@1 and amberx-plugin@1):
`[{ id, name, icon, sizes, shows?, read?: { command }, settings?, for?, refresh?, starts? }]`. They show only while it
is installed, run only its own commands, and go with it when it is removed, with everything a person saved about them.
The check fails a widget that names a command that does not exist (`widgetFindings`, on every manifest). **This step
ships the type and no widget**: the tips are the first one (the next step), so a desktop has no Widgets item until then.

On the desktop: **drag** a widget by finger or mouse (it moves cell by cell and stops at the screen's edge and above
the dock); **a hold or a right-click** on it (or its ⋯ button, or the menu key) opens its menu: **Size**, **Move to**
(a corner or the middle), its own settings, **Read it again**, **Remove from the desktop** (said back with *Put it
back*). The desktop's hold menu has **Widgets**: every widget there is with a switch, and *Put the widgets back as
they were* (asked first). Desktop settings has the same switches in a **Widgets** section. When the screen turns or
changes size every widget is laid out again by the same rules (`layoutWidgets`): a place keeps its share of the way
across and down, a size that does not fit is cut to the biggest that does, no two overlap, and of two put on the same
cells the one placed last keeps them. A phone held upright and a wide screen each keep their own places. **A widget
that cannot be read says so on itself** (*Not read*, why, *Try again*) and never takes the others down; one that never
answers is given up on after four seconds. Each person's own: one row in their part of the store on axHub
(`desk-widgets.json`: which are on, sizes, places, settings), none while everything is as it started.

| Say | Command | Same as |
|---|---|---|
| "widgets" / "what widgets are there" | `amberx.widgets.list` | the hold menu's Widgets |
| "add the tips widget" / "turn on the tips widget" | `amberx.widget.add` | its switch in Widgets |
| "remove the tips widget" / "hide the tips widget" | `amberx.widget.remove` | Remove from the desktop |
| "make the tips widget large" (small, wide, tall) | `amberx.widget.size.<size>` (`amberx.widget.size`) | Size |
| "move the tips widget to the top left" (top right, bottom left, bottom right, middle) | `amberx.widget.move.<spot>` (`amberx.widget.move`, also a drop: `{ widget, col, row, cols, rows }`) | Move to; a drag |
| "widget setting tips show me off" | `amberx.widget.set` | its own settings in its menu |
| "refresh the tips widget" | `amberx.widget.read` | Read it again; Try again |
| "put the widgets back" | `amberx.widgets.reset` | Put the widgets back as they were |

Tests: `framework/core/desktop-widgets.test.ts` (CI), and in a real browser at phone and computer width, light and
dark, `apps/devconsole/widgets.clickthrough.test.ts` (needs Playwright: `AXF_PLAYWRIGHT=<playwright-core folder>`).

## Apps

An app is a manifest and nothing else (`app.manifest.json`, amberx-app@1):

```json
{ "$axf": "amberx-app@1", "id": "notes", "name": "Notes", "icon": "layers", "plugins": ["notes-list", "notes-tags"] }
```

(`"desktop": false` takes the app's own icon away and gives each of its plugins with a page its own: see "An app with
no icon" above.)

Installing it gives the app, with nothing more written:

- **a desktop icon** and **its own window** (above)
- **its own nav** (`default-<app>-nav`): the nav entries of its plugins, a section per group, drawn beside its screen
- **its own app menu** (`default-<app>-appmenu`), drawn under the window's title: a submenu named after the app (its
  plugins' ungrouped commands, and Uninstall), a submenu per group of its plugins' commands, and Window. It holds only
  what this app has, and every item is a registered command
- **voice commands** by its name, the moment it is installed

Uninstalling removes all of it: the icon, the window, the pin, the nav, the menu, every command, its plugins and what
they saved, and its line in the list of installed apps. It is asked twice: the menu item arms on the first press and
runs on the second; by voice, "uninstall notes" says what will go and "confirm uninstall notes" does it.

| Say | Command | On the page |
| --- | --- | --- |
| "notes" / "open notes" | `notes.open` | the app's icon, its dock button |
| "close notes" | `notes.close` | the window's Close, Window → Close |
| "notes menu" | `notes.menu` | the menu bar in its window |
| "notes navigation" | `notes.nav` | the nav in its window |
| "uninstall notes", then "confirm uninstall notes" | `notes.uninstall` | <Name> → Uninstall (press twice) |
| "install notes" | `amberx.app.install` | the Install button on the desktop |
| "what can i install" | `amberx.app.available` | the Install buttons |

Which apps are installed is one row in the shell's part of the store on axHub (`apps.json`). The manifests that ship
in the image (this app's own) are installed on a first start; after that the saved list decides, so an uninstalled
app stays away until it is installed again. A plugin a manifest names that is not there is reported as not available
and the app installs without it. The plugin folders ship in the image (`plugins/`): the loader checks each one's
contract before its code (bundled from its `index.ts`) runs. The Dev Console app's plugins today are the Sandbox and Build Studio
(`plugins/build-studio/README.md`: plans, the orchestrator and the pipeline hook, every action a command).

### A plugin's own page

An app made of plugins shows one plugin's page in its window at a time: the plugin whose nav entry was run last (a
tap on it, its name by voice, REST), else the first of its plugins that has a page. The entry whose page is showing
is marked in the app's nav. Which page shows is the running shell's, like its open windows: nothing of it is saved.

A plugin ships no code that runs in a browser. Its page is data: the host runs `<plugin id>.screen` with the window's
size and the plugin answers a **page@1** document (`framework/core/engines/page.ts`), which the page draws with the
framework's controls and the look in force:

| Block | What it is |
| --- | --- |
| `nav` | the page's own navigation: a bar of entries, one with more under it drops them down (never a row of tabs) |
| `head`, `note`, `text`, `facts` | a title with its line, something to know with its presses, a paragraph, names and what they say |
| `toolbar` | groups of presses, presses that are on or off (filters), a search, a pick of one |
| `badges` | a row of status badges: a name, what it says (or what it is doing, scrolling across), a status animation, a press |
| `grid` | rows in columns; a row opens in place (its own blocks), has a menu with only what works on it, can flash once |
| `section`, `form`, `actions`, `state` | a card that holds more blocks; fields and the presses that send them (a field can save by itself when it is left); a row of presses; nothing here / nothing found / an error, with the way on |
| `dialog` | one dialog over the screen, made of the same blocks, with the press that closes it |

Every press is an action: a registered command with its arguments, so a page works by a tap, by voice, by REST and by
MCP alike. A press that cannot be made now says why when it is pressed; one that destroys asks first; an answer
that carries `undo` shows Undo beside what was said; one that carries `copy` puts those words on the clipboard. A
status animation (`anim`: splitting, building, ci, fixing, merging, landed, running, failed) names what is going
on; the stylesheet draws each, and all of them stop under reduced motion while the word stays. A page can ask to be
read again by itself (`refresh`, in seconds); a reading that brought nothing new draws nothing.

The host checks the document before it hands it on (`pageProblems`): a page that is not page@1 shows in its window as
"could not be shown", with what is wrong, and the rest of the desktop still draws. A plugin with no page says so in
the window by its own name and points at the app's menu. `<plugin>.screen` is never a menu item.

| Say | Command | On the page |
| --- | --- | --- |
| "build studio" | `build-studio.open` | Build Studio's entry in the Dev Console's nav: its page shows, and the window comes up |
| | `build-studio.screen` | run by the host for the window; never pressed |

Build Studio is the first plugin with a page: `plugins/build-studio/README.md` → The screen.

## The sandbox

sandbox.amberxai.com is a second Dev Console: the same image, built from a **test copy of the repo** on the VPS, with its
own container (`devconsole-sandbox`), router, database (`amberx_sandbox`), state and cron. Nothing done in it touches
anything live: the copy can never push (its push address is a dead one), the live checkout is only read, and the live
container and database are never named. axHub's sign-in wall is the same (hub admins only).

The **Sandbox** plugin (Tools → Sandbox in the Dev Console's nav) drives it from either Dev Console:

| Say | Command | What it does |
| --- | --- | --- |
| "sandbox" / "open the sandbox" | `sandbox.open` | where the sandbox is, whether this is it, the reset waiting or last done |
| "is this the sandbox" | `sandbox.where` | asks the host (`amberx.host`: host name, sandbox or not, commit) |
| "reset the sandbox" / "reset the sandbox from <branch>" | `sandbox.reset` | asks for a fresh test copy (the branch in its settings, `main` by default) |
| "cancel the sandbox reset" | `sandbox.cancel` | takes back a reset the VPS has not started |
| "sandbox history" / "clear the sandbox history" | `sandbox.history` / `sandbox.clear` | the resets asked and what came of them |

A reset is a row in the plugin's own table on axHub (`plugins/sandbox`, table `requests`). Every 5 minutes
`deploy/install-sandbox.sh --tick` runs the oldest one asked in either database: it makes the copy again from that
branch (the live checkout's fetched copy of it), rebuilds the sandbox with the live installer and writes back
`running`, then `done` with the commit or `failed` with why. The sandbox's database is kept across resets.

Install once on the VPS: `sudo bash deploy/install-sandbox.sh` (needs the A record `sandbox` → the VPS in the
amberxai.com zone). By hand: `--reset [branch]`, `--check`.

### Approve or deny before anything merges (the sandbox gate)

Only builds that change a screen wait in the sandbox (Brett, Dec 28 2026: "You don't need to do things in the sandbox
unless it's a UI."; this replaces "everything is approved in the sandbox", Dec 22 2026). A build that changes
something he can see (a page, dialog, menu, style, skin, icon, phone screen or overlay) merges into main only after
he approved that exact commit in the sandbox (sandbox-gate@1). A build that changes nothing on screen is not put in
the sandbox and does not wait for him: it merges by itself once its CI is green. Every build goes through the gate,
emergency or not, and no build has to ask.

**How the gate tells.** From the files the pull request really changes, as GitHub lists them (every page of the list,
checked against GitHub's own count, and a renamed file by its old name too), never from what the build says about
itself (`judgeChange` and `fileKind` in `deploy/sandbox-gate.mjs`):

| The pull request changes | The gate says | What happens |
| --- | --- | --- |
| only files it knows cannot change a screen: notes and docs (`_claude/`, `*.md`), tests, drills and benches, server code (`*.py`, `*.sql`, container files), the installers and host scripts in `deploy/`, `services/`, the build tools in `framework/cli/` | no screen changed | not put in the sandbox, not asked: a signed no-screen pass, CI, then the merge |
| a file that draws: `*.tsx`, `*.css`, `*.html`, pictures and icons, fonts, anything under an `assets/` folder (skins, themes, menus, dialogs), a page (`screen.ts`, `main.mjs`), a manifest (`plugin.json`, `app.manifest.json`), Android code and layouts | a screen change | waits for him in the sandbox |
| any other file (the gate does not know it), or a list of files it could not read whole | cannot tell: counts as a screen change | waits for him in the sandbox |
| the gate's own files or the CI workflows (`.github/`) | the gate itself | always waits for him |

A mix waits: one screen file among any number of others is a screen change. A new commit is a new row and is judged
again, so a build that turns into a screen change on a later commit waits from that commit on, and the pass of the
earlier commit does not carry over. The list of files that cannot change a screen is short on purpose; adding to it
is a change to the gate, which he approves.

**A no-screen pass is still the gate's signed answer.** The tick signs it with the gate's key for that exact commit
and `merge-gate.yml` writes the same required status, `Sandbox approval (Brett)`, with the words "No screen changed
(notes, tests or server code only): not waiting for Brett, it merges once CI is green". Before it writes it, the
workflow reads the pull request's files itself, from main's copy of the rule, and refuses the pass (a red run, no
status) when any file could change a screen, whatever the signed answer says. The pass is a row like any other
(`send: 'noscreen'`): the Sandbox page lists it in *Builds approved and denied* as **No screen changed** with where
its merge is (sent, testing, live, failed), and "approval history" says it by voice. It cannot be approved or
denied, and it is never shown as his answer. While a build he sent live is still on its way into main, a no-screen
build that is green merges right after it, not under it. Main stays protected with no bypass.

| Say | Command | What it does |
| --- | --- | --- |
| "what needs my approval" / "what is waiting" | `sandbox.waiting` | the build in the sandbox now: what changed in plain words, the proof it works (its CI checks), how many are queued |
| "approve" / "approve it" | `sandbox.approve` | yes to that build: that exact commit merges and ships live |
| "deny" / "deny it because <note>" | `sandbox.deny` | no, with an optional note: a different version comes back and asks again |
| "approval history" / "what did i approve" | `sandbox.reviews` | every build asked and what he said, and every build that changed no screen and was passed without asking |

1. **Every pull request is asked.** Every 5 minutes the gate's tick on the VPS (`deploy/sandbox-gate.mjs --tick`)
   gives every open pull request into main a row for its head commit in the plugin's `reviews` table (the sandbox's
   own database), and judges it from its files (above). A build that changes no screen leaves the line there. The
   others wait: one at a time, oldest first, it gets the build ready (main pulled into its branch if main moved on;
   a build whose CI already ran red, or that conflicts, does not hold the line up) and puts it in the sandbox. Work
   that stays in the sandbox runs no CI (Brett, Dec 25 2026): the gate starts none and waits for none before it shows
   a build: the test copy is made again from the build's own branch and the sandbox is rebuilt, so what
   runs there is the build's real code. While an approved build is still on its way into main the next one waits.
   Pull requests that were open before the gate was switched on (`GATE_OLD_UPTO`, Dec 24 2026) get no row and never
   reach his line until he says what to do with them; `node deploy/sandbox-gate.mjs --old` lists them, grouped.
2. **Parked.** The row is `showing` until Brett answers. Nothing runs while it waits: no time cap, no build slot, no
   runner, no tokens. The row says why it waits: the screen files it changes, or the files the gate cannot tell about.
3. **Approve and deny count only in the sandbox**, and only while the sandbox runs the very commit of that build
   (the host's own commit is compared), so what he approves is what he is looking at. The plugin writes his answer
   into the row and does nothing else. **The page shows that the answer was taken, and where it is:** right after the
   press the Approve and Deny buttons are gone and the same place says *Approved* with its steps (Approved, Sent,
   Testing, Live; each Done, Now or Next), then moves on by itself as the gate moves the row on, to *Live* or to
   *Failed* with why; a denial says *Denied* and *Build told*. While an answer is on its way the page reads itself
   again every 2 seconds, so nothing is reloaded; "what is waiting" says the same by voice. A build takes one
   answer: the same answer pressed or said again on that commit writes nothing ("Already approved; nothing was sent
   twice"), and the other answer is refused. Proof in a real browser:
   `plugins/sandbox/answer.clickthrough.test.ts`.
4. **Approved:** the tick signs the answer with the gate's key and sends it to GitHub. `merge-gate.yml` checks the
   signature and sets the commit status `Sandbox approval (Brett)` on that commit. Only now is CI started on that
   commit (once); nothing merges until it is green, then the tick merges that exact commit (GitHub refuses if the
   branch moved) and the live installers ship main as always. The row says where the send is in plain words: `sent`
   (CI asked for), `testing` (CI running), `live` (merged), or `failed` and why (CI red, CI never reported, main
   moved on). A send he takes back before it is live (`back` on the row) is told to GitHub as denied: it never merges.
5. **Denied:** the status says so and his note is written on the pull request. A different version is a new commit on
   the branch; it gets its own row (round 2, with what he said) and comes back to the sandbox, until he approves.
6. **If the code has to change to merge** (main moved on, a conflict, CI red), the new commit has no approval: it goes
   back to the sandbox and is asked again. An approval never carries over to another commit.
7. **Tweaks sent live with the switch are not asked a second time.** A pull request that is exactly a landing he sent
   with **Send it live** (below) gets its row as already approved: its branch, the very commit the landing tick
   pushed, only the files the landing names, each an asset a landing may write, read from the sandbox's own database.
   Anything else about it differs and it is asked like any build; so is the new commit if the code has to change.

Why no build can skip it: main's ruleset requires that status from GitHub Actions, with no bypass
(`deploy/branch-protection.mjs`). Only `merge-gate.yml` writes it; it starts on `repository_dispatch` only, so it
always runs main's copy and never a build branch's; and it writes success only for an answer signed with the gate's
key (his approval, or a no-screen pass that its own look at the files agrees with), which is on the VPS (root only, `/etc/devconsole-sandbox/gate.key`). GitHub holds only the public half
(`GATE_PUBLIC_LINE` in main's copy of `deploy/sandbox-gate.mjs`), which can check an answer and never make one.

Switched on Dec 24 2026 on the VPS: `sudo node deploy/sandbox-gate.mjs --install` checks that the sandbox answers
with a valid certificate (and stops if not), checks the key, writes the cron line and creates main's ruleset. The
tick keeps trying to create the ruleset on every pass until the server's GitHub token may manage repository rules
(Administration: Read and write), and says so in its log until then. `--check` says what is waiting, whether the
sandbox answers and whether main is protected. `GATE_MERGE=off` leaves the merge itself to the repo's merge queue.

Known gaps: the phone is not buzzed when a build starts waiting (ask "what needs my approval"); the build that was
denied is told on its pull request and by the commit status, and whatever builds the next version has to read it
there; a build that edits `.github/workflows` could write a status of its own from its branch, so the
review calls such a build out ("Careful: it changes the CI workflows") and that change is one to read before approving.

## Rules

Every rule and every gate a build follows is a row of one store that belongs to the framework (rules-store@1,
`framework/core/rules-store.ts`, in Postgres on axHub). **Rules** is the plugin on top of it. It names no app, so it
stands on its own: its own icon on the desktop and its own window ("open rules"). It adds no navigation menu and no
app menu. It keeps no rule itself: it asks the store through the shell's commands (`amberx.rules.*`,
`framework/core/rules-commands.ts`), like any other plugin can.

Only Brett changes a rule. Every request that reaches this shell came through axHub's sign-in wall as a signed-in hub
admin, and the store refuses a change from anybody else whatever command is used. A build has two commands of its
own, and neither changes a rule: it can **propose** one (it waits for his yes) and **report** how it did against one.

| Say | Command | What it does |
| --- | --- | --- |
| "rules" / "show the rules" / "show the broken rules" | `rules.open` | the list: one line that says how things stand, the numbers (on, watching, off, broken now, words only), every row, what each filter would leave, the saved views. Takes `search`, `state`, `appliesTo`, `owner`, `kind`, `checked` (`checked` / `words`), `result` (`passed` / `broke` / `would-break`), `by`, `view` |
| "are we good" | `rules.summary` | the one line: "32 rules and 21 gates, 53 on, 9 checked by CI, none broken this week." The same line is the top of the screen, with a word for it (All good, Broken, Not known), the five numbers under it (each a press that lists what it counts; a second press shows every rule again) and, when a rule is broken, a button to it |
| "find rules about credentials" | `rules.find` | search as words, over names, texts and whys |
| "show rule 13" / "what does rule 13 say" | `rules.show` | one rule: what it says, why, exactly what a build reads, its checks, versions, results, who changed what, warnings, the rule before and after |
| "which rules have no check" | `rules.unchecked` | the rules that are words only |
| "which rules are broken" | `rules.broken` | rules that are on and whose last build broke them |
| "new rule" / "add a rule" | `rules.new` | the New rule form, where an opened rule would be (its own page on a phone). A rule started before and not saved comes back |
| "new rule <name>, it says <what it says>" | `rules.add` | a spoken rule fills the same form in and is read back first, with any rule it repeats or contradicts; then "save the rule" (`rules.save`) or "discard the rule" (`rules.discard`). REST and MCP send `title`, `text`, `why`, `appliesTo`, `state` and it is saved as sent. A new rule starts on Watch unless said |
| "set the new rule's why to …" / "… applies to screens and plugins" / "… state to on" | `rules.new.type` | a part of the new rule (name, what it says, why, applies to, state; the page sends `title`, `text`, `why`, `scope` to flip one of what it applies to, `state`). It answers what a build will read and what the rule runs into; by voice the whole rule is read back |
| "rename rule 13 to …" / "change rule 13 to say …" | `rules.change` | change its name or text (`title`, `text`, `why`, `appliesTo`, `state` by REST and MCP) |
| "copy rule 2" | `rules.copy` | a copy right under it, off until it is changed and turned on |
| "move rule 13 to 2" / "… up" / "… down" / "… first" / "… last" | `rules.move` | its place in the list |
| "turn on rule 13" / "watch rule 13" / "turn off rule 13" | `rules.on` / `rules.watch` / `rules.off` | On stops a build that breaks it; Watch says what it would have stopped and stops nothing; Off does nothing. One tap, and it can be undone. From Watch to On, a rule that would have stopped builds is not turned on yet: the screen shows which (each with its link) and asks; one that caught nothing goes on at once and says so |
| "delete rule 5" | `rules.remove` | deletes it; "undo the rule change" brings it back whole, in its place |
| "confirm the rule change" | `rules.confirm` | the yes to a question: switching off or deleting a rule that protects something (the old console, credentials, where data is stored, his approval) asks first and says what is no longer protected; and turning on a rule on Watch that would have stopped builds |
| "leave the rule as it is" | `rules.keep` | the no to that question: nothing is changed |
| "undo the rule change" | `rules.undo` | takes the last change back, one at a time; rules that were changed together (the ticked ones) go back together |
| "reset rule 2" | `rules.reset` | a rule the framework ships goes back to its shipped words |
| "history of rule 13" / "who changed the rules" | `rules.history` | who changed what and when, latest first |
| "compare versions of rule 13" | `rules.compare` | two versions side by side (`a`, `b`; none named = the last change), the differing words marked |
| "restore rule 13 to version 2" | `rules.revert` | the rule as it was in that version, as a new version |
| "which builds broke rule 13" / "rule results" | `rules.results` | which builds passed, broke or would have broken it |
| "which rules disagree" / "which plans go against the rules" | `rules.warnings` | two rules that say the same or the opposite, and parked plans that set out to do what a rule forbids |
| "propose a rule …" | `rules.propose` | a proposal (`from`, `rule` or `target` + `patch`, `why`); it changes nothing |
| "proposed rules" | `rules.proposals` | what waits for an answer |
| "accept the proposal" / "decline the proposal because …" | `rules.accept` / `rules.decline` | his answer; an accepted rule starts on Watch |
| "export the rules" | `rules.export` | every rule as one file (rules-export@1) |
| "import rules" | `rules.import` | `file`: first a look at what would be new and what would change; nothing is brought in. With `show: true` (the page's Import) the look is put on the screen. With no file (by voice) the place to pick one is put on the screen. `apply: true` brings it in at once (REST and MCP). An import never deletes |
| "bring the rules in" | `rules.import.apply` | yes to the file that was looked at: its rules are brought in; one Undo takes the whole import back |
| "cancel the import" | `rules.import.cancel` | no: nothing is brought in |
| "save this view as credentials" / "saved rule views" / "delete the rule view credentials" | `rules.view.save` / `rules.views` / `rules.view.delete` | the search and filters under a name; Broken, Words only, On watch and Off are always there |
| "filter the rules by words only" / "… by screens" / "… by broke it" | `rules.filter.by` | puts that filter on, on top of the search and filters in use (said again, it comes off). The filters: Applies to, State, Checked (Checked / Words only), Last result, Changed by |
| "take off the state filter" / "clear the rule search" | `rules.filter.off` | one filter in use comes off (`key`, and `value` for one of several); the rest stay |
| "clear the rule filters" / "show every rule" | `rules.filter.clear` | the search and every filter off |
| "rules settings" / "set rules row height to comfortable" | `rules.settings` / `rules.settings.set` | a new rule starts (Watch, On, Off), row height, ask before unprotecting, read a spoken rule back |
| "tick rule 3" / "untick rule 3" / "tick all the rules" / "untick all the rules" | `rules.select` / `rules.unselect` / `rules.select.all` / `rules.select.none` | ticks rows of the list as shown (`id`, `ids`, a number or a name; `on: false` unticks). A filter that hides a ticked row unticks it |
| "turn on the ticked rules" / "watch the ticked rules" / "turn off the ticked rules" | `rules.selected.on` / `.watch` / `.off` | every ticked rule at once; only the ones not in that state yet are changed, and said. Off asks first when one of them protects something |
| "comfortable rule rows" / "compact rule rows" | `rules.rows.height` | the two row heights: compact (one line) or comfortable (what the rule says under its name); kept as its setting |
| "next rule" / "previous rule" | `rules.next` / `rules.previous` | the rule after or before the open one, through the list as it is shown (its search and filters), without going back to the list |
| "edit rule 13" / "edit the rule" | `rules.edit` | edit it where it is shown (the one named, else the open one). Changes that were typed and never saved come back |
| "set the open rule's why to …" | `rules.edit.type` | a part of the rule being edited (name, what it says, why, good example, bad example, how to fix it; REST and MCP send `title`, `text`, `why`, `good`, `bad`, `fix`, `appliesTo`, or `scope` to flip one of what it applies to). Nothing is saved yet |
| "save the changes" | `rules.edit.save` | saves what was changed as one change (one undo) |
| "discard the changes" then "yes discard the changes" | `rules.edit.cancel` | stops editing; changes that are not saved are asked about first |
| "keep editing" | `rules.edit.stay` | asked to go somewhere else with changes not saved: stay |
| "compare the versions" / "what changed in rule 13" | `rules.compare` | two versions side by side in the opened rule (`a`, `b`; none named = the last change), the older one on the left |
| "close the comparison" | `rules.compare.close` | |

The list: a row holds its tick, its grip, the number and the name (strongest; a long one ends cleanly, shows in full
on hover and when opened), what it applies to, its state as a word with its dot (On, Watch, Off), Checked or Words
only, the last result with its time, the switch, and its ⋯ menu. Every cell sits in one column across the rows and
the header names them; where the list is narrower (a rule open beside it, a phone) the screen says how much fits
(`fit` of `rules.screen`: wide, mid, narrow) and what a dropped column said goes under the name. The switch is the
usual press (On turns it off, asking first where it protects something; anything else turns it on). The rest is in
the row's menu, the same on the ⋯ button, a right-click, the menu key and a hold-down: Open; State (On, Watch, Off);
Move (up one, down one, to the top, to the bottom); Its record (who changed it, which builds passed or broke it);
Copy; Put back on its default (a rule that was changed); Delete (asked first; undo brings it back). The grip drags a
row to a new place among its owner's rules (`rules.move` with `to`); on the grip the up and down arrows move it one
place, Home and End to the top and bottom. Ticked rows get a bar above the list with On, Watch and Off for all of
them, each saying how many rules it would really change. The rule that is open stays marked in the list.

On, Watch and Off. Each state has a word, a colour (its dot: green, amber, an empty ring) and a short line on what it
does; the opened rule shows the three side by side with the one in force marked, since when and who put it there. A
press on another puts the rule there in one tap and an Undo comes with it: in what the shell says back, beside the
state, and in the list's tools (it says where the rule goes back to). A rule on Watch shows under its states what it
would have stopped in the last builds that reported on it, each with a link to its build. Two changes are asked about
first, and nothing changes until the answer (`question` of `rules.screen`: beside the rule it is about when that rule
is on screen, else over the list; Escape is no; forgotten after two minutes): turning on a rule on Watch that would
have stopped builds (the builds are listed again, with their links), and turning off a rule that protects something
(it says what is no longer protected), one rule or the ticked ones together. A new rule, and one that comes from a
proposal or an import without a state, starts on Watch (setting *A new rule starts*).

The opened rule, top to bottom: its name, its state as a word with what that state does, On / Watch / Off and the
switch; what it says; why; a good and a bad example; how to fix it; what a build reads (the name and what it says,
exactly as a brief carries them); its checks, each with how it did last, when, and the build; the builds that passed
it, broke it or would have, newest first, each a link to its build where the build gave one (`url` of
`amberx.rules.report`); who changed what and when, one line per version. A part nobody wrote says so. Previous and
Next step through the list as it is shown. Any version can be compared with the one before it or with now: the two
sit side by side under the name, what went marked on the left and what is new on the right, and either can be picked
again from its dropdown; an older one is restored from there or from its line (asked first; undo takes it back).

**Edit** turns the same parts into fields, in place. What a build will read follows the typing at once, beside the
name and the words where there is room. Save and Cancel stay under the rule, always in sight (Ctrl + Enter saves,
Escape cancels), and say what is not saved or what is missing. What is typed is sent to the shell a moment after the
last key and before any other press, and kept in the plugin's `drafts` table on axHub until it is saved or discarded:
a reload, a lost connection or a restart loses nothing, and editing the rule again brings it back. Going to another
rule, Next, Back or Close with changes that are not saved is asked first, in the same bar: Save and go on, Discard
and go on, Keep editing. A rule someone else changed meanwhile says so before it is saved over. Good example, bad
example and how to fix it are fields of the rule in the store (`good`, `bad`, `fix`), so they have history, undo,
export and import like the rest.

Adding a rule. **New rule** (the list's tools, or "new rule") opens one short form where an opened rule would be:
its name, what it says, why, what it applies to, and the state it starts in (the three states, each with what it
does; Watch unless the setting says otherwise). The rest (examples, how to fix it, its checks) is added after, in the
saved rule's Edit. What a build will read is beside the name and the words and follows every key. Under the fields,
*Before you save* follows the typing a moment later: a rule that says the same, one that says the opposite (with the
sentence it says), and a parked plan that goes against it, each with the press that opens that rule or the link to
that plan (a plan has a link when whoever told the plans gave one: `url` of `amberx.rules.plans.tell`, https only).
A warning never blocks a save. What is typed is kept on axHub (the plugin's `drafts` table) until it is saved or
discarded, so opening a warned rule, closing the form, a reload or a restart loses nothing: the button reads *New
rule (not saved)* and brings it back. Save (Ctrl + Enter) adds the rule last in the list, opens it in the form's
place and comes with Undo; Discard asks first once something is typed. By voice the same form is filled in ("new
rule …", then "set the new rule's why to …") and read back; nothing is saved before "save the rule", and a second
spoken rule never writes over the one being written.

Import and Export are in the form's tools. Export saves every rule as one file (`rules-<date>.json`). Import opens
the file picker; the file is read in the page and shown first, in the form's place: what is wrong with it (then it
cannot be brought in), the rules it would add, and the rules it would change, each with what is here now beside what
the file says and the differences marked. Nothing changes until **Bring in N rules**; Cancel drops the file. One
Undo takes a whole import back. A file that is not JSON, or over 2 MB, is refused in the page with what to pick.

On the screen the search and the filters are on the left (above the list on a phone, the filters in a sheet). The list
follows the search as it is typed, over names, texts and whys, with the words found marked and, for a hit outside the
name, the words around it. Beside each filter value is how many rules a press on it would leave, counted with the
search and the other filters still on (`leaves` of `amberx.rules.list`); a value that would leave none cannot be
pressed. The filters in use stay above the list as chips: a press takes that one off, Clear all takes them all off.
The search and filters are in the page's address (`?rules.search=axhub&rules.state=on`), so a link opens the same list
and the back button brings the last one back. A list that is no saved view yet can be saved under a name; his own
views can be deleted (asked first), and each view shows how many rules it leaves.

Every state of the screen says what happened and what to do next:

| State | What shows | The way on |
| --- | --- | --- |
| Loading | Grey shapes where the real things will be, never a blank part: the desktop's icons before the shell's first answer; the list's rows (same grid, as many as were there, the column names and tools staying put) while a filter, a view or a number is asked for; the opened rule's name, states and parts while a rule is on its way. A rule's part is drawn where it will be and as wide as it will be (`layoutOpen` and `fitOpen` of `rules.screen`), so nothing moves when it comes. Shapes show only after 150 ms without an answer, so a quick answer never flashes them. They do not pulse with reduce motion on | none needed |
| No rules | **No rules yet**, what a rule is, and that it can also be said (`emptyState` of `rules.open`, kind `none`) | **New rule** (the form opens with the keyboard in its name) |
| Nothing found | **Nothing found**, what was searched and that filters are on | **Show every rule**; with a search and filters, also **Search every rule for "…"** |
| One rule, 500 rules | The same list. A long list is drawn 60 rows at a time: the next stretch comes by itself as the end nears (or with **Show more**, which says "Showing 60 of 500"), added under the rows that are there. A long answer goes out gzipped | scroll, or Show more |
| Very long text | A long name ends cleanly in the list (two lines on a phone) and wraps in full in the opened rule; a word with no spaces breaks instead of widening anything | open the rule to read it all |
| An error | In the window: **Rules could not be shown**, that nothing was changed and that it is logged on axHub (the page's error log), and what the screen said word for word | **Try again** (`amberx.open`), **Back to the desktop** |
| Offline, or the shell not answering | A strip at the top of the screen: **Offline** or **No answer**, the time the screen is from, that nothing is sent until it is back and what was typed is kept. What is on screen stays readable. It goes by itself when the shell answers | **Try now** (`rules.open`) |
| The rules store away | The shipped rules, read only, with a note saying so (the top line says **Not known**) | **Try again** in the note (`retry` of `rules.open`) |
| Not allowed | A screen that answers `not_allowed`: **You may not see Rules** and who may. A session that ended: **You are signed out**, nothing lost | **Back to the desktop**; **Sign in on axHub** (the page loaded again, through the sign-in) |

A window too short for the top line and a list under it (a phone held sideways, a small window: `room: short` of
`rules.screen`, under 560 px) puts the top line at the start of the list, where it scrolls away with the rows; the
column names stay. How much of a row fits (`fit`) is counted for the default scale: after every draw the page
measures the name's column and drops columns, the same steps and one more (the state under the name too), until the
name has room, so a skin with a roomier scale or large text never squeezes the name out; the same way, where the top
line leaves the list fewer than five rows it is put at the start of the list. A part's tools go under its title where they do not fit beside it. A row
brought into sight by the keyboard never stops under the column names. Every press is at least 44 px on a touch
screen, in both directions, whatever the skin's scale. A press made while the page is busy with its own housekeeping
(fitting the windows, a search being typed) runs right after it; a double tap is still one press. The server sends a
long answer gzipped.

A rule is named by its number in the list ("13", "thirteen"), its id, or its name. Every command works the same by
voice (`POST /api/shell/voice`, the route Phone Connect uses), REST (`POST /api/shell/run`) and MCP.

What is kept about the rules is the framework's too (rules-book@1, `framework/core/rules-book.ts`, tables `history`,
`results`, `proposals` and `plans` beside the rules): every change with how it was and how it is, each build's result
against a rule (`amberx.rules.report`: `{ from, rule, result, build, check?, note?, url? }`), the proposals, and the
parked plans as they were last told (`amberx.rules.plans.tell`: `{ from, plans: [{ id, title, text }] }`). The plugin's
own rows are its saved views, the shape of its screen, changes to a rule that are not saved yet, and its settings; uninstalling it removes those and leaves the rules in force.

If the store cannot be reached the list still shows: the rules the framework ships are in force, the screen says so,
and nothing can be changed until it is back. On a host without the rules store every command answers that the rules
are not available.

### The screen

The Rules window is drawn in the framework's panes@1 shape (`framework/core/engines/panes.ts`): the host asks the
plugin for its screen (`rules.screen`, with the window's size; any app answering `<app>.screen` gets the same), and
the page draws it with the framework's `fx-panes` classes (`framework/ui/axf.css`).

- **Computer**: the filters on the left, the list in the middle, the opened rule on the right. Opening a rule makes
  the list narrower and never covers it. The filters and the opened rule can be made wider or narrower (drag the edge,
  or arrow keys on it) and folded away; the list can be folded while a rule is open, to read it wide. A short window
  narrows the opened rule first, then the filters, then folds the filters for now (that is not kept).
- **Phone**: the list full width; a rule opens as its own page with Back to the rules; the filters come up in a sheet.
- **Kept**: each part's width and which parts are folded are one row of the plugin's own table on axHub
  (`layout`); which rule is open and whether the sheet is up are not data and start fresh after a restart.

| Say | Command | On the page |
| --- | --- | --- |
| "show rule 13" | `rules.show` | a row of the list (the rule opens beside it, or as its page on a phone) |
| "back to the rules" / "close the rule" | `rules.back` | the opened rule's close, Back to the rules on a phone |
| "show the filters" / "close the filters" | `rules.filters` / `rules.filters.close` | the list's filters button; the sheet's close, a tap beside it |
| "make the filters wider" / "make the rule narrower" | `rules.layout.wider` / `rules.layout.narrower` | arrow keys on an edge |
| (a drag let go) | `rules.layout.resize` (`part`, `width`) | dragging an edge |
| "fold the filters" / "unfold the list" | `rules.layout.fold` / `rules.layout.unfold` | each part's Fold, the list's Show list / Show rule |
| "reset the rules layout" | `rules.layout.reset` | |

What fills each part (the filters, the rows, the opened rule) is drawn from the same answers as `rules.open` and
`rules.show`; the Layout sub-steps of the plan design each one. Not here yet: nothing tells
the store the parked plans yet: Build Studio still lives in the old console, so "which plans go against the rules"
checks only plans that were told with `amberx.rules.plans.tell`.

## App settings

Every app has a settings screen, and no app builds it (amberx-app-settings@1, `framework/core/amberx-settings.ts`). It
is the default settings interface, an asset every app gets (default-settings@1,
`framework/core/engines/default-settings.mjs`; in the asset map as `settings-page:amberx.app-settings`): an app is
installed and the screen is there, inside its window. The app only lists what it has in its manifest; the framework
makes the page. It opens from the window's Settings button, from <Name> → Settings in the app's menu, or by saying
"notes settings".

- **Level toolbar**: Simple / Basic / Developer / Administrator (the framework's settings levels), on by default and
  hideable. A setting shows from its level up; the rest sit in a folded "More settings" container.
- **No Appearance on the desktop.** No app's and no plugin's settings show an Appearance section here (Brett, Dec 26
  2026): the look is set once, in the **Appearance** box at the top of the desktop's Settings (the dock's Settings
  button, "all settings" or "appearance" by voice; see The desktop), and everything on the desktop wears it. Each user's pick is their own. This host is the desktop, so it
  makes its app settings with `desktop: true` (`server/main.ts`, and `server/user-desks.ts` for every user's own
  desktop); an app or plugin added later has none either. CI fails a page on the desktop that shows it
  (`settings-check`, `settings-page-test`, `app-settings-test`, `devconsole-host`).
  - An app that was given a look of its own before wears the desktop's look here. What was picked for it is not
    deleted (its rows `appearance.skin` and `appearance.mode` under `apps/<app>` stay, and Reset settings leaves them
    as they are): it is what the app wears when it is opened on its own, outside the desktop, where its settings keep
    their Appearance (Skin: Default and every skin the host ships; Light or dark). The host says at start which apps
    have one.
  - A setting an app lists itself that only happens to be about looks (a row height, a chart's colours) is the app's
    own and stays on its page.
- **Notifications**: the app's own notification store (notification-store@1,
  `framework/core/engines/notification-store.mjs`). The app's manifest lists its notification types
  (`"notifications": [{ "id": "due", "label": "Due today", "hint": "A task is due.", "default": true }]`) and each is
  a switch here. A type the app adds later shows up by itself; an app with none says so.
  `settings.notificationAllowed(app, type)` is what a sender asks before it sends.
- **About**: the app's name, version and build number (the manifest's `version` and `build`; with no build of its own,
  the commit this host runs, `AMBERX_SHA`).
- **Reset**: every setting of the app back to its default, after a question (a second press, or "confirm reset
  settings").

| Say | Command | On the page |
| --- | --- | --- |
| "notes settings" / "open settings" (the app on top) | `amberx.settings.open` | the window's Settings, <Name> → Settings |
| "close notes settings" / "close settings" | `amberx.settings.close` | Back |
| "use the harbor skin" / "use the default skin" | `amberx.settings.skin` (the whole desktop: it hands over to `amberx.appearance.skin`) | Settings → Appearance → Skin |
| "dark mode" / "light mode" | `amberx.settings.mode` (the whole desktop: it hands over to `amberx.appearance.side`) | Settings → Appearance → Light or dark |
| "turn off due today notifications" / "turn on all notifications" | `amberx.settings.notify` | a notification switch |
| "reset settings", then "confirm reset settings" | `amberx.settings.reset` | Reset settings (press it twice) |
| "settings level simple" | `amberx.settings.level` | the level toolbar |
| "hide the level toolbar" / "show the level toolbar" | `amberx.settings.levelbar` | the level toolbar itself |

A command that names no app means the app on top. What is picked is saved on axHub only, under the app's own owner
`apps/<app id>`: one row per setting in `amberx_settings`, and the notification switches as the app's notification
store (`notifications.json`, a row in `amberx_docs`); a setting on its default has no row. Uninstalling the app removes
both. Which settings screen is open is the running shell's, like its windows. What the Override axHub switch saved
before the dropdown still reads: an app that overrode keeps its theme as its skin.

Not in this step: the level editor.

## Settings pages: every app and every plugin

Rule (Brett, Dec 24 2026; `settings-page-from-the-list` in the rules store): every app and every plugin has a full
settings page, and nobody builds one by hand. Each lists its settings in its manifest and the framework makes the page
(settings-list@1 `framework/core/settings-list.ts`, settings-page@1 `framework/core/settings-page.ts`; the kinds, levels
and Opens in choices are data in `framework/schemas/settings-list.json`).

**The list.** `app.manifest.json` and `plugin.json` hold `settings`, or `noSettings`: one plain sentence saying why
there are none.

```json
"settings": [
  { "key": "rowHeight", "label": "Row height", "type": "choice", "options": ["compact", "comfortable"], "default": "compact", "level": "simple" },
  { "key": "keep", "label": "History kept", "type": "number", "default": 20, "min": 1, "max": 500, "unit": "rows", "level": "administrator", "section": "History", "hint": "Older rows are forgotten.", "preview": "The newest {value} are kept." }
]
```

Every entry has `key`, `label` (its plain name), `type`, `default` and `level` (simple, basic, developer or
administrator). Optional: `hint`, `section` (General when it names none), `options`, `min` / `max` / `step` / `unit`,
`accept`, `preview`.

| `type` | Holds | Control on the page |
| --- | --- | --- |
| `boolean` | on or off | a switch |
| `choice` | one of its `options` | two or three side by side, more in a dropdown |
| `number` | a number inside `min` and `max` | a number field, with its unit |
| `text` | text | a text field |
| `color` | `#rrggbb` | a color picker; the color shows as it is picked |
| `time` | `HH:MM`, 24 hours ("7 pm" by voice) | a time field |
| `list` | words (`max` of them) | a chip per word with Remove, and a field that adds |
| `file` | the id of a file in the owner's own files on axHub (amberx-files@1) | Choose a file; the upload goes up in pieces |
| `secret` | a key, kept on axHub | Set or Not set, a field that takes a new one; the key is never sent back to a screen |

**The page** is the default settings interface (above) with what the list adds:

- **Whose page.** An app, and a plugin that stands on its own (Rules), have it in their own window: their own
  sections, then the rest. A plugin of an app (Sandbox) has a page of its own shown in its app's window, with the
  app's level toolbar: its own sections, Opens in, Reset. An app's page lists its plugins, each with the way to its
  page. None of them has Appearance on the desktop (above).
- **Level toolbar.** A setting shows from its level up; the rest sit in "More settings".
- **Search** filters every section a moment after the last key, through every level. **Changed only** shows the
  settings that differ from their defaults; the page says how many do.
- **Differs from the default.** A setting that differs says so, with what the default is and its own **Reset**.
  Resetting one can be taken back (Undo); removing a key or a file asks first. **Reset settings** puts all of them
  back, after a question.
- **Live preview.** A color applies as it is picked (and, in the Appearance box of the Settings place, a skin and
  light or dark); a setting with `preview` says under
  it what the value typed would do, before it is saved.
- **Opens in** (a plugin with a screen): its own window, a tab (it fills the desktop, with a tab for each screen
  opened that way) or a dialog (in the middle, over whatever is open, which is dimmed; a press beside it or Escape closes it), and **Show on desktop**,
  on or off (a plugin of an app with a page of its own has it too; see The desktop). A plugin of an app opens inside its app and says so. On a screen its window fills (a phone) all three look
  the same. Brought over from the old console's placement@1 (`framework/core/engines/placement.ts`); a plugin on its
  own cannot be placed inside an app yet, so that choice is not offered to it.

**Where a page opens from:** the gear in its window; a right-click (or hold-down) on a window's title bar (its page,
its plugins' pages in a submenu, all settings), on a desktop icon, and on a plugin's entry in its app's nav; the
**Settings** button of the dock, which lists every app and plugin with the way to its page; and by voice.

| Say | Command | On the page |
| --- | --- | --- |
| "rules settings" / "sandbox settings" | `<plugin>.settings`, `amberx.settings.show` | the gear, the right-click menus, Open settings |
| "all settings" / "close all settings" | `amberx.settings.all` / `amberx.settings.all.close` | the dock's Settings |
| "set rules row height to comfortable" | `<plugin>.settings.set` | (a plugin's own words for its settings) |
| "change the setting row height to comfortable" | `amberx.settings.set` | every control of a listed setting |
| "reset the setting row height" | `amberx.settings.restore` | a setting's Reset; Reset <plugin> settings |
| "search the settings for row" / "clear the settings search" | `amberx.settings.find` | the search field |
| "show only changed settings" / "show every setting" | `amberx.settings.changed` | Changed only |
| "opens in a dialog" / "opens in a tab" / "opens in its own window" | `amberx.settings.opens` | Where it opens |
| "hide the desktop icon" / "show the desktop icon" | `amberx.settings.icon` | Show on desktop |
| (a file is picked on the page) | `amberx.settings.file` | Choose a file |
| "close the plugin settings" | `amberx.settings.hide` | Back, on a plugin's page |

**Where it is saved.** On axHub only. A plugin's values are its own settings (`plugins/<id>`, a row per setting; the
plugin hears every change as `<id>.settings.changed` and reads them through `ctx.settings`). An app's are a document
under its own owner (`apps/<id>`, `listed-settings.json`). Where a plugin opens is a document of the plugin's
(`settings-page.json`); whether its icon shows is the desktop's own arrangement. A setting on its default has no row.
Uninstalling removes them with their owner. Which page shows, and what is typed in its search, is the running shell's.

**The check.** `npx -y tsx framework/core/settings-check.mjs` (CI: `settings-check`) fails an app or plugin of the new
console that lists no settings and does not say why, has a setting without a plain name, a default of its kind and a
level, draws a settings page of its own (a command of its own named settings, preferences or options, or code that
draws a settings screen), or puts Appearance on a page on the desktop: a listed setting in a section called
Appearance, one that is the skin or light or dark itself, or a host of the desktop (`apps/<app>/server/`) that makes
app settings without `desktop: true`. `--list` shows what each lists. Tests: `framework/core/settings-check.test.mjs`,
`framework/core/settings-page.test.ts` (every page on the desktop, read one after the other, shows no Appearance),
`framework/core/amberx-settings.test.ts`, `framework/core/desktop-settings.test.ts`, `server/host.test.ts` and the
click-through (`clickthrough.test.mjs`, step 5).

What exists has its page: **Dev Console** (no settings of its own: its screens are plugins), **Sandbox** (Copy from
branch, History kept) and **Rules** (A new rule starts, Row height, Ask before switching off, Read a spoken rule back,
Rule numbers count the rules of).

## Files

One place for photos, videos and files (amberx-files@1), for every app and plugin. A file is a record in Postgres,
in its owner's own schema (name, type, size, checksum, who, when, folder, tags), and its bytes on a storage volume
behind the file service (`services/amberx-files`, container `devconsole-files`, internal network only). This
container still has no volume: pieces and files pass through it as streams.

- **Walled off.** An app's files are `apps/<id>`'s, each plugin's are `plugins/<id>`'s. A plugin is handed its own
  (`ctx.files`) and cannot name another owner. Every request to the service carries an access signed for one owner,
  one file and one use; the service works out where the bytes are from that access and refuses anything else (403).
  Sharing is a grant for one file to one owner (`grant` / `shared` / `revoke`).
- **Every user's files are their own.** A file belongs to a user as well as to an app or plugin. Its record carries
  the user id and Postgres shows it to nobody else (amberx-db@1), so getting, listing, deleting, previews and links
  find only the asking user's files. Every access names the user it was made for; the service keeps each user's
  bytes in a place of their own that it works out from the access, and the host hands a link only to the user it
  was made for. Somebody else's link, another user's file id and a guessed one all get the answer a link that ran
  out gets. The room each user takes is counted (`files.mine()`, `admin.users()`, and `users` in the answer of
  `amberx.files.usage`), ready for the limits.
- **Big files.** An upload goes up in 4 MB pieces (`amberx.files.upload.begin` answers where; `PUT
  /api/files/<access>?offset=N`). A piece that did not arrive is asked about (`amberx.files.upload.resume` says how
  much is there) and the upload carries on. A file is read whole or in parts (`Range`), so a video plays without
  being fetched whole.
- **Types.** What a file is comes from its content. A file that says it is a photo, a video, sound or a PDF and is
  not is refused. Only pictures, video and sound go out as what they are; everything else is a download, always
  with `nosniff` and a sandbox, so nothing uploaded runs or shows as a page.
- **Small versions.** A photo gets a 320 px and a 1600 px version, a video two stills; made once, kept. The original
  is never changed.
- **Room.** An app and its plugins share a limit (10 GB until set), the server keeps room free (20 GB until set) and
  an upload that would break either is refused with the reason. A warning is told once when an app or the whole
  store passes the level set (80 % until set).
- **Trash.** A deleted file stays 30 days, then goes. Uninstalling an app takes its files with it: the records are
  in the uninstall's backup, the bytes are set aside for the same 14 days and come back with a restore.
- **Files nobody refers to** (bytes with no record) are listed and never removed by themselves.
- **Backups.** Every night the records and the files are backed up together (`deploy/amberx-files-backup.sh`).

The **Files** section is in every app's settings: how much the app uses of its limit, Upload, the limit, the biggest
files, the trash, the warning level; from the Developer level the server's room, the room kept free, the warnings
and the files nobody refers to.

| Say | Command |
| --- | --- |
| "how much space do files use" | `amberx.files.usage` |
| "show the files of notes" / "show the trash" | `amberx.files.list` / `amberx.files.trash` |
| "delete the file <name>" / "restore the file <name>" | `amberx.files.delete` / `amberx.files.restore` |
| "empty the trash", then "confirm empty the trash" | `amberx.files.trash.empty` |
| "set the file limit to 5 gigabytes for notes" | `amberx.files.limit` |
| "warn me about files at 90 percent" | `amberx.files.warn` |
| "keep 30 gigabytes free" | `amberx.files.reserve` |
| "which files does nobody refer to" | `amberx.files.orphans` |
| "show the file warnings" | `amberx.files.warnings` |

By REST and MCP the same commands, and also `amberx.files.get`, `.link` (a link that runs out: 5 minutes unless
said, 7 days at most), `.upload.begin` / `.upload.resume` / `.upload.finish`, `.update`, `.purge`, `.share` /
`.unshare` / `.shares`, `.orphans.remove`, `.warnings.clear`, `.sweep`.

Not moved here: the old console's files, the gallery and Media Drop (a build of its own).

## Edit mode

Flip it on (the dock's **Edit** button, or say "edit mode"), tap any piece of an open app's screen and change it right
there (amberx-edit@1, `framework/core/amberx-edit.ts`). The change shows at once; nothing is built or deployed.

| Tap | What can be changed |
| --- | --- |
| a menu of the menu bar | move it left or right, rename it, hide it |
| an item of a menu (its menu opens when it is picked) | move it up or down, rename it, hide it |
| a section of the nav | make it collapse, move it up or down, rename it |
| an entry of the nav | move it up or down, rename it, hide it |
| the screen (the layout) | the navigation on the left, the right or the top; show or hide the menu bar |
| a section of the settings screen | make it collapse |

What can be tapped is outlined; the piece picked is tinted and the **edit bar** under the window's title names it and
holds a button per change that works on it, and only those. A hidden piece cannot be tapped, so the bar lists a
**Show** for each. **Put it back** returns one piece to how the app shipped it, **Reset every edit** (pressed twice)
the whole app, **Done** leaves edit mode. While edit mode is on a tap on a piece picks it instead of running it; the
window's own buttons and the dock work as always. A section made to collapse stays folded when edit mode is off: a
press on its name (or **Show**) opens it until the page is loaded again.

**Saved as asset changes.** Each change is an asset@1 document of the framework's own types, kept in the app's part
of the store on axHub (one row in Postgres, `assets.json` under `apps/<app id>`) and nowhere else:

| Asset | Holds |
| --- | --- |
| `layout` `default-<app>-layout` | where the nav sits, whether the menu bar shows |
| `app-menu` `default-<app>-appmenu` | the order, names and hidden parts of the app's menus |
| `nav-menu` `default-<app>-nav` | the order, names, collapsed sections and hidden entries of its nav |
| `container` `default-<app>-settings-<section>` | a section that collapses |

Only what was changed is in them, so an item an app gains later still shows. Every asset passes the framework's
validator before it is saved. A piece put back has no asset, an app with no edit has no row, and uninstalling the app
removes its row. Nothing changes while edit mode is off.

| Say | Command | On the page |
| --- | --- | --- |
| "edit mode" / "edit mode off" | `amberx.edit.on` / `amberx.edit.off` | the dock's Edit, the bar's Done |
| "edit the tools section" | `amberx.edit.pick` | a tap on a piece |
| "what can i edit" | `amberx.edit.pieces` | (the pieces, and the asset changes saved) |
| "collapse it" / "collapse the tools section" / "expand it" | `amberx.edit.collapse` / `amberx.edit.expand` | Collapse / Expand |
| "move it up" / "move the window menu left" / "move it down" | `amberx.edit.earlier` / `amberx.edit.later` | Move up, left / Move down, right |
| "rename it to reports" / "rename tools to utilities" | `amberx.edit.rename` | the name field and Rename |
| "hide it" / "hide the share menu" / "show the share menu" | `amberx.edit.hide` / `amberx.edit.show` | Hide / Show |
| "put the navigation on the right" | `amberx.edit.nav` | Navigation left / right / top |
| "hide the menu bar" / "show the menu bar" | `amberx.edit.menubar` | Hide / Show the menu bar |
| "put it back" | `amberx.edit.reset` | Put it back |
| "reset the edits", then "confirm reset the edits" | `amberx.edit.reset-all` | Reset every edit (press twice) |
| "what changed" / "list the changes" | `amberx.edit.changes` | (the change log, latest first) |

A command that names no app means the app on top; one that names no piece means the piece picked. On a phone the nav
is a strip above the screen whatever the layout says (the stylesheet's own rule for a narrow screen).

Every tweak is logged as its own change (`amberx-edit-change@1`): one row per tweak in the app's `changes` table in
Postgres on axHub (`apps/<app id>`, `tables/changes/<id>.json`) saying what changed (the piece, the change, how it was
and how it is), on which screen (the app's own or its settings) and when. A press that changes nothing logs nothing; a
reset of every edit is logged too and keeps the log; uninstalling the app removes it. `amberx.edit.changes` reads it
(`limit`, 50 unless asked, 500 at most). The page draws the log as the selection matrix below.

### The selection matrix: land just the tweaks you check

**Changes** on the edit bar (or "selection matrix") lists every logged tweak of the app, latest first, each with a
checkbox (amberx-edit-landing@1, `framework/core/amberx-edit-land.ts`). Check any combination and press **Land N
changes**: only the checked tweaks are landed. They are made again, in the order they were made, on the app as it
ships, so nothing of an unchecked tweak comes along (rename a section and collapse it, land only the rename, and it
ships renamed and open).

| Say | Command | On the page |
| --- | --- | --- |
| "selection matrix" / "changes to land" | `amberx.edit.matrix` | Changes on the edit bar |
| "check number 2" / "check renamed tools" / "check all" | `amberx.edit.check` | a row's checkbox, Check all |
| "uncheck number 2" / "uncheck all" | `amberx.edit.uncheck` | a row's checkbox, Uncheck all |
| "land them" / "land the checked changes" | `amberx.edit.land` | Land N changes |
| "did it land" / "landings" | `amberx.edit.landings` | (each row's chip: Logged, Asked to land, On a branch, In CI #n, Landed #n) |
| "cancel the landing" | `amberx.edit.land-cancel` | Cancel the landing (until the VPS starts it) |
| "close the matrix" | `amberx.edit.matrix-close` | Close, or Changes again |

How a pick lands, and why nothing merges without CI:

1. **Land** writes one row in the app's `landings` table in Postgres on axHub (`apps/<app id>`,
   `tables/landings/<id>.json`): the picked tweaks and the files they come to. The files are asset@1 documents under
   `apps/devconsole/assets/<type>/<id>.json` (`layout`, `app-menu`, `nav-menu`, `container`), each with what main
   holds now and what it will hold. The console writes no file, runs no git and merges nothing.
2. Every 5 minutes the VPS's landing tick (`deploy/devconsole-land.mjs --tick`, installed by `install-devconsole.sh`
   as `/etc/cron.d/devconsole-land`) takes the oldest landing asked in either Dev Console (live or sandbox), checks
   it again (only those paths, only this app's assets, written exactly as a landing writes them), makes branch
   `land/<app>-<id>` from a fresh main in its own clone and opens a pull request. If main no longer holds what the
   console thought, it stops: update that console and pick again.
3. CI runs on the pull request like on any other. Its `amberx-edit-land` check validates every landed asset in the
   repo with the framework's validator, and `devconsole-host` runs the host with them. The merge queue merges it only
   when CI passed. The tick never merges; it writes back `ci` with the pull request, then `merged` with the commit or
   `failed` with why.
4. The next image carries the landed assets (`/app/landed`), and they are how the app ships: every later edit is made
   on top of them, **Put it back** returns to them, and an edit can still change them (a section that ships collapsed
   can be opened again; the navigation that ships on the right can be put on the left).

A skin picked in the skin preview is a tweak too: the matrix of every app lists each pick (screen "Desktop") among
the app's own tweaks. Only the latest pick has a checkbox (an earlier one was replaced; going back to the default has
nothing to land). Landed, it is one more file of the landing: `assets/skin/default-<app id>-skin.json`, the picked
preset whole plus the pick (skin and side). When the image that ships it starts, that console (the live one too)
takes the pick on as its skin, once; the console the pick was made on does not take it on again. A pick that is
landed or on its way from one app's matrix cannot be landed again from another's.

**Send it live** is the one switch on the matrix (`amberx.edit.send-live`; say "send it live"). It sends the checked
tweaks to the live app; with nothing checked it sends them all, and unchecking one from there leaves all the others
checked. Flipping it is Brett's approval of exactly those tweaks: the landing carries `send.live`, the gate does not
ask him again (it does if the code has to change to merge), CI starts on the flip, and nothing merges until it is
green. The line under the title says where the send is: **Sent**, **Testing**, **Live**, or **Failed** and why.
**Take it back** (`amberx.edit.send-back`; say "take it back") takes the last send back: before the VPS started it
the landing is cancelled, while it is testing the VPS closes its pull request, and once it is live a landing that
puts every file back as it was is sent the same way. With no tweak to send, "send it live" passes to the build
showing in the sandbox (`sandbox.approve`). **Land** is still there for the checked tweaks without his approval
attached: its pull request is shown in the sandbox and asked like any build.

A reset has nothing of its own to land and has no checkbox. A tweak in a landing that is on its way or merged cannot
be picked again; one whose landing failed or was cancelled can. One landing of an app at a time. Which boxes are
checked is the running shell's, like the piece picked; uninstalling the app removes its landings.

After tweaks go live, the console they were picked on (the sandbox included) drops its own copy of them by itself.
On every start, and when an app says what is on its screen, each app is checked: once the landed tweaks its image
ships are exactly what main held after one of this console's merged landings, whatever of its own edits reads the same
as the app now ships is dropped (`edit.settle`, `landedLive`). Only that: a tweak not sent yet stays as it was, the
change log keeps every row, and a branch shown in the sandbox (a landing still in CI, a build that predates it) is no
proof, so nothing is dropped while it shows. The sandbox's database is kept when it is rebuilt to show another build,
so tweaks not sent survive every rebuild (`deploy/sandbox-tweaks-survive.test.mjs` proves it).

A piece a landing hid ships hidden but is still a piece: edit mode lists a **Show** for it like any hidden piece, and
showing it is an edit of its own (hiding it again, or **Put it back**, leaves no edit). A name or collapse it gave is
the shipped one in the same way.

Known gap: the landing tick needs GitHub through the token broker on the VPS; without it a landing ends `failed` with
why.

Not in this step: dragging a piece (a move is one place at a time), moving an item into another menu, editing the
desktop's own tiles and dock (they have their own commands above), and the edited menu in what "<app> menu" and
"<app> navigation" answer by voice (they still say the menu as shipped; the screen shows the edited one).

## The look

The shell starts on one skin, the starter (`amberx-starter`): plain, made of axHub's default theme (the Hub style theme
and the Hub Night colours, the two assets every app inherits from axHub) with paper greys for the light scheme. The
host compiles it with the framework's engines (theme, scale, layout, components) into `/look.css`; the page sets no
colour, size or font of its own. It follows the device's light / dark setting. Icons are the glyphs of the skin's
icon pack (icon-pack@1), handed to the page with the look; the dock is drawn with the skin's toolbar style, and an
app's menu bar and nav with its app-menu, nav-menu and nav-style (the engines' own where the skin picks none).

axHub says which skin is in force: the host reads the appearance@1 document from the shell's part of the store
(`appearance.json`, a row in Postgres). Its hub-wide skin wins, then its default skin; with no document, or a skin
this image does not ship, the starter is drawn. A colour theme picked inside the skin pins that scheme.

## Skins

Ten preset skins ship with the framework (`framework/assets/skin/`), each a whole look with a light and a dark colour
theme. They are the skins the Appearance box at the top of the desktop's Settings offers, the ones an app opened on
its own offers in its Appearance settings (`PRESET_SKINS`), and the ones the skin preview tries on. No two share a colour theme or a style theme.

| Skin | Light / dark | Style | In a line |
| --- | --- | --- | --- |
| Harbor | Harbor / Deep Ocean | Enterprise | crisp business blue |
| Meadow | Meadow / Forest Night | Humanist | calm reading green, serif headings, roomy lines |
| Sandstone | Sandstone / Amber Ember | Executive | warm, soft and generous |
| Rosewood | Rosewood Light / Crimson Dusk | Soft Studio | friendly rose, rounded controls |
| Arctic | Arctic Daylight / Aurora Night | Glass Pro | frosted glass, floating shadows |
| Daybreak | Fresh Light / Fresh Dark | Fresh | flat and quick, pill tabs |
| Sage | Sage Paper / Graphite Mint | Swiss | hard edges, outlines, tight rows |
| Coral | Coral Studio / Nebula | Soft Touch | big rounded touch targets |
| Terminal | Linen Slate / Graphite Lime | Sharp Terminal | square, mono, dense |
| Neon | Glacier / Neon Tide | Geometric | pill shapes, glowing edges, chip tabs |

**The skin preview** (amberx-skin-preview@1, `framework/core/amberx-skins.ts`): the dock's **Skins** button, or say
"skins". While it is open the whole page wears the skin being tried on, as it ships: the desktop, the dock and every
window that follows axHub. The preview itself is drawn on the desktop (the windows are put away) and shows every kind
of element on one screen, the same specimens under every skin: text, buttons, fields, a table, collapsible rows,
menus, tabs, a dialog, a toolbar and cards. **Device / Light / Dark** shows either side of the skin from any device.
Closing it puts back the look in force. Nothing is saved by looking.

**Use <skin>** picks the skin tried on: it becomes the shell-wide skin in axHub's appearance@1 document (one row in
Postgres, the shell's part of the store, `appearance.json`), so the desktop and everything on it wear it.
**Back to the default** takes the pick away. No app wears a different one on the desktop; an app opened on its own
wears the one picked in its own settings.

What is picked is what is on screen: the skin on the side it is shown in. Picked under **Light** or **Dark** it stays
on that side after the preview is closed (that side's colour theme is saved inside the pick); under **Device** it
follows the device. The preview opens on the side the shell is wearing. A skin that was only tried on is not kept:
closing the preview puts back the look in force. So **Use <skin>** is drawn twice: in the bar, and beside **Back to
desktop** in the corner, where it stays on screen however far the preview is scrolled and at phone width (the bar is
wider than a phone and scrolls sideways).

Every pick is logged as its own row (`amberx-skin-pick@1`, the shell's `skin-picks` table in Postgres on axHub, the
last 200). The selection matrix lists the picks with the other tweaks and lands the checked one (see above). A Dev
Console whose image ships a landed pick wears it from its first start, once: a skin picked there afterwards stays.

| Say | Command | On the page |
| --- | --- | --- |
| "skins" / "skin preview" | `amberx.skins.open` | the dock's Skins |
| "close the skin preview" | `amberx.skins.close` | Close, the dock's Skins again |
| "preview the terminal skin" | `amberx.skins.show` | a skin's card |
| "next skin" / "previous skin" | `amberx.skins.next` / `amberx.skins.previous` | Next / Previous |
| "preview in dark" / "preview in light" / "preview in device" | `amberx.skins.scheme` | Device / Light / Dark |
| "use this skin" / "use the coral skin" | `amberx.skins.use` | Use <skin> |
| "back to the default skin" | `amberx.skins.reset` | Back to the default |
| "list the skins" | `amberx.skins.list` | (the ten, the one tried on, the one in force) |
| "sample tab settings" | `amberx.skins.tab` | a sample tab |
| "sample row network" | `amberx.skins.row` | a collapsible row's Expand / Collapse |
| "open the view sample menu" / "close the sample menu" | `amberx.skins.menu` | a sample menu |
| "open the sample dialog" / "close the sample dialog" | `amberx.skins.dialog` | Open it as a dialog / Close |
| "press the sample button" | `amberx.skins.press` | any specimen button (it says what was pressed; nothing changes) |

Which skin is tried on, which side, and which specimen is open is the running shell's, like its windows: everyone
looking at this Dev Console sees the same preview, and a restart starts with it closed.

Known gaps: an app that wears its own preset inside a window still gets the page's button, card, tab and dialog
*variants* where two skins disagree (the stylesheet keys those off the nearest and the root attribute alike); its
colours, type, spacing and corners are its own. The status chips' tones are the framework's and read plain in every
skin today. The specimen fields can be typed in, and keep nothing.

## Who gets in

Somebody signed in on axHub, and what they get depends on who the hub says they are (amberx-accounts@1,
`framework/core/amberx-accounts.ts`). Traefik asks the hub before every request (the sign-in wall); the host checks
the hub's signature on the answer again itself and keeps no password, token or session of its own. Accounts are
axHub's and only axHub's: they are made, disabled and deleted there by its admin (invite only; there is no sign-up
here and no second set of accounts).

| Who | What the hub says | What they get |
| --- | --- | --- |
| The owner | a hub admin (Brett) | the console: every screen, command, file and setting. Approvals, vetoes, VPS commands, GitHub, Hostinger and server settings are his alone. |
| A user | any other hub account | while AmberX is closed to users (the default): one plain page, "AmberX is not ready for your account yet", drawn with the framework's stylesheet and the starter look. Every other path, every command (sent or spoken) and every file answers 403 `not_ready`. Nothing of the owner's is read for that answer. Once Brett opens it: a desktop of their own (below). |
| Signed out | nothing | 401 (a browser is sent to the hub to sign in) |

Who it is comes from the hub's signed headers on every request and from nothing else: a name, a role or an id in a
body, a query or any other header is never read. The MCP door takes only axHub's own token and names no user.

What a person owns here is never kept under their username but under an account id made here (a row in the shell's
`accounts` table on axHub, made the first time the hub names them). Today the hub's wall sends the username only, so a
username deleted on the hub and made again would look the same from here: when you delete an account on axHub, close
it here too ("close the account of <name>", then "confirm close the account of <name>"; `amberx.accounts.close`).
A closed account's id is never given out again, so that username starts empty. "Who has an account"
(`amberx.accounts.list`) lists them. Once axHub signs its own user id (`X-Auth-Uid`, signature form `v2`; the host
already takes it) this happens by itself: a username that comes back under another hub id gets a new account and the
old one is closed.

The sandbox stays hub admins only (`AXF_WALL_USERS=off`): nothing unmerged is ever shown to a user.

`npx -y tsx apps/devconsole/server/accounts.test.ts` holds all of this.

### The Users screen

(amberx-people@1, `framework/core/amberx-people.ts`; the screen is the plugin `plugins/users/`, see its README.)
Brett's hands on every account, each a command (`amberx.people.*` in his shell only, `users.*` on the screen):
add a person (axHub makes the account with a temporary password, shown once and kept nowhere), reset a password,
sign out everywhere, pause (the account gets the "paused" page and nothing else, here at once and on axHub when his
own hub sign-in came with the request; everything it has is kept), the room its files may take, an app put on its
desktop, a look at its desktop as it sees it (`/?as=<pass>`: read only, marked, written down, over in half an hour),
a copy of what it saved, and remove (asked first; the hub's account first, and if the hub refuses nothing here is
touched). What needs axHub is called with the hub session of his own request (`server/hub-users.ts`); no hub
password or token is kept. `npx -y tsx apps/devconsole/plugins/users/users.test.ts` holds all of this.

### Each user's own desktop

(amberx-users@1, `framework/core/amberx-users.ts`, wired in `server/user-desks.ts`.) Closed until Brett opens it:
"open amberx to users" (`amberx.users.open`), or the **Open to users** switch in the Dev Console's settings
(section **Users**). "close amberx to users" puts the "not ready" page back; every desktop is kept as it was.

While it is open every user account gets a desktop of its own, and only of its own:

- **Its own shell.** Each account has a shell of its own (made on its first request, let go of after 30 minutes idle
  or past 200 held): its windows, dock, tiles, the page showing in a window, an open settings screen or skin preview
  are that account's alone.
- **Its own rows.** What it saves is kept in Postgres under its account id (amberx-db@1 version 4): the installed
  apps, the arrangement, the pins, the skin and side it picked, every app's settings. Installing or removing an app
  changes that account's desktop and nobody else's, Brett's included, and removing one removes that account's data of
  it only.
- **A clean start.** A new account starts with no app but the **starter set** Brett chose (eight at most; "add notes
  to the starter set", `amberx.users.starter.add`; "take notes out of the starter set"). A later change to the starter
  set only changes what new accounts start with.
- **What it builds is its own.** An app a user installs from a manifest of their own shows on their desktop only.
  "what apps have users built" (`amberx.users.apps`) lists them; "share my diary with everyone" (`amberx.users.share`,
  with `{ "user": "…" }` when two users built one by that name) offers it to every user; "stop sharing my diary" stops
  that (who installed it keeps it).
- **Never Brett's tools.** An app is the owner's unless its manifest says `"audience": "everyone"` (amberx-app@1). The
  Dev Console and its plugins (Build Studio, Sandbox), Rules, the Pipeline, Phone Connect, the shell's own owner
  commands (accounts, rules, users, edit mode, the selection matrix, which host this is, the file store's
  housekeeping) are never in a user's shell and never offered to one. A user who names one anyway, by command, by a
  phrase, by app, by address or with a manifest that takes its id, is answered 403 `not_allowed` before anything runs.
  The starter set and sharing refuse them too.

The desktop, its windows and dock, the settings screens and the skins are the same page and the same framework
assets and tokens as Brett's, in light and dark, on a phone and a computer. An empty desktop says what to do next.

Not yet for users: plugins that stand on their own (no app) are Brett's until their manifest can say who they are
for; the Files section of an app's settings (it holds the server's housekeeping) waits for the limits step, though a
user's files are already their own.

`npx -y tsx apps/devconsole/server/users-desktop.test.ts` holds all of this.

### Who may use what, and the proof

Every route and every command says who may use it (amberx-access@1, `framework/core/amberx-access.ts`):

- `ROUTES` lists every path the host, the file relay and the file service answer, with who it is for (anyone, axHub,
  the internal network, everyone on their own things, the owner). The host and the relay look a path up there
  before they answer: a path that is not listed is "nothing here", for the owner too. **A new route goes in the
  table first.**
- A command of the shell (`amberx.*`) says it by its family in `SHELL_COMMANDS` (or by its own id where it differs
  from its family). A family that is not listed is the owner's: the host refuses it to a user, and the check fails.
- A command of an app or a plugin is for whoever the app is for: `audience` in the app's manifest; a plugin that
  stands on its own says `"audience": "owner"` or `"everyone"` in its `plugin.json`.

A user has the files of their own (the `amberx.files.*` commands that say everyone, and a Files section in every
app's settings on their desktop), only for apps on their own desktop; the store's housekeeping is the owner's.

The proof (`server/walls-proof.test.ts`, CI check `amberx-walls-proof`) runs two test users and the owner against
the real console process, a real Postgres 16 and the real file service (`server/walls-stage.ts`), and fails when a
user gets anything of another's or the owner's by REST, voice, a link, a claim to be somebody else, axHub's door, a
live connection or the file service itself, or when a route or a command does not say who may use it:

```bash
npx -y tsx framework/core/amberx-access.test.ts
npx -y tsx apps/devconsole/server/walls-proof.test.ts      # needs docker (a throwaway Postgres 16) or AMBERX_WALLS_PG
npx -y tsx deploy/devconsole-walls.drill.ts --shots <dir>  # the live run: a real browser behind a scratch copy of axHub (VPS only)
npx -y tsx deploy/devconsole-desktop.drill.ts --shots <dir>  # the desktop clicked through in a real browser: phone, laptop, very wide; light and dark; tap, hold, voice; the owner and a second user (VPS only: docker + a Playwright package)
```

Report: `_claude/builds/reports/walls-proof.md`.

## Where things are stored

In Postgres, and nowhere else: database `amberx` (its own login role) in the data container's Postgres, set up by
`framework/core/amberx-db-schema.sql` (amberx-db@1). Every app, every plugin and the shell has a schema of its own
(`apps/notes` is `ax_apps$notes`, `plugins/notes` is `ax_plugins$notes`) with a role of its own, and Postgres itself
holds the wall: the login can do nothing in a schema, every call runs as the schema's role for that call only, and
one owner's SQL asked for another's data is refused. Schemas and roles are made by functions that belong to the
installer role; the installer runs the set-up as the Postgres admin on every install. An app and its plugins share
data only through what the owner offers (`db.offer`, `db.shared`), checked and logged. Uninstalling removes the
schema and the role after a backup kept 14 days. The VPS's own tooling (a Postgres admin) still reads every owner's
rows through `amberx_rows`, `amberx_settings` and `amberx_docs`, now views over the schemas. Report:
`_claude/builds/reports/db-walls.md`.

Inside every schema every user is walled off from every other user, by Postgres too (version 4 of the set-up). It
is one store for everyone: every row of every table carries `user_id` (an account id, never a name; `console` for
what belongs to the console itself and the owner), row level security is on and forced on every table with the one
rule that a row is its user's, and the user id is first in every key and index. The host says who is asking for
every statement from the hub's signed answer (`main.ts`: `user: () => userIdOf(asking.getStore())`); a statement
that names nobody reads and saves nothing. Uninstalling for one user removes and backs up that user's rows only.
The views the VPS's tooling reads show the console's rows only. A checkout from before this gets the version before
back from the installer (`amberx_admin.unuser()`). Report: `_claude/builds/reports/db-users.md`.

**Everything on the console belongs to the owner's own account** (amberx-db@1 version 5). The rows saved before
there were accounts carried the id `console`. The installer hands them to the owner account once per database
(`deploy/devconsole-own.mjs`): a backup of the whole database, the hand-over tried on a copy of that backup in a
Postgres of its own (count and contents of every table before and after, a second run, the way back), and then,
while the container is stopped for the swap, a last backup and the hand-over itself: one transaction in which
Postgres gives every such row the owner account's id and compares every table before and after
(`amberx_admin.own()`). Only the user id changes. From then on Postgres reads `console` as that account, so the
console's own work, the pipeline's tools and Brett's sign-in carry on with the same rows, and code above the database
layer still says `console` (`userIdOf`, `db.for(DB_CONSOLE_USER)`). The owner account is the account of the hub admin
who has signed in (the first admin to sign in is given it when nobody had); it cannot be closed and is never a user's.
Run again it changes nothing. The way back: `node deploy/devconsole-own.mjs back --to live` (`amberx_admin.disown()`);
an older checkout gets it from the installer by itself. `node deploy/devconsole-own.mjs check --to live` says whose
the database is. Report: `_claude/builds/reports/owner-account-move.md`.

The container has no volume and a read-only file system. The
database address and the wall secret are in a root-only env file on the VPS (`/etc/devconsole/env`), never in the
repo or the image.

The one thing that is not a row: the bytes of photos, videos and files (see Files). Their records are rows like
everything else; the bytes are on the file service's own folder on the server (`/var/lib/devconsole-files`), never
in this container. The secret the two share is in the same root-only env files.

## Run

```bash
npx -y tsx apps/devconsole/server/host.test.ts        # the host: who gets in, what it answers, the page and the look, nothing stored
npx -y tsx apps/devconsole/server/db-walls.test.ts    # the database walls against a real Postgres 16 (docker, or AMBERX_WALLS_PG; needs `npm ci` here)
npx -y tsx apps/devconsole/server/db-users.test.ts    # every user walled off from every other, against the same real Postgres 16
npx -y tsx apps/devconsole/server/db-own.test.ts      # everything handed to the owner's own account, nothing lost, and the way back (same real Postgres 16)
node deploy/devconsole-own.test.mjs                   # the VPS's tool for it: backup, rehearsal on a copy, the hand-over, the way back (docker)
npx -y tsx framework/core/amberx-apps.test.ts         # app registration: a manifest in, everything of it out again
npx -y tsx framework/core/amberx-edit.test.ts         # edit mode: pick a piece, change it, saved as asset changes on axHub
npx -y tsx framework/core/amberx-skins.test.ts        # the ten preset skins, and the preview that tries them on
npx -y tsx framework/core/amberx-edit-land.test.ts    # the selection matrix: check tweaks, land just those; every landed asset in the repo is valid
node deploy/devconsole-land.test.mjs                  # the landing tick against a stand-in origin: a branch and a pull request, never a merge
node deploy/sandbox-gate.test.mjs                     # the sandbox gate: every build asked and parked, only the approved commit merges, only a signed answer is recorded
bash deploy/dryrun/devconsole.sh                      # the installer against fakes; changes nothing
sudo bash deploy/install-devconsole.sh --check        # on the VPS: read-only checks
sudo bash deploy/install-devconsole.sh                # on the VPS: build, (re)start, log the deploy
```

DNS: A record `devconsole` → the VPS (see the installer's header).
