# RunPod app: the browser service

One real Chromium per person, running in a container of its own on the server's internal network. Its picture goes
live to the desktop, and taps, typing and scrolling come back. Claude and Brett use it to drive a website (RunPod's
console first) from the desktop or the phone.

The core: start, stop, sleep, wake, the live picture and the input. The walls: only the sites on a list open, never
the server's own internal addresses, the sign-in kept in an encrypted profile for that person only (with Sign out and
forget), only the console's signed-in owner gets in, and a site asking for a human check hands the window to Brett.

## Files

| File | What it does |
| --- | --- |
| `src/server.ts` | Sessions (one at a time per person), sleep after 10 minutes with nobody watching, the memory and CPU watchdog, the HTTP routes, exit guards, the start sweep |
| `src/browser.ts` | Starting and ending Chromium: one process group per browser, the whole group ended, usage of a group from `/proc`, the sweep for leftovers |
| `src/stream.ts` | The DevTools pipe, the live picture (screencast, JPEG), the input channel and the `allowed()` check on every navigation and request |
| `src/policy.ts` | The site list, the internal addresses and names, the wall proxy every connection goes through, and the human-check reader |
| `src/profile.ts` | The encrypted profile per person: sealing, the vault, the key from axHub's secret store, Sign out and forget |
| `src/auth.ts` | Owner only: the host's secret plus a short-lived pass of the console's owner on every route |
| `page-reader.ts`, `src/actions.ts` | The page as words and what can be pressed, for the Website voice commands (`/page/*`) |
| `fixtures/pages.ts` | Made-up RunPod pages for the tests |
| `src/server.test.ts` | The core's tests (see below) |
| `src/walls.test.ts` | The walls' tests (see below) |
| `test/fake-chromium.mjs` | A stand-in Chromium for the tests: same process groups, same pipe, same shutdown when the pipe closes |
| `Dockerfile`, `package.json` | The container |

## Running it

`deploy/install-devconsole.sh` runs it (step 8 of its header), beside the Dev Console's own container, on every
install and every update. Nothing is started by hand.

