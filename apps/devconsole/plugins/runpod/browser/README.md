# RunPod app: the browser service

One real Chromium per person, running in a container of its own on the server's internal network. Its picture goes
live to the desktop, and taps, typing and scrolling come back. Claude and Brett use it to drive a website (RunPod's
console first) from the desktop or the phone.

This is the core: start, stop, sleep, wake, the live picture and the input. The walls come next (the site list,
refusing internal addresses, an encrypted profile per person with Sign out and forget, owner only). Each one has a
hook ready in `src/server.ts`.

## Files

| File | What it does |
| --- | --- |
| `src/server.ts` | Sessions (one at a time per person), sleep after 10 minutes with nobody watching, the memory and CPU watchdog, the HTTP routes, exit guards, the start sweep |
| `src/browser.ts` | Starting and ending Chromium: one process group per browser, the whole group ended, usage of a group from `/proc`, the sweep for leftovers |
| `src/stream.ts` | The DevTools pipe, the live picture (screencast, JPEG), the input channel and the `allowed()` check on every navigation and request |
| `src/server.test.ts` | The tests (see below) |
| `test/fake-chromium.mjs` | A stand-in Chromium for the tests: same process groups, same pipe, same shutdown when the pipe closes |
| `Dockerfile`, `package.json` | The container |

## Running it

```bash
docker build -t devconsole-browser:latest apps/devconsole/plugins/runpod/browser
docker network create --internal axf-browser-net      # once; the Dev Console's host joins it too
docker run -d --name devconsole-browser --restart unless-stopped \
  --network axf-browser-net \
  --memory=2g --memory-swap=2g --cpus=1.5 --pids-limit=256 \
  --read-only --tmpfs /tmp:rw,size=512m,mode=1777 --shm-size=256m \
  --cap-drop=ALL --security-opt no-new-privileges \
  --env-file /root/.config/axf/browser.env \
  devconsole-browser:latest
```

- **No `-p`:** the service publishes no port. Only the Dev Console's host reaches it, on the internal network at
  `http://devconsole-browser:7320`. The server's proxy owns ports 80 and 443; never start another web server there.
- `browser.env` (root only, never in the repo) holds `AXF_BROWSER_SECRET`, at least 32 characters. The host
  shares it. Without it, no route answers.
- **Limits.** The container has a memory, CPU and process cap. On top of that, each browser's process group runs at
  a lower CPU priority (nice 10) with at most 2 renderers and a 512 MB V8 heap. Every 30 seconds the service
  measures each group. A group over `AXF_BROWSER_MEM_MB` (1536) or over `AXF_BROWSER_CPUS` (1.5 cores, three checks
  in a row) is ended, and the session says why (`over_memory`, `over_cpu`). This is here because the builds'
  leftover processes got the VPS throttled once.
- **Sandbox.** Chromium's own sandbox needs user namespaces, and the container doesn't give it those. So the image
  sets `AXF_BROWSER_NO_SANDBOX=1`, and the locked-down container is the sandbox: non-root, read-only, all
  capabilities dropped, no new privileges, no published port. Anywhere Chromium's sandbox can run, it is on by
  default (everywhere except as root).

Other settings (all have defaults): `PORT` (7320), `AXF_CHROMIUM` (/usr/bin/chromium), `AXF_BROWSER_PROFILES`
(/tmp/profiles), `AXF_BROWSER_IDLE_MIN` (10), `AXF_BROWSER_MAX` (2 sessions at once, across all people).

## Routes

Every route first passes `owner(request)`. Today that is the shared secret (`Authorization: Bearer …`) plus the
person in `x-axf-person`. A route only ever acts for that person: another person sees `null` and can't drive the
session.

| Route | Does |
| --- | --- |
| `GET /health` | ok, and how many sessions there are |
| `GET /session` | this person's session: state (`starting`, `running`, `asleep`), address, viewers, why it sleeps |
| `POST /session/start` | starts the browser. If one already runs, the same session comes back, never a second browser |
| `POST /session/stop` | ends the session and its browser, and removes the profile folder |
| `POST /session/sleep` | ends the browser but keeps the address it was on |
| `POST /session/wake` | starts a new browser on that address |
| `GET /session/stream` | the live picture as `multipart/x-mixed-replace` JPEG frames (works in an `<img>`). Watching wakes a session that is asleep |
| `POST /session/input` | `{kind:"tap",x,y}`, `{kind:"type",text}`, `{kind:"key",key}`, `{kind:"scroll",x,y,dy}`, `{kind:"back"}`, `{kind:"reload"}`, `{kind:"goto",address}` |

Errors come back as `{ error: { code, message } }`: `not_owner` 401, `not_allowed` 403, `no_session` 404,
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

## Hooks for the next step (the walls)

All three are options of `createBrowserService` / `httpHandler`:

- `allowed(address)` runs before every navigation (go to an address, back) and every request the page makes
  (`Fetch.requestPaused`). A refusal never leaves the browser. Today it allows http, https and about:blank only;
  next it gets the site list and refuses internal addresses.
- `owner(request)` runs on every route. Next: owner only.
- `profileFor(person)` gives one profile folder per person. Today it is a plain folder on the tmpfs, removed on
  stop. Next: an encrypted profile for that person only, kept on axHub, with Sign out and forget.
- `pageOf(person)` gives the running page, for the next steps' commands (read the page).

## Tests

```bash
npx -y tsx apps/devconsole/plugins/runpod/browser/src/server.test.ts
AXF_BROWSER_REAL_CHROMIUM=/path/to/chrome npx -y tsx apps/devconsole/plugins/runpod/browser/src/server.test.ts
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
