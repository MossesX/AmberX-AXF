# X Gallery

Brett's own gallery for his photos and videos, ported from the live app (repo `MossesX/xGallery`, container
`xgallery-app`, SQLite) onto the AmberX framework with its rules, tokens and skins. It is only his gallery: albums,
photos and videos, a full-screen viewer, upload, favorites, posts and comments, public album links. Google Photos is
not part of it.

It comes in two parts:

| Part | Where | What it is |
| --- | --- | --- |
| The gallery | `apps/xgallery/` (this folder) | The whole app at `xgallery.amberxai.com`: a React web app on the framework (`src/`, baked framework in `src/axf/`) and a FastAPI server (`server/`) that keeps every row in axf-data's Postgres and every file in its file store (data-store@1, namespace `xgallery`). One container, no volume. |
| X Gallery on the new desktop | `apps/devconsole/plugins/xgallery/` | A plugin of the new console (amberx-plugin@1): its own icon and its own window on the desktop, listing the photos and videos kept in the plugin's files on axHub, with upload. It does not import this app's code. |

The old console's X Gallery plugin is not part of the port and is left as it is (rule 24).

## Run it

```bash
cd apps/xgallery
npm ci
npm run dev          # web app on :5173; /api is proxied to the server on 127.0.0.1:7290 (XGALLERY_API to change)
npm run build        # typecheck + production build -> dist/

python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
uvicorn server.main:app --port 7290          # needs AXF_DATA_URL, AXF_DATA_TOKEN, XGALLERY_SECRET, XGALLERY_OWNER_PASSWORD_HASH
```

The container: `docker build -f apps/xgallery/Dockerfile -t xgallery:latest .` from the repo root;
`deploy/install-xgallery.sh` builds and runs it behind Coolify's Traefik (see the switch plan below).

## Tests

Nothing here reads or writes anything outside the test process: the server runs on its in-memory store.

```bash
cd apps/xgallery
.venv/bin/python -m pytest -q server/tests                       # the server, incl. server/tests/test_migrate_live.py
export AXF_PLAYWRIGHT=<a playwright-core folder> XGALLERY_TEST_PYTHON=$PWD/.venv/bin/python
npm run build
node tests/viewer-page.test.mjs      # full-screen viewer, phone upright and sideways
node tests/manage-page.test.mjs      # upload, select several, albums
node tests/menus-voice.test.mjs      # app menu, nav menu, context menus, every screen by voice
node tests/public-page.test.mjs      # signed-out visitor, public and private albums
node e2e/shots.mjs --out <dir>       # everything below, with a screenshot of every step
npx -y tsx ../devconsole/plugins/xgallery/xgallery.test.ts     # the new-desktop plugin
npx -y tsx ../devconsole/plugins/xgallery/upload.test.ts
```

`e2e/shots.mjs` walks the gallery in a real browser and exits 1 when a check fails:

- **desktop**: the new desktop (its real host and page on an in-memory stage) with the X Gallery plugin loaded:
  its icon opens it in one window of its own; in every skin of the skins library, light and dark, at computer and
  phone width, the window wears the skin and side the desktop picked, fits the screen, and every word fits its shape.
- **looks**: every screen of the gallery (feed, library, albums, an album, an item, favorites, upload, a share link,
  sign-in) in every skin the app ships (`--skins all` for every skin), light and dark, phone and computer: the skin
  and side asked for are in force, no sideways scroll, every word inside its shape, no control cut off.
- **tests**: the four page tests above, each keeping its pictures in its own folder.

`--only desktop,looks,tests` runs some of them; `--out` is where the pictures go.

## Switching xgallery.amberxai.com over

Nothing in this list has been done yet. Every step that touches the live app, its data or the address waits for
Brett. The old app and its data are never changed: they stay as they are, so going back is always possible.

What is live today (read from the VPS, Dec 30 2026):

