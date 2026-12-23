# AmberX Dev Console (devconsole.amberxai.com)

The AmberX shell (`framework/core/amberx-shell.ts`: every framework engine, the plugin loader and contract, the
AmberX desktop) running in its own container. It is not the old console (`apps/console-web`, container
`axf-console`, console.amberxai.com): the two share no container, image, router, volume or database, and nothing
here changes the old one.

| Part | Where |
| --- | --- |
| Host (HTTP in front of the shell, amberx-host@1) | `server/host.ts` |
| Page (the desktop in a browser) | `index.html`, `main.mjs` |
| What ships in the image and is read at start (the page, `axf.css`, the look's assets) | `server/files.ts` |
| The look (amberx-look@1: the starter skin, light and dark) | `framework/core/amberx-look.ts`, `framework/assets/skin/amberx-starter.json` |
| Process (Postgres pool, the shell, one port) | `server/main.ts` |
| Image | `Dockerfile` (context: the repo root), `Dockerfile.dockerignore` |
| Installer (container, routing, wall, database) | `deploy/install-devconsole.sh` |
| Tests | `server/host.test.ts`, `deploy/dryrun/devconsole.sh` |

## What it answers

- `GET /`: the page. It draws the AmberX desktop from `/api/shell` with the framework's stylesheet classes: an icon
  per installed app, a window per open app and the dock. Every press runs one of the shell's registered commands
  through `/api/shell/run`
- `GET /main.mjs`, `/axf.css`, `/look.css`: the page's script, the framework's base stylesheet and the look's variables
- `GET /api/health`: up, and whether the shell has its database
- `GET /api/shell`: the desktop, its windows and dock (`workspace`), the installed apps, every command (id,
  console-control@1 address, spoken phrases), the engine ids and the look in force
- `POST /api/shell/run` `{ "command": "…", "args": {…} }`: run a command
- `POST /api/shell/voice` `{ "text": "…" }`: run what was said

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

Not here yet: dragging or resizing a window by hand (a window is cascaded, maximized or restored), and an app's own
screen inside its window (the window says what the app answers to until the app ships a page).

## The look

The shell ships one skin, the starter (`amberx-starter`): plain, made of axHub's default theme (the Hub style theme
and the Hub Night colours, the two assets every app inherits from axHub) with paper greys for the light scheme. The
host compiles it with the framework's engines (theme, scale, layout, components) into `/look.css`; the page sets no
colour, size or font of its own. It follows the device's light / dark setting. Icons are the glyphs of the skin's
icon pack (icon-pack@1), handed to the page with the look; the dock is drawn with the skin's toolbar style.

axHub says which skin is in force: the host reads the appearance@1 document from the shell's part of the store
(`appearance.json`, a row in Postgres). Its hub-wide skin wins, then its default skin; with no document, or a skin
this image does not ship, the starter is drawn. A colour theme picked inside the skin pins that scheme.

## Who gets in

Only a hub admin signed in on axHub. Traefik asks the hub before every request (the sign-in wall); the host checks
the hub's signature on the answer again itself and keeps no password, token or session of its own.

## Where things are stored

In Postgres, and nowhere else: database `amberx` (its own role) in the data container's Postgres, the amberx-db@1
tables of `framework/core/amberx-db-schema.sql`. The container has no volume and a read-only file system. The
database address and the wall secret are in a root-only env file on the VPS (`/etc/devconsole/env`), never in the
repo or the image.

## Run

```bash
npx -y tsx apps/devconsole/server/host.test.ts        # the host: who gets in, what it answers, the page and the look, nothing stored
bash deploy/dryrun/devconsole.sh                      # the installer against fakes; changes nothing
sudo bash deploy/install-devconsole.sh --check        # on the VPS: read-only checks
sudo bash deploy/install-devconsole.sh                # on the VPS: build, (re)start, log the deploy
```

DNS: A record `devconsole` → the VPS (see the installer's header).
