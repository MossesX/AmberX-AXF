# James's hub: setup and test report

James gets his own hub at `https://james.amberxai.com`. It has resumable file uploads, a Files page, his landing page, a
photo and video gallery with share links, and a ChatGPT-compatible MCP endpoint over his files. The hub runs as a
separate axHub stack (`apps/console-web/docker-compose.james.yml` + `james.env.example`). The files, landing, gallery
and ChatGPT parts are four console plugins, each turned on and off by itself (split Dec 2026): `hub-files` (Files and
the quota, the capability `axf.hub-files@1` the others read), `hub-landing`, `hub-gallery` (with share links) and
`hub-chatgpt` (this connector). Share links and a ChatGPT connector made before the split keep their old address.

## Setup steps (on the VPS, as root)

1. **DNS.** Add an A record `james` → the VPS (same as the other app subdomains) through the Hostinger connector with
   `overwrite: false`, read the zone back, and add a line to the DNS log (`/projects/_shared/_data/dns/log.md`).
2. **Env file, outside the repo:**
   ```bash
   install -d -m 0700 /etc/axf/axhub-james
   cp apps/console-web/james.env.example /etc/axf/axhub-james/james.env
   chmod 600 /etc/axf/axhub-james/james.env
   ```
   Fill in every `CHANGE_ME`. Each secret is new for this hub and never copied from Brett's `~/hub/.env` or the main
   axHub's Coolify env. Generate each one with
   `openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48`, except `AXHUB_VAULT_KEY`, which must decode to
   exactly 32 bytes: `openssl rand -base64 32` (the hub won't start with any other length).
   Set `JAMES_AXHUB_IMAGE` to the axHub server image tag (the same build Brett's hub runs).
3. **Start it:**
   ```bash
   docker compose -f apps/console-web/docker-compose.james.yml \
     --env-file /etc/axf/axhub-james/james.env up -d
   ```
   Or add it in Coolify as a *Docker Compose* resource with the same file and env. Traefik picks up the labels and gets
   the Let's Encrypt certificate.
4. **First sign-in.** James signs in at `https://james.amberxai.com` as `james` with the temporary password from the
   env file, and has to change it there. Then delete `AXHUB_ADMIN_PASSWORD` from the env file.
5. **Files and quota.** In Files → Settings, set the disk quota and the warning point (90% by default).
6. **ChatGPT.** Open the ChatGPT page (`view:mcp-chatgpt`) and copy the MCP server address. If the console sits behind
   a proxy that changes the host, set `AXF_MCP_PUBLIC_URL` to the public origin. Then, in ChatGPT:
   - Settings → Apps & Connectors → Advanced settings → turn on **Developer mode**.
   - Apps & Connectors → **Create**: name it *Files*, paste the address as the MCP server URL, pick **OAuth**.
   - On the ChatGPT page, press **Make a connect code** (8 characters, works once, for 15 minutes). Then press
     **Create** in ChatGPT, type the code on the sign-in page that opens, and press **Allow**.
   - In a chat, turn the connector on from the **+** menu.
   To cut a connection, use Disconnect on the ChatGPT page.

## What keeps it separate from Brett's hub

- Its own stack and container (`axhub-james`), its own Traefik routers and middlewares (`axhub-james*`), and no host
  port. The proxy is the only way in, and it answers only for `james.amberxai.com`.
- Only its own named volumes (`axhub-james-data`, `axhub-james-projects`). No host folder is mounted: no `~/hub`, no
  `/projects`, no docker socket.
- Cookies are host-only (`AXHUB_COOKIE_DOMAIN=""`). Origins and auth redirects are James's domain only, so a session on
  one hub is never sent to the other.
- New secrets for this hub, and James's own admin account. Brett's accounts don't exist on it. There is no Hostinger
  token, GitHub token, console token, go-pass repo or push topic of Brett's.
- The ChatGPT endpoint reads only the Files folder. Paths, absolute names, symlinks, dot-files and uploads still
  arriving are refused. The console token is not a ChatGPT sign-in, and the device routes don't include any console
  route.

## Tests

Each plugin runs its own self-test: `python3 apps/console-web/plugins/<folder>/test.py` for `hub-files` (**45
checks**), `hub-landing` (**27**), `hub-gallery` (**76**) and `hub-chatgpt` (**87**), and all of them pass. Besides the
checks below, they cover the data moving over from the MCP client's data folder (quota, files, landing page, albums,
share links, ChatGPT sign-ins), each plugin with Files turned off and on again, and the old share-link and connector
addresses answering on the real console server (and 404 once the plugin is off).

| Area | What is checked |
| --- | --- |
| James's hub can't see Brett's | The compose file is parsed and checked: one service, its own container, volumes and routers, no ports, no host mounts, host-only cookies, and nothing that names Brett's hub or volumes. The env example is checked too: every secret is a placeholder, and none of Brett's tokens or topics appear. On the endpoint: a file outside Files and a symlink to one are never listed or found, and read and fetch refuse `../…`, absolute paths, symlinks, the OAuth store and `.parts`. The console token gets 401. |
| Large upload resumes after a drop | A ~20 MB file in 8 MB pieces. The connection drops 3 MB into the second piece (raw ASGI `http.disconnect`), and what arrived is kept. Re-sending the whole piece gets a 409 with the right offset. After a simulated restart (fresh locks), the same name and size pick up at the same byte, and a drop before any byte changes nothing. The rest finishes the file, its SHA-256 matches, and nothing is left in `.parts`. A piece past the end gets a 413 and leaves nothing. |
| ChatGPT-style client, big file | A 4+ MB log, through OAuth. `list_files` shows its size and `search` finds a word inside it. `fetch` stops at 100 KB and says there is more. One `read_file` is capped at `READ_MAX`, and walking it takes exactly ⌈size / READ_MAX⌉ chunks that put back the same bytes (SHA-256). Office files, PDFs and multibyte text are covered by the earlier checks. |
| Login and OAuth | Discovery, dynamic registration, PKCE S256 only, registered redirects only, one-use connect codes, one-use auth codes, tokens stored as hashes, refresh rotation with reuse detection, and disconnect. Added: Deny returns `access_denied`, a connect code runs out after 15 minutes, an access token runs out after an hour, revoke ends the token, and wrong-code throttling (429, then works once the window passes). James's admin login comes from env only, with a temporary password. |

## Live checks (Dec 20 2026, after deploy)

The stack runs on the VPS: container `axhub-james` (image `axhub-james:latest`, healthy), env file
`/etc/axf/axhub-james/james.env` (root only: file 0600, folder 0700).

| Check | Result |
| --- | --- |
| `https://james.amberxai.com/healthz` | **Pass.** 200, `{"status":"ok","name":"axHub","version":"0.4.0",…}`. `/auth/login` answers 200. |
| Landing page (`https://james.amberxai.com/`) | **Fail.** 503 "axHub's pages aren't running". The hub only serves sign-in and JSON. `/` comes from a web-app container, and James's stack has none. Brett's `axhub-web` image doesn't contain James's landing anyway: the landing, Files, gallery and ChatGPT pages are console views of this plugin (`view:mcp-landing`, …). See the gaps below. |
| A cookie from `axhub.amberxai.com` isn't accepted | **Pass.** A well-formed `axhub_session` cookie that James's hub never issued gets `signedIn: false`. The hub uses only its own volume (`axhub-james-data` → `/app/data`), not Brett's `jghx…-axhub-data`. It has no port on the host. Its only account is `james` (admin, must change password, not signed in yet), and it holds 0 web sessions, so none of Brett's session tokens can resolve there. |
| Brett's hub still works | **Pass.** Its container has been up 4 days (healthy), with no errors in its log since James's hub started. `/healthz` gives 200, and signed-in `approvals.json` polls give 200. `/mcp` without a token gives 401, as it did before. |

**Where James's temporary first-sign-in password is kept:** in `AXHUB_ADMIN_PASSWORD` in
`/etc/axf/axhub-james/james.env` on the VPS (root only). It is not in any log or report. When James first signs in,
the hub makes him pick a new password (`must_change` is set). After that, delete the line from the env file.

**James's setup, where it stands:** steps 1–3 are done (DNS, env file, stack up). Step 4 is next: James signs in at
`https://james.amberxai.com/auth/login` as `james` and picks his own password. Steps 5–6 (Files quota, ChatGPT) and
the landing page wait on the first gap below.

## Known gaps

- **James's pages aren't served on his hub.** The landing, Files, gallery, share and ChatGPT pages are this plugin's
  console views. James's stack is the axHub server alone, so `/` is a 503. To fix it, James's stack needs a web
  container that serves those pages on `Host(james.amberxai.com) && (Path(/) || PathPrefix(/assets/))`, the way
  `axhub-web` does for Brett. That container would be a console build holding only these views, run against his hub.
  Picking that deploy shape is a build of its own.
- **Shared cookie name, and Brett's cookie is domain-wide.** Brett's hub sets `axhub_session` with
  `Domain=.amberxai.com`, so a browser signed in there also sends it to `james.amberxai.com`. James's hub never accepts
  it: it gets no session. But `cookieValue` reads only the **first** `axhub_session` in the header. In a browser holding
  both cookies, the older one usually comes first, which is Brett's. James's hub can then see that browser as signed
  out, even right after James signs in. This doesn't let anyone in. It only breaks James's sign-in in a browser that is
  also signed in to Brett's hub, and James's own phone isn't. The fix belongs in `MossesX/axHub`: try every
  `axhub_session` value, or make the cookie name configurable.
- The automated isolation checks read the compose and env files. They don't start a live second hub. The live checks
  above cover that once, by hand.
- The axHub server's own login flow (password change at first sign-in) is axHub's code, tested in `MossesX/axHub`.
  Here only the env that drives it is checked.