- **The container** is `devconsole-browser` (`<NAME>-browser`: the sandbox's is `devconsole-sandbox-browser`), built
  from this folder (`docker build -t devconsole-browser:latest services/runpod-browser`) and run as:

  ```bash
  docker create --name devconsole-browser --restart unless-stopped --network devconsole-browser-out \
    --env-file /etc/devconsole/browser-env \
    --memory 2g --memory-swap 2g --cpus 1.5 --pids-limit 256 \
    --read-only --tmpfs /tmp:rw,size=512m,mode=1777 --shm-size 256m \
    --cap-drop ALL --security-opt no-new-privileges devconsole-browser:latest
  docker network connect devconsole-browser devconsole-browser
  ```

  The limits can be changed with `DEVCONSOLE_BROWSER_MEMORY`, `_CPUS`, `_PIDS`, `_TMP`; `DEVCONSOLE_BROWSER=off`
  leaves the service out (and removes a running one; the Website tab then says the website cannot be reached).
- **Two networks, no port.** `devconsole-browser` is made `--internal`: the Dev Console's container and this one are
  the only ones on it, and nothing on it reaches outside. `devconsole-browser-out` is this container's own way out to
  the sites on its list (nothing else is on it). The wall proxy (`policy.ts`) still refuses every internal address.
  The service publishes no port: the server's proxy (Traefik) owns ports 80 and 443 and never routes to it.
- **One secret**, `AXF_BROWSER_SECRET` (64 hex characters), made once by the installer and kept in two root-only env
  files: `/etc/devconsole/env` (the host's, with `AXF_BROWSER_URL=http://devconsole-browser:7320` and
  `AXF_BROWSER_CALLBACK_PORT=7312`) and `/etc/devconsole/browser-env` (this service's, with
  `AXF_BROWSER_KEY_URL=http://devconsole:7312/browser/key` and `AXF_BROWSER_VAULT_URL=http://devconsole:7312/browser/vault`).
  Never in an argument, a label, the image or a log.
- **Kept current.** The container carries the label `axf.browser.key`: a hash of this folder's tree and the limits.
  The installer's 5-minute `--if-changed` run updates when it differs or the container is not running; an update that
  touches only the shell leaves a current browser running, so Brett's window is not closed by it.
- **Limits inside.** On top of the container's caps, each browser's process group runs at a lower CPU priority (nice
  10) with at most 2 renderers and a 512 MB V8 heap. Every 30 seconds the service measures each group. A group over
  `AXF_BROWSER_MEM_MB` (1536) or over `AXF_BROWSER_CPUS` (1.5 cores, three checks in a row) is ended, and the session
  says why (`over_memory`, `over_cpu`). This is here because the builds' leftover processes got the VPS throttled once.
- **Sandbox.** Chromium's own sandbox needs user namespaces, and the container doesn't give it those. So the image
  sets `AXF_BROWSER_NO_SANDBOX=1`, and the locked-down container is the sandbox: non-root, read-only, all
  capabilities dropped, no new privileges, no published port. Anywhere Chromium's sandbox can run, it is on by
  default (everywhere except as root).
- **The sign-in is kept on axHub, through the host.** `AXF_BROWSER_KEY_URL` hands over the profile key (made once by
  the host, kept as a row in axHub's Postgres, held here in memory only). `AXF_BROWSER_VAULT_URL` keeps the sealed
  profiles, one row per person named by a hash (`GET`/`PUT`/`DELETE`/`HEAD <url>/<id>`, with the shared secret).
  Without either, sign-ins are not kept. Nothing is written in the container. `AXF_BROWSER_OWNER` (optional) is the
  owner's person id.

Other settings (all have defaults): `PORT` (7320), `AXF_CHROMIUM` (/usr/bin/chromium), `AXF_BROWSER_PROFILES`
(/tmp/profiles, the plain copies while a browser runs), `AXF_BROWSER_SITES` (more sites on the list), `AXF_BROWSER_INTERNAL_NAMES` (more internal names to refuse),
`AXF_BROWSER_IDLE_MIN` (10), `AXF_BROWSER_MAX` (2 sessions at once, across all people).

## Reached from the Dev Console (runpod-browser-host@1)

The Dev Console's host (`apps/devconsole/server/host.ts`, `createBrowserRelay` and `createBrowserCallbacks`, wired
in `main.ts`) is the only way to the service. This is what the Website tab and its voice commands use.

**The relay, on the console's own address: `/api/runpod/browser/<route>`.** The page calls it with its hub session
(the same fetch as every other `/api` call; `httpBrowserClient({ base: '/api/runpod/browser', fetch })` and
`httpPageClient({ base: '/api/runpod/browser', fetch })` in the RunPod plugin speak it as they are).

- **Owner only.** Who is asking comes from axHub's signed headers alone, as for every other path. A signed-out caller
  gets `not_signed_in` 401; a user of the console (AmberX open to users or not, paused or not) gets `not_owner` 403
  on every route, the picture included, before anything is sent to the service; the owner looking at somebody's
  desktop (`?as=`) gets `view_only` 403; a `POST` from another site gets `not_allowed` 403. The service checks again
  (the host's secret and an owner pass), so a user can never see or drive the browser even past the host.
- **What the host adds:** `Authorization: Bearer <AXF_BROWSER_SECRET>` and `x-axf-pass`, a pass it signs for the
  owner (person = his account id, role `owner`, 10 minutes). **Who acts** is the page's `x-axf-actor` header: `agent`
  (Claude for him: refused while the site asks for a person, never hands the window back) or anything else = `owner`
  (Brett at the window). It can only narrow what the owner may do, never widen it.
- **What it passes back:** the service's status and JSON as they are (`{ session }`, `{ …, session }` or
  `{ error: { code, message } }`, codes in the table below). The host's own refusals have the same shape:
  `{ $axf: "runpod-browser-host@1", ok: false, error: { code, message } }`. Extra host codes: `not_available` 503
  (this console has no browser service set up: the tab says so and offers the phone's own browser), `unreachable`
  502 (the service did not answer: it comes back by itself, ask again), `not_found` 404 (a route not in the list),
  `invalid` 405 (the wrong method), `too_long` 413 (a body over 16 KB).
- **The live picture** (`GET /api/runpod/browser/session/stream`) goes through unbuffered: every frame as it comes,
  never packed (no `content-encoding`), `x-accel-buffering: no`, no `content-length`. It ends when the pass runs out
  (10 minutes), when the service restarts or its connection is lost; the page then asks again (the viewer's
  `createPictureLink` does, after 1, 2, 4, 8 s, then every 15 s). Closing the page stops the service sending it at once.
- **Every connection is new** (no keep-alive to the service), so the first call after the service restarted works.

| Route (under `/api/runpod/browser`) | Takes | Answers |
| --- | --- | --- |
| `GET /session` | | `{ session }`: `null`, or state (`starting`, `running`, `needs_brett`, `asleep`), address, watching, why it sleeps, `needsBrett`, `profile` (`kept`, `restored`, `why`) |
| `POST /session/start` | `{}` | `{ session }`; a running one comes back, never a second browser |
| `POST /session/stop` | `{}` | `{ stopped: true }`; the sign-in is sealed on axHub |
| `POST /session/forget` | `{}` | Sign out and forget: no session, no sealed copy (ask Brett first on the page) |
| `POST /session/handback` | `{}` | `{ session }`; Brett only (`x-axf-actor` not `agent`) |
| `POST /session/sleep` / `wake` | `{}` | `{ session }` |
| `POST /session/input` | `{kind:"tap",x,y}`, `{kind:"type",text}`, `{kind:"key",key}`, `{kind:"scroll",x,y,dy}`, `{kind:"back"}`, `{kind:"reload"}`, `{kind:"goto",address}` | `{ session }` |
| `GET /session/stream` | | `multipart/x-mixed-replace` JPEG frames (works in an `<img>`); watching wakes a session that sleeps |
| `GET /page/read` | | the page as words and what can be pressed, fenced as page data (page-data@1) |
| `GET /page/where` | | the page's address and title |
| `POST /page/locate` | `{ name }` | `{ found }` (for the highlight) |
| `POST /page/press` | `{ name, yes? }` | pressed, or `needs_yes` / `brett_only` |
| `POST /page/type` | `{ name, text }` | typed, or `brett_only` |
| `POST /page/scroll` | `{ dy }` | |
| `POST /page/back` | `{}` | |

**In process, for the owner's commands on the host:** `relay.fetchFor(person, actor)` is a fetch to the same routes
(`/page/read`, `/api/runpod/browser/page/read` or a full address with that path), with the secret and a fresh pass
added; any other route answers 404. It is what the Website voice commands are handed when the screen step connects
them (they run in the host, so they never go out through Traefik).

**The callbacks, on the host's own port 7312** (`AXF_BROWSER_CALLBACK_PORT`; Traefik routes only 7310 to the host),
asked by this service alone with `Authorization: Bearer <AXF_BROWSER_SECRET>`; a call carrying `x-forwarded-for` or
`x-forwarded-host` (one that came through a proxy) is refused like one without the secret:

| Route | Answers |
| --- | --- |
| `GET /browser/key` | `{ key }`: 32 bytes, base64. Made the first time it is asked, the same one after; a row in axHub's Postgres (the shell's own rows, `runpod_browser_key`) |
| `GET /browser/vault/<id>` | the sealed sign-in (`application/octet-stream`), 404 when none (`<id>`: 40 hex, `vaultId(person)`) |
| `HEAD /browser/vault/<id>` | 200 or 404 |
| `PUT /browser/vault/<id>` | 204; kept whole as a row (`runpod_browser_vault`), 32 MB at most (413 over it) |
| `DELETE /browser/vault/<id>` | 204 |

No database = 503 on both, and the sign-in is not kept (the browser still runs).

## Routes

Every route and the live picture first pass `owner(request)` (`src/auth.ts`): the host's shared secret
(`Authorization: Bearer …`) and `x-axf-pass`, a pass the host signs (`signPass`) for the person signed in on the
desktop: person, role, who acts (`owner` = Brett at the window, `agent` = Claude for him), made at and runs out at
(at most 10 minutes). Only a pass with the `owner` role gets through (with `AXF_BROWSER_OWNER` set, only that
person); a user of the console gets `not_owner` 403 on every route, before anything is read. The live picture ends
when its pass runs out; the desktop asks again with a fresh one.

| Route | Does |
| --- | --- |
| `GET /health` | ok, and how many sessions there are |
| `GET /session` | this person's session: state (`starting`, `running`, `needs_brett`, `asleep`), address, viewers, why it sleeps, `needsBrett` (what the site asks), `profile` (kept or why not) |
| `POST /session/start` | starts the browser. If one already runs, the same session comes back, never a second browser |
| `POST /session/stop` | ends the session and its browser; the sign-in is sealed, the plain folder removed |
| `POST /session/forget` | **Sign out and forget**: ends the session and wipes the profile, the sealed copy included |
| `POST /session/handback` | Brett hands the window back after answering a human check (`needs_brett` → `running`; `owner` actor only) |
| `POST /session/sleep` | ends the browser but keeps the address it was on |
| `POST /session/wake` | starts a new browser on that address |
| `GET /session/stream` | the live picture as `multipart/x-mixed-replace` JPEG frames (works in an `<img>`). Watching wakes a session that is asleep |
| `POST /session/input` | `{kind:"tap",x,y}`, `{kind:"type",text}`, `{kind:"key",key}`, `{kind:"scroll",x,y,dy}`, `{kind:"back"}`, `{kind:"reload"}`, `{kind:"goto",address}` |

Errors come back as `{ error: { code, message } }`: `not_signed_in` 401, `not_owner` 403 (401 on the core's own
owner check), `needs_brett` 409, `not_allowed` 403, `no_session` 404,
`not_running` 409, `busy` 429, `bad_input` / `bad_address` / `bad_key` / `too_long` 400, `launch_failed` 502.

## No process left behind

- Each browser leads a process group of its own. Stop, sleep, the watchdog and a browser crash all end the whole
  group: SIGTERM, then SIGKILL, then a wait until none of it is left.
- The service ends every group on exit, SIGTERM, SIGINT, SIGHUP and uncaught errors.
- Killed hard (SIGKILL, so no handler runs), the service still leaves nothing. Chromium is driven over
  `--remote-debugging-pipe` and shuts itself down when that pipe closes. In the container, tini is PID 1, so the
  container ends and everything in it goes too.
- At start, the service sweeps and ends any group still running the browser binary or carrying its marker switch
  (`--axf-browser-service=…`), for example a browser that hung.
- Sleep after 10 minutes with nobody watching. Input or a new viewer counts as being there.

## The walls

- **Site list** (`policy.ts`): https on port 443 only, no user or password in the address, and the name on the list:
  `runpod.io` and `*.runpod.io` (its console, docs and sign-in pages), more through `AXF_BROWSER_SITES`.
- **No internal addresses**: an IP written in the address is refused, and so are the internal network's names
  (one-label names like container names, `.internal`, `.local`, `.localhost`, `.lan`…). A listed name is looked up
  and every address it gives must be public: private, loopback, link-local, carrier-grade NAT, multicast, reserved
  and metadata addresses are refused, IPv4 inside IPv6 too.
- **Twice**: `allowed(address)` runs before every navigation and every request the page makes (a redirect is a new
  request, checked again). Under it every connection of the browser goes through the wall proxy (a CONNECT proxy on
  loopback, one per browser; Chromium starts with `--proxy-server`, `--proxy-bypass-list=<-loopback>`, no QUIC,
  WebRTC only through the proxy). The proxy looks the name up afresh and connects to the address it checked, so a
  name that changes after the check still cannot reach inside.
- **Encrypted profile** (`profile.ts`): while a browser runs its profile is plain files on the tmpfs, mode 0700.
  When it ends (stop, sleep, watchdog, crash, the service's own stop) the sign-in files (never the caches) are
  packed and sealed with AES-256-GCM, a key made with HKDF from the master key and the person, and the person as
  additional data: readable with that key, for that person only, and any change is found. The master key comes from
  axHub's secret store through the host (`AXF_BROWSER_KEY_URL`), held in memory only. At start, plain folders a
  killed service left are wiped.
- **Owner only** (`auth.ts`): see Routes.
- **Needs Brett**: after every page load the service reads the page's title and words (one fixed read, nothing
  else runs on the page) and watches for a human-check provider's request (Cloudflare, hCaptcha, reCAPTCHA, Arkose;
  they are let through so Brett can answer the check). A human check or a site refusing this browser sets the state
  `needs_brett` with a plain sentence: Claude's input is refused (`needs_brett` 409), `pageOf()` gives nothing, only
  Brett's own input goes through, and it turns back to `running` when he hands it back or the page is no longer a
  check. Nothing hides the browser or changes how it presents itself, and no check is ever answered by the service.

