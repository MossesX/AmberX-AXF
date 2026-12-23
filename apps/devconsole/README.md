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

- `GET /`: the page. It draws the AmberX desktop (a tile per installed app) from `/api/shell` with the framework's
  stylesheet classes, and every press runs one of the shell's registered commands through `/api/shell/run`
- `GET /main.mjs`, `/axf.css`, `/look.css`: the page's script, the framework's base stylesheet and the look's variables
- `GET /api/health`: up, and whether the shell has its database
- `GET /api/shell`: the desktop, the installed apps, every command (id, console-control@1 address, spoken phrases),
  the engine ids and the look in force
- `POST /api/shell/run` `{ "command": "…", "args": {…} }`: run a command
- `POST /api/shell/voice` `{ "text": "…" }`: run what was said

## The look

The shell ships one skin, the starter (`amberx-starter`): plain, made of axHub's default theme (the Hub style theme
and the Hub Night colours, the two assets every app inherits from axHub) with paper greys for the light scheme. The
host compiles it with the framework's engines (theme, scale, layout, components) into `/look.css`; the page sets no
colour, size or font of its own. It follows the device's light / dark setting.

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