- `xgallery-app` (image `xgallery-app:local`, compose project `xgallery` in `/opt/xgallery`,
  `docker-compose.traefik.yml`), on the `coolify` network, restart `unless-stopped`.
- Its data: Docker volume `xgallery_xgallery_data` at `/data`: `gallery.db` with a live `-wal` (the app is writing),
  `media/` (about 551 MB), plus `activity/` and `ai-workspace/`, which the migration does not carry.
- Its Traefik labels: routers `xgallery-http` (redirect) and `xgallery-https`, service `xgallery` (port 3000),
  middleware `xgallery-redirect`.
- `xgallery-panel` at `dev.xgallery.amberxai.com` is a separate container; the switch does not touch it.

**Name clash to fix before the switch.** `deploy/install-xgallery.sh` names its Traefik router `xgallery`, so its
labels define the router `xgallery-http` and the service `xgallery`. The live `xgallery-app` uses those same names.
If both containers are up, Traefik has two conflicting definitions for one router and one service, and the address
can break for both. Until the installer takes another router name (for example `xgallery-axf`; that is a change to
`deploy/install-xgallery.sh`, outside this step), the two containers must never run with their labels at the same
time. The steps below are written for that: the old container is **stopped, not removed**, before the new one
starts, and started again if Brett wants to go back.

### 1. Copy and hash the live data (with Brett)

`server/migrate_live.py` only ever **reads** the live folder. Mount it read only as well. Work in a folder on the hub,
writable by the image's user (uid 10001):

```bash
mkdir -p /root/hub/data/xgallery/migrate && chown 10001 /root/hub/data/xgallery/migrate && chmod 700 /root/hub/data/xgallery/migrate
docker build -f apps/xgallery/Dockerfile -t xgallery:latest .            # from an AmberX-AXF checkout on main
MIG=(docker run --rm -it --network axf-data
  --env-file /root/hub/data/axf-data/conf/env/xgallery.env                # AXF_DATA_URL / AXF_DATA_TOKEN, namespace xgallery
  -v xgallery_xgallery_data:/live:ro -v /root/hub/data/xgallery/migrate:/work
  xgallery:latest python -m server.migrate_live)
"${MIG[@]}" all --live-data /live --work /work --dry-run                 # copy + hash + what an import would do
```

1. **Dry run first** (above): it copies `gallery.db` (and its `-wal`) and every file under `media/` whole into
   `/work/copy`, hashes every file on both sides, and reports what it would import. Nothing is written to the store.