## Tests

```bash
npx -y tsx services/runpod-browser/src/server.test.ts
npx -y tsx services/runpod-browser/src/walls.test.ts
npx -y tsx apps/devconsole/server/runpod-browser.test.ts     # through the Dev Console's real host (below)
AXF_BROWSER_REAL_CHROMIUM=/path/to/chrome npx -y tsx services/runpod-browser/src/server.test.ts
```

Each case counts the browser's processes before and after. The cases are:

- launch and end of one group;
- start and stop;
- one session at a time per person, including two starts at once;
- the most sessions at once;
- sleep and wake, back on the same address;
- sleeping after 10 minutes with nobody watching, on a made-up clock;
- input reaching the browser;
- `allowed()` on navigations and on the page's requests;
- a browser crash, with its renderers ended;
- the memory budget;
- the HTTP routes, with owner checks and the multipart stream;
- the service run as a process of its own and killed hard;
- a hung leftover ended by the start sweep.

With `AXF_BROWSER_REAL_CHROMIUM` set, a real Chromium also goes through start, a live frame, sleep, wake and stop.

The walls' test (`walls.test.ts`, 182 checks, a made-up resolver so nothing leaves the machine): sites not on the list
refused; internal addresses refused direct, by redirect (every hop failed in the browser), by a name that points
inside, and by a name that changes after the check (the proxy looks it up again); the wall proxy joins only the
checked address; another user, an old, changed or too-long pass and a missing secret are refused on every route and
the live picture; the sealed profile on disk holds nothing in the clear and opens only with the key for that person;
Sign out and forget leaves no session, process, plain folder or sealed copy; a made-up human check page gives
`needs_brett` and nothing Claude sends reaches the page.

Through the Dev Console's host (`apps/devconsole/server/runpod-browser.test.ts`): the host's real relay and callbacks
in front of the real service (stand-in Chromium, a made-up RunPod): the pass the host signs is the one the service
reads; the picture shows through the host, not packed or held back; tap, type, key and scroll reach the browser;
`agent` in the pass cannot hand back; a lost connection comes back (connections cut, the service away and back:
`unreachable` 502, then the same session); a signed-out caller, another user (every route), a changed role header, a
write from another site and a look at somebody's desktop are refused with nothing reaching the service; the key is
made once and the vault keeps and removes blobs; the sign-in is kept after the service restarts (sealed in the host's
store, nothing in the clear); sleep, forget and the end leave no process.
