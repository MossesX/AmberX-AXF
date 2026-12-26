# devconsole.amberxai.com: live check

The check of the AmberX shell's own container (`deploy/install-devconsole.sh`, `apps/devconsole`) as it runs on the
VPS. It only reads: nothing on the VPS, in DNS, in the container or in a database is changed by it.

## Result (Dec 22 2026, 23:07–23:12 UTC)

**The site is up, the certificate is valid, and the sign-in wall sends a browser to axHub at phone and desktop
width. Two things were not proven, both named under "Not proven".**

Running: container `devconsole` (healthy), image built from main at `f772020e3`, started 23:07 UTC.

Run a second time at 23:42 UTC (rows 1 to 4, 9 and the browser redirect of rows 5 and 6): the same results.

| # | Check | How | Result |
| --- | --- | --- | --- |
| 1 | DNS | `dig +short devconsole.amberxai.com` | `31.97.13.252` (the VPS) |
| 2 | Certificate | `openssl s_client` + Chromium with certificate errors not ignored | Let's Encrypt (YR1), subject and SAN `devconsole.amberxai.com`, valid Dec 22 2026 → Mar 22 2027, TLS 1.3; Chromium loads it with no error |
| 3 | http → https | `curl http://devconsole.amberxai.com/` | 302 to `https://devconsole.amberxai.com/` |
| 4 | Signed out, API caller | `curl https://devconsole.amberxai.com/` | 401, `Sign in at https://axhub.amberxai.com/auth/login` |
| 5 | Signed out, browser, phone (412 × 915, touch) | Chromium (Playwright) opens `https://devconsole.amberxai.com/` | 302 → `https://axhub.amberxai.com/auth/login?rd=https://devconsole.amberxai.com/`, 200, "Sign in · axHub", form (username, password, hidden `rd` back to the shell), no sideways scroll |
| 6 | Signed out, browser, desktop (1440 × 900) | same | same |
| 7 | Every path is behind the wall | `curl` on `/api/health`, `/api/shell`, `/index.html`, `/assets/` | all refused signed out (401 / 302 to the hub) |
| 8 | Made-up sign-in headers | `curl` with hand-written `X-Auth-*` headers | 401: the router strips them before the wall |
| 9 | Who the host lets in | `sudo bash deploy/install-devconsole.sh --check` (asks inside the container) | signed hub admin 200, signed out 401, signed-in non-admin 403 (since Dec 26 2026, amberx-accounts@1, four answers: `200 401 403 page`; the last is the signed-in user's page, which must be the "not ready" page and nothing else) |
| 10 | The desktop, as a signed hub admin | `GET /` inside the container with a hub-signed session | 200 `amberx-host@1`: screen `amberx-desktop`, desktop `amberx-desktop@1` (no tiles yet: no app is installed), 8 commands with their spoken phrases, 79 engines |
| 11 | Health and database | `GET /api/health` inside the container | `ok: true`, shell `amberx-shell@1`, `database: ready`, sha `f772020e3` |

Screenshots of rows 5 and 6 are in UI Review → Screenshots, group "devconsole live check".

## Not proven

1. **A real sign-in, start to finish.** Typing the hub password, coming back to the shell and being let in through
   the proxy needs Brett's own account; a build never signs in as him. Every link around it was checked (the hub's
   sign-in page and its form with the way back, the hub's `/auth/verify` refusing a signed-out caller, the proxy
   passing the hub's signed answer on, the host accepting a hub-signed admin), but the password step itself was not
   run. To finish it: open `https://devconsole.amberxai.com` on the phone, sign in on axHub; the shell's answer
   should show.
2. **A drawn desktop.** The shell has no page yet (`apps/devconsole/README.md`: the desktop's mockup goes to UI
   Review before any screen is built). A signed-in admin gets the desktop as JSON, so "at phone and desktop width"
   could only be checked for what a browser draws today: the hub's sign-in page. When the desktop page ships, rows 5,
   6 and 10 must be run again with a page to look at.

## Run it again

```bash
dig +short devconsole.amberxai.com
echo | openssl s_client -connect devconsole.amberxai.com:443 -servername devconsole.amberxai.com 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' http://devconsole.amberxai.com/
curl -sS -o /dev/null -w '%{http_code}\n' https://devconsole.amberxai.com/                        # 401
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Accept: text/html' https://devconsole.amberxai.com/
sudo bash deploy/install-devconsole.sh --check                                                    # 200 / 401 / 403
```

The browser rows: open `https://devconsole.amberxai.com/` in Chromium (Playwright, certificate errors not ignored) at
412 × 915 with touch and at 1440 × 900, and expect to land on the hub's sign-in page with `rd` pointing back.

A failure of rows 1 to 3 or 5 to 6 means the page does not load: fix it with `sudo bash deploy/install-devconsole.sh`
(it reports what is missing), never by hand in the container.
