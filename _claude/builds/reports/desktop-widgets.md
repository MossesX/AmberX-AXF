# Desktop widgets: a new asset type

Build pv1, plan `p-0ca060be`, step "Desktop widgets: a new asset type" (Fable, headless, Dec 27 2026).
Brett (voice): "We're gonna make widgets for the desktop, right? So there's gonna be a new asset type, right? Desktop
widgets." Rules version: d27-e5782169 (the framework's shipped defaults).

## What changed

- **A new asset type, `desktop-widget`** (desktop-widget@1), in `framework/schemas/asset-types.amberx.json` (the registry of the
  types only the AmberX shell draws, layered on the shared one the way `asset-types.android.json` is), with what every
  type has: its generated schema (`framework/schemas/json/desktop-widget.schema.json`), its own map in the map of
  maps (and the asset every widget is drawn from, `desktop-widget:amberx.widget`, with 20 named parts a skin can
  restyle), its default settings interface (`framework/assets/settings/default-desktop-widget.json`), one validator
  shared by core and the build engine, and its checks. It is not a banner or toolbar widget: the banner's and the
  toolbar's widget types are untouched.
- **The contract** (`framework/core/engines/desktop-widget-rules.mjs`, pure, imports nothing): id, name, icon, whose
  it is (`desktop`, or the app or plugin that ships it), what it shows (`text`, `number`, `state`, `rows`, `buttons`
  that run commands) or the `read` command that answers it, its `sizes` (Small 2x2, Wide 4x2, Tall 2x4, Large 4x4
  cells), its `settings` (switches and choices), who it is `for`, how often it is read again (`refresh`), and whether
  it `starts` on. No code, no look: the framework draws it and it wears the skin through the tokens.
- **The host engine the banner and toolbar share** (`framework/core/engines/widgets.ts`) places them: the desktop
  registers itself as a host that takes desktop widgets only.
- **The running half** (`framework/core/desktop-widgets.ts`): each person's widgets, sizes, places and settings in
  their own row on axHub (`desk-widgets.json`), 17 commands (`amberx.widget.*`, `amberx.widgets.*`) that work by a
  tap, a drag, voice, REST and MCP, the desktop menu's **Widgets** (a switch for each) and a **Widgets** section in
  Desktop settings.
- **On the page** (`apps/devconsole/main.mjs`, `desktop.css`): a layer over the wallpaper and under every window that
  takes no press itself and ends where the dock begins; drag by finger or mouse; a menu on a hold, a right-click, the
  ⋯ button or the menu key (Size, Move to, its own settings, Read it again, Remove). The page lays widgets out with
  the framework's own rules file, served as it is (`/desktop-widget-rules.mjs`).
- **An app or a plugin ships widgets in its manifest** (`widgets`); they go with it when it is removed.
- **No widget is made here**, as asked. Until the tips widget lands (the next step) a desktop has no widget and no
  Widgets item in its menu.

## How it was tested

| What | Where | Result |
|---|---|---|
| The type, the contract, the layout, every command, by voice, a broken widget, a removed app, two people | `npx -y tsx framework/core/desktop-widgets.test.ts` (CI: `desktop-widgets-test`) | 99 passed |
| Real browser, phone 412x915 (touch) and computer 1440x900, light and dark: add, move, size, remove, a broken widget, a removed plugin, two people apart, the screen turning, under a window, keyboard, 44 px presses, AA contrast | `AXF_PLAYWRIGHT=… npx -y tsx apps/devconsole/widgets.clickthrough.test.ts --must-run` | 124 passed |
| The host, the page and the image | `apps/devconsole/server/host.test.ts` | 257 checks passed |
| The page's own script, run on a stand-in page | `node apps/devconsole/page-errors.test.mjs` | 38 checks passed |
| The rules' own checks for this change | `node framework/cli/framework-rules.mjs check` | 25 passed |
| Neighbours: shell, apps, plugin contract, settings pages, desktop settings, tips, access, console assets, asset maps | their own tests | passed |

The browser run uses the real host and page with a test app and a test plugin that ship widgets (the console ships
none yet). It is not in CI: CI has no browser, like the other click-through.

Screens (phone and computer, light and dark): `_claude/builds/reports/desktop-widgets/`.

