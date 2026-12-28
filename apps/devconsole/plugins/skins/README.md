# Skins (the Skin Manager)

A desktop plugin of the Dev Console: its own icon (Skins) and window, in no app's nav, for everybody
(`"audience": "everyone"`), so every user's desktop has it too. Brett, Dec 26 2026 (voice): "we need a skin manager,
so where we can select the skins and stuff." And: "make it a desktop plugin."

It keeps nothing of its own. The skins, each person's pick, favorites, hidden skins and copies, a skin tried on and
what the window shows are the framework's skin library (amberx-skin-library@1, `framework/core/amberx-skin-library.ts`),
run in each person's own shell and saved on axHub (Postgres) under their own id. This folder draws them as a page@1
document (`screen.ts`) and says them back (`index.ts`), through `ctx.run` only.

## What it shows

- Every skin as a card with a live small picture of a desktop drawn from that skin's own tokens (the host's
  `/skins.css`: every skin in the person's list, each side, scoped to its card; never a saved image), its name and its
  line, in groups: Professional, Fun, Shared with everybody (copies the owner offers), Your copies. The one in use is
  marked In use; favorites come first.
- Search; Light, Dark, Follow the device (the side the pictures are drawn in, and the side Use and Try on take).
- A card opens to a bigger look: a window with its title bar, a table with its rows, a menu, a dialog, fields and
  icons, light and dark side by side, with the themes it is made of and what it sets on the desktop.

## What a person can do

| Press | Command | Say |
| --- | --- | --- |
| Use | `amberx.skins.use` | "use the harbor skin" |
| Try on (the desktop and every open window wear it; nothing is saved) | `amberx.skins.try` | "try on the coral skin" |
| Keep / Put it back (closing the window or signing out puts it back too) | `amberx.skins.keep` / `amberx.skins.putback` | "keep it" / "put it back" |
| Favorite | `amberx.skins.favorite` | "favorite the sage skin" |
| Hide it (out of the list and of Appearance) / Show hidden | `amberx.skins.hide` / `amberx.skins.unhide` | "hide the neon skin" / "show hidden skins" |
| Back to the default | `amberx.skins.reset` | "back to the default skin" |
| Make a copy | `amberx.skins.copy` | "copy the harbor skin" |
| Change it: name, main color, corners, spacing, table rows, icon style, wallpaper; reset a part or every part | `amberx.skins.rename`, `amberx.skins.change`, `amberx.skins.change.reset` | "make the main color #0f766e", "set the corners to square" |
| Delete… (asks first; in use, the desktop goes back to the skin it came from) | `amberx.skins.ask`, `amberx.skins.delete` | "delete my … copy", then "confirm delete the skin" |
| (owner) Offer a copy to everybody / New accounts start with it | `amberx.skins.offer` / `amberx.skins.starter` | "offer the … skin to everybody" |
| Open it | `amberx.open` `{ app: "skins" }`, the dock's Skins button, More skins in Appearance and in the desktop's hold menu | "skin manager", "skins" |

The skins that ship are never changed or deleted. Making a skin from nothing is not part of this.

## Settings

Favorites first (Simple), Show each skin's line (Basic), Group the skins (Basic). The page is made by the framework
from `plugin.json`; the gear on the page and "skins settings" open it.

## Removed and put back

Unloading or uninstalling the plugin takes its four commands, its icon and its window. The skin in use stays, the
Skin list in Appearance still offers every skin and copy, and the dock's Skins button opens the older skin preview
again. Put back, it shows the same list: everything it shows lives in the framework and on axHub.

## Tests

`npx -y tsx apps/devconsole/plugins/skins/skins.test.ts` (the plugin: contract, every state of the page, every press a
command, voice, Appearance agreeing, removed and put back) and `npx -y tsx framework/core/amberx-skin-library.test.ts`
(the engine: copies, try on and put back with windows open, two people at once, a copy changed and deleted in use,
what the owner shares). CI: `framework/cli/ci-checks.d/skin-manager.json`.
