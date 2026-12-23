# AmberX Dev Console (devconsole.amberxai.com)

The AmberX shell (`framework/core/amberx-shell.ts`: every framework engine, the plugin loader and contract, the
AmberX desktop) running in its own container. It is not the old console (`apps/console-web`, container
`axf-console`, console.amberxai.com): the two share no container, image, router, volume or database, and nothing
here changes the old one.

| Part | Where |
| --- | --- |
| Host (HTTP in front of the shell, amberx-host@1) | `server/host.ts` |
| Process (Postgres pool, the shell, one port) | `server/main.ts` |
| Image | `Dockerfile` (context: the repo root), `Dockerfile.dockerignore` |
| Installer (container, routing, wall, database) | `deploy/install-devconsole.sh` |
| Tests | `server/host.test.ts`, `deploy/dryrun/devconsole.sh` |
| Speed and size budget (amberx-budget@1) | `framework/core/amberx-budget.ts` (the numbers), `framework/core/amberx-budget.test.ts` (measured in CI) |

## What it answers

There is no page yet: the desktop's mockup goes to UI Review before any screen is built. Until then every answer
is JSON.

- `GET /api/health`: up, and whether the shell has its database
- `GET /` and `GET /api/shell`: the desktop, the skin in force (set on axHub; the starter skin until it names another), the installed apps, every command (id, console-control@1 address,
  spoken phrases) and the engine ids
- `POST /api/shell/run` `{ "command": "…", "args": {…} }`: run a command
- `POST /api/shell/voice` `{ "text": "…" }`: run what was said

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
npx -y tsx apps/devconsole/server/host.test.ts        # the host: who gets in, what it answers, nothing stored
(cd apps/devconsole && npm ci) && npx -y tsx framework/core/amberx-budget.test.ts   # bundle size and load time on a phone against the budget
bash deploy/dryrun/devconsole.sh                      # the installer against fakes; changes nothing
sudo bash deploy/install-devconsole.sh --check        # on the VPS: read-only checks
sudo bash deploy/install-devconsole.sh                # on the VPS: build, (re)start, log the deploy
```

DNS: A record `devconsole` → the VPS (see the installer's header).