2. **Copy for real while the app is still.** The live app writes all the time (its `-wal` changes), so a copy taken
   while it runs will not match. With Brett's go, stop the live container for the copy only (`docker stop
   xgallery-app`; its data and its container stay), run `"${MIG[@]}" copy --live-data /live --work /work --fresh`, then
   `"${MIG[@]}" hash --live-data /live --work /work`. **Old and new must match, file for file, before anything else
   happens.** One difference names the file and stops the run; copy again. Then `docker start xgallery-app` so the
   gallery is back up while the rest runs. (Anything added to the old app after this copy is not carried: run the copy
   and hash again just before the switch.)
3. `"${MIG[@]}" import --live-data /live --work /work`: checks the hashes again first, then writes albums, items, album
   places, favorites, share links and comments into axf-data. Safe to run again: a row already there is left as it is.
4. `"${MIG[@]}" verify --work /work`: every file read back from the file store and hashed against the copy; counts of
   albums, items, favorites, share links and comments compared, old against new. All must match.
5. `"${MIG[@]}" signin --work /work`: the live app keeps PBKDF2-SHA256 password hashes, which the new server checks as
   they are, so the owner's sign-in comes over without anyone typing a password. The hash goes to
   `/work/owner-password.env` (readable only by its owner); it is never printed.
   - If it cannot be carried (more than one owner account: add `--owner <username>`; a forced password change; an
     unreadable hash), the stage shows a one-time code **on the screen only**, good for 30 minutes. Brett then runs
     `"${MIG[@]}" set-password --work /work --code <code>` himself, at the terminal, and types the new password; it is
     asked without echo and only its hash is written to `owner-password.env`.
   - Never put a password or a hash on a command line, in a chat, a log or a commit.

What is not carried, and said in the report: album PINs (those albums come over private), item links, comments on
albums, likes, members, galleries, themes, and the `activity/` and `ai-workspace/` folders. Share links get new
addresses; each keeps a fingerprint of the old token so old links can be redirected later.

### 2. Show Brett in the sandbox

The build's branch goes to the sandbox (`sandbox.amberxai.com`, rule 23) with the screenshots from
`node e2e/shots.mjs --out <dir>`. He approves or denies there. **No switch before his approval.**

### 3. The switch, through Coolify's Traefik

Coolify's Traefik (`coolify-proxy`) owns ports 80 and 443. Never start another nginx or anything else on those ports;
the new container gets its route from its Traefik labels only, like every app here.

```bash
cd <AmberX-AXF checkout on main>
sudo bash deploy/install-xgallery.sh --check                              # proxy, data store, secrets, DNS; changes nothing
docker stop xgallery-app                                                  # stop, never rm: the container and its volume stay
set -a; . /root/hub/data/xgallery/migrate/owner-password.env; set +a      # the carried hash, never echoed
sudo -E bash deploy/install-xgallery.sh                                   # builds, starts `xgallery`, waits for /api/health
unset XGALLERY_OWNER_PASSWORD_HASH
docker update --restart=no xgallery-app                                   # so a reboot does not bring the old labels back
```

The installer keeps the hash in `/etc/xgallery/env` (root only, 0600) from then on. DNS needs nothing: the A record
`xgallery` already points at the VPS.

### 4. Going back to the old app

The old app is kept whole: container `xgallery-app`, image `xgallery-app:local`, volume `xgallery_xgallery_data` with
its SQLite data, compose files in `/opt/xgallery`. Nothing in the switch changes any of them. To point
xgallery.amberxai.com back at it:

```bash
docker stop xgallery                         # the new app; its data in axf-data stays
rm -f /etc/cron.d/xgallery                   # so the 5-minute update does not start it again
docker update --restart=unless-stopped xgallery-app
docker start xgallery-app                    # its own labels give Traefik the address back within seconds
curl -sI https://xgallery.amberxai.com/ | head -1
```

(Or `cd /opt/xgallery && SITE_DOMAIN=xgallery.amberxai.com docker compose -p xgallery -f docker-compose.traefik.yml up -d`
if the container was ever removed; the volume holds the data.) To go forward again: `docker stop xgallery-app`, then
`sudo bash deploy/install-xgallery.sh`.

### 5. Check the live address after the switch

Tick each one at `https://xgallery.amberxai.com`, on the phone and on the computer:

- [ ] The page loads over https, with a valid certificate, and `http://` redirects to `https://`.
- [ ] `/api/health` answers ok.
- [ ] Sign-in: Brett signs in with his usual password (or the one he set with `set-password`); a wrong password is refused.
- [ ] Photos: Library and Albums show every album and photo the old app had (same counts as the verify report);
      a photo opens full screen, centred and as large as the screen allows, upright and sideways.
- [ ] Videos: a video plays in the viewer and seeks.
- [ ] Upload: a new photo goes into a chosen album and shows at once.
- [ ] Share links: Copy link on a private album gives a `/s/…` link that opens that album in a private window.
- [ ] As a signed-out visitor (private window): a public album's link (`/amberx`, the AmberX album) opens that album
      only: no other albums, no feed, no owner buttons.
- [ ] As a signed-out visitor: a private album's name answers exactly like a name that does not exist, and its photo
      and video files do not open.
- [ ] The old app is stopped, not removed: `docker ps -a --filter name=xgallery-app` lists it; its volume is there.

Any box that stays empty: go back (step 4), then fix.
