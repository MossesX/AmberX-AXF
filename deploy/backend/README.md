# The console's back end in its own container (`axf-backend`)

Piece 1 of splitting the Dev Console in two: the back end in its own container, the console only the screen.
axHub is the central server; this container is where its way in (`/mcp`) and the console's stores will live.

It is **the same image and the same server code** as the console (`apps/devconsole/Dockerfile`), started with
`AXF_ROLE=backend` (`apps/devconsole/server/role.ts`, server-role@1):

| `AXF_ROLE` | What starts |
|---|---|
| unset or `all` | exactly what runs today: the page and the back end together (container `devconsole`) |
| `backend` | every store and its routes (file store, accounts, rules, app registry, settings, skins, screen edits and landing, page error log), axHub's way in at `POST /mcp`, and `GET /healthz`; no page (`/` answers the shell as data) |
| anything else | the process stops at start with the values it takes |

Names other steps rely on (keep them): service and container `axf-backend`, network `axf-data`, `AXF_ROLE=backend`,
health address `/healthz`, axHub's way in `/mcp`, inside port `7310`.

`docker-compose.yml` holds no address, token or secret: every value is read from the environment (the console's own
env file, root only, 0600). It publishes no port and has no Traefik labels (Traefik owns 80/443); it is reachable only
on the `axf-data` network, beside the database.

No data moves. The back end opens the same Postgres database the console uses (`amberx`, or `amberx_sandbox` on the
sandbox) and runs the same safe-on-every-start migration the console runs.

## Start it on the sandbox (first)

```bash
# 0. back up the database first
F=/root/hub/data/amberx-axf/backups/amberx_sandbox-before-axf-backend-$(date -u +%Y%m%dT%H%M%SZ).sql.gz
docker exec axf-data-db pg_dump -U axf -d amberx_sandbox | gzip > "$F" && chmod 600 "$F"

# 1. the sandbox image must have role.ts (built from a checkout that has this change)
docker run --rm devconsole-sandbox:latest grep -c healthz host.mjs     # > 0

# 2. start it, with the sandbox's own env file
AXF_BACKEND_IMAGE=devconsole-sandbox:latest \
  docker compose --env-file /etc/devconsole-sandbox/env -f deploy/backend/docker-compose.yml up -d
docker logs axf-backend | grep 'as backend'
```

## Check it

From any container on `axf-data` (the back end has no published port):

```bash
docker run --rm --network axf-data node:22-bookworm-slim \
  node -e "fetch('http://axf-backend:7310/healthz').then(async (r) => console.log(r.status, await r.text()))"
# 200 {"$axf":"server-role@1","ok":true,"role":"backend","sha":"…"}

docker run --rm --network axf-data node:22-bookworm-slim \
  node -e "fetch('http://axf-backend:7310/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}'}).then(async (r) => console.log(r.status, await r.text()))"
# sandbox (no token): 404 "not connected to axHub as a service"; live: 401 without axHub's token, tools with it
```

`docker inspect -f '{{.State.Health.Status}}' axf-backend` turns `healthy` once `/healthz` answers. Pointing
axHub's `devconsole` service at it is the next piece: `deploy/axhub/README.md` → *The back end*.

## Live (only after the sandbox passed)

Same as above with the live image and env file, after a backup of `amberx`:

```bash
docker exec axf-data-db pg_dump -U axf -d amberx | gzip > /root/hub/data/amberx-axf/backups/amberx-before-axf-backend-$(date -u +%Y%m%dT%H%M%SZ).sql.gz
docker compose --env-file /etc/devconsole/env -f deploy/backend/docker-compose.yml up -d
```

Starting it changes nothing for anybody: the console keeps serving the page and its own back end, and nothing calls
`axf-backend` until axHub (piece 2) or the console (piece 3) is pointed at it.

## Undo

```bash
docker compose -f deploy/backend/docker-compose.yml down
```

and point whatever was moved back at the console (`http://devconsole:7310`; for axHub:
`node deploy/axhub/connect.mjs axf-backend.downstream.json [live --live] --remove`). Every piece is undone that way,
because no data moves: the console still has its database address and every store, so it serves on as before.