![As it starts, phone](desktop-widgets/01-as-it-starts-phone-light.jpg)
![As it starts, computer, dark](desktop-widgets/01-as-it-starts-computer-dark.jpg)
![The desktop's menu: Widgets](desktop-widgets/02-desktop-menu-widgets-phone-light.jpg)
![A widget's own menu](desktop-widgets/05-widget-menu-computer-light.jpg)
![Sized](desktop-widgets/06-sized-phone-light.jpg)
![The phone turned](desktop-widgets/07-screen-turned-phone-dark.jpg)
![A widget that could not be read](desktop-widgets/09-a-broken-widget-phone-dark.jpg)
![Removed, with the way back](desktop-widgets/10-removed-computer-dark.jpg)
![The other person's desktop](desktop-widgets/12-the-other-person-phone-light.jpg)
![A plugin removed](desktop-widgets/13-a-plugin-removed-computer-light.jpg)

## How The Brief's cards would use this type (plan p-98490831, left as it is)

The Brief plans cards that are nearly the same thing. They need nothing new: **a card of The Brief is a desktop
widget**.

- The Brief's plugin lists each card in its `plugin.json` under `widgets`: an id, a name, an icon, its sizes, and
  `read: { command: "<the-brief>.<card>" }`. The command answers `{ widget: { text, number, state, rows, buttons } }`,
  so the plugin holds the data and the desktop draws it. A card with a headline and a few lines is `text` + `rows`;
  a count is `number`; "3 need you" is `state` with a tone; "Open the brief" is a button that runs its own command.
- What a person can choose on a card (which sections, how many lines) is the widget's `settings`; they reach the read
  command as `args.settings`, with `args.size`.
- `refresh` is how often a card is read again; `starts: "on"` puts a card on a new desktop; `for: "owner"` keeps a
  card Brett's alone.
- Places, sizes and switches are already each person's own on axHub; removing The Brief removes its cards.
- Inside The Brief's own page the same cards can be drawn from the same data (`widgetContent` makes any answer safe
  to draw), so a card is written once.
- What this type does not do yet, if The Brief needs it: a chart or a picture in a widget (only the five kinds of
  thing are drawn), and more than four buttons or 24 rows. Those would be additions to desktop-widget@1, not a second
  card type.

## For the next step (the tips as the first widget)

- The desktop's own widget is one file: `framework/assets/desktop-widget/tips.json` (`asset@1`, type
  `desktop-widget`), e.g. `{ icon: "star", sizes: ["tall", "wide", "large"], read: { command: "amberx.tips.widget" },
  starts: "on", settings: [...] }`. The host already reads that folder and the image already copies it.
- `amberx.tips.widget` answers `{ widget: { rows: [{ label: <the tip>, icon, command, args, press: "Show me" }],
  buttons: [{ label: "More tips", command: "amberx.tips.more" }] } }`. A row with `press` gets a named button at its end.

## Notes

- **Where the type is listed, and why (second run).** The first run put the type in the shared registry
  (`asset-types.json`). That forces two generated fixtures outside this step's files to change
  (`framework/spec/fixtures/appearance.json` and `roll.json`, which list every shared type), so the run was refused.
  The type now sits in `framework/schemas/asset-types.amberx.json`, and both fixtures, `asset-types.json` and
  `core/types.ts` are exactly as they were. The build engine layers that file on the shared registry (validation and
  the generated schema), `core/validate.ts` reads it for the same checks, and the type's map is defined when the
  shell's assets are registered (`registerConsoleAssets`, `CONSOLE_OWN_MAPS`). What it means: a desktop widget is not
  a slot, is never rolled and is in no appearance document, which is what it should be; a later type only the shell
  draws goes in the same file.
- **The old console is untouched.** A type in `asset-types.amberx.json` is never shared, and
  `framework/cli/shared-assets.mjs` leaves out the default settings interface built for one, so nothing new is baked
  into `apps/console-web` or the other old apps (`shared-assets check` passes).
- **A break the first run left, fixed in the second.** The page's script imports `./desktop-widget-rules.mjs` and
  puts the widgets' layer beside its main part. Run straight from the repo (the page's own test,
  `page-errors.test.mjs`, which the host test runs too) there was no such file and the stand-in page had no frame, so
  the page crashed there and the host test ended without a result (and without failing). There is now
  `apps/devconsole/desktop-widget-rules.mjs` (it only hands on the framework's rules; the host still serves the
  framework's file and the image still copies that one) and the stand-in page has its frame.
- **Android**: the Kotlin twin of the rules is deferred (Android on hold). The type is not in the shared registry the Kotlin kernel
  reads, so the Kotlin conformance lists and fixtures are not touched. `framework/spec/PORTING.md` is outside this step's
  files: the deferred twin is recorded here and in the file headers.
- **Phone Connect**: the new commands are the shell's own and are said through the same voice route as every desktop
  command; nothing of Phone Connect's own needed changing.
- Local Node is 20; `asset-map-e2e.test.mjs` needs Node 22 and was not run here (CI runs it).
