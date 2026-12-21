# James's hub sign-in: headless repro (Dec 21 2026)

One headless Chromium run (Playwright, Pixel 7 profile = phone width) against the live
https://james.amberxai.com, two times, ~11:51 and ~11:52 UTC. Cookie values are cut to 6 characters.
Nothing was submitted on the new-password screens (that would change live passwords).

## admin / admin

| # | Request | Answer | Cookie sent |
|---|---------|--------|-------------|
| 1 | GET `/` | 302 → `/auth/login?rd=https://james.amberxai.com/` | none |
| 2 | GET `/auth/login?rd=…` | 200 (form: `rd`, `username`, `password`) | none |
| 3 | POST `/auth/login` | 303 → `/`, `Set-Cookie: axp_hub_landing_admin_first=eyJ1Ij…; HttpOnly; Max-Age=600; Path=/; SameSite=Strict; Secure` | none |
| 4 | GET `/` | 200 | `axp_hub_landing_admin_first` |
| 5 | PUT `/data/shared/settings/looks/axf-console.json` (×2, again after reload) | **401** | `axp_hub_landing_admin_first` only |
| 6 | `/api/alerts`, `/api/home/layout`, `/api/events`, `/api/control/*` | 403 | same |

Page shows: "First admin sign-in: set your own admin password now…" (the set-password form shows).
Cookie jar after sign-in: only `axp_hub_landing_admin_first` (Strict, 10 minutes). **No `axhub_session`.**
Console errors: 401 on `axhub.amberxai.com/data/shared/settings/appearance.json` (cross-site, no cookie),
404 `/axf-plugin-chunks.json`, 404 `/data/shared/settings/appearance.json`, the 403s and 401s above.

## james / password

| # | Request | Answer | Cookie sent |
|---|---------|--------|-------------|
| 1 | GET `/` | 302 → `/auth/login?rd=…` | none |
| 2 | GET `/auth/login?rd=…` | 200 | none |
| 3 | POST `/auth/login` | 303 → `/auth/first?rd=…`, `Set-Cookie: axhub_session=VYF0MB…; Path=/; HttpOnly; SameSite=Lax; Max-Age=7775999; Secure` | none |
| 4 | GET `/auth/first?rd=…` | 200 | `axhub_session` |
| 5 | reload `/auth/first?rd=…` | 200 | `axhub_session` |

Page shows: "axHub — Welcome, **Admin**. Pick a new password: yours was set by someone else." (the account
behind `james` displays as "Admin").

## axhub-james / axhub-james-web logs

- axhub-james logs both runs exactly as above: POST `/auth/login` 303, GET `/auth/first` 200, and the
  four PUT `/data/shared/settings/looks/axf-console.json` 401s during the admin run.
- The one GET `/auth/first` → **303** in the last 48 h is at 06:48:10 UTC (before #1239/#1240 landed);
  it did not happen in today's runs. axhub-james-web shows only 200s on `/api/plugins/hub-landing/landing/admin`.

## Where sign-in breaks now

1. **james / password: the session cookie is kept and read.** `axhub_session` is set on the POST and sent
   on `/auth/first`, which answers 200 now; the earlier "/auth/first 303 → /auth/login" no longer
   reproduces on a GET. POST `/auth/first` (saving the new password) was not tried on live.
2. **admin / admin: signing in never creates a hub session.** The landing's first-admin path sets only its
   own 10-minute `axp_hub_landing_admin_first` cookie, so every hub-backed save after sign-in
   (`PUT /data/shared/settings/looks/axf-console.json`) gets 401 and the console APIs answer 403. The
   new-password screen shows; whether it saves was not tried on live.

## p-9d0e29a4's fix (16307e46a): live, and not the cause (checked 12:10 UTC)

- Merged into this build. Live in **axhub-james-web**: the served bundle `/opt/axf-console-dist/assets/index-CgFDVKo1.js`
  carries the fix's new strings (container built 04:21 UTC). **axhub-james** is the axHub server (no console bundle);
  the fix doesn't apply there.
- It did not cause or worsen the break. It only changes where the landing page opens on the client
  (`rt.navigateHere` = a state set, no save) and what shows when the sign-in check fails.
- The `PUT /data/shared/settings/looks/axf-console.json` 401s come from the console's app-look save on every page
  load that has no `axhub_session`, including loads **before** any sign-in (04:22:18 and 11:50:54, ahead of the
  sign-ins at 04:22:53 and 11:50:56). They follow from the missing hub session (admin path above), not from landing.tsx.
- The single `GET /auth/first` → 303 (06:48:10) is the axHub server's own route; it did not recur in the 04:22 or
  11:50–11:52 sign-ins, all 200.

## The real cause and the fix (12:45 UTC)

- **Two `axhub_session` cookies.** Brett's main hub sets its session cookie for all of `.amberxai.com`
  (`AXHUB_COOKIE_DOMAIN`), so a browser signed in there (his phone) also sends it to james.amberxai.com,
  beside James's hub's own cookie, and sends the older one first. axHub's `cookieValue` read only the first,
  so right after james / password set the session, `/auth/first` and the wall saw Brett's foreign cookie and sent
  the browser back to `/auth/login` (the 06:48:10 POST 303 → GET `/auth/first` 303 in 1 ms). A clean headless
  browser has no foreign cookie, which is why today's runs saw 200s. The console side (`password_reset._session`,
  `login_guard.hub_user`) read only one too (Starlette: the last).
- **axHub** (MossesX/axHub#53): every value is tried; the one that is a session on this hub wins (`/auth/first`,
  the wall, OAuth consent, sign-out). James's hub needs a rebuild after it merges.
- **hub-landing** (this build): `hub_cookies()` collects every value and `_session` asks the hub about each one, so
  the front door, two-step and password pages see James as signed in whatever the order.
- admin / admin already survives the foreign cookie (test "the real cause of admin / admin bouncing back"): the
  new-password form shows, and setting it lands on the admin panel. The 401 look saves are the console's own
  background save without a hub session, harmless and unchanged.

## Live click-through, passwords submitted (13:35 UTC)

Fresh headless Chromium per sign-in (Playwright, Pixel 7 = phone width) on https://james.amberxai.com, throwaway
passwords generated in the run and never written down. Both accounts were put back afterwards (below).

| # | Check | Result |
|---|-------|--------|
| 1 | admin / admin shows the new-password form | pass: "First admin sign-in: set your own admin password now…" |
| 2 | setting it lands on the admin panel | pass: `POST landing/admin/password` 200, "Signed in as admin. This is the admin panel…" |
| 3 | the new admin password works on the next sign-in (new browser) | pass: straight to the admin panel, no new-password form |
| 4 | admin / admin stops working after that | pass: `/auth/login?err=wrong`, "Wrong username or password." |
| 5 | james / password asks for a new password | pass: `/auth/first`, "Pick a new password: yours was set by someone else." |
| 6 | saving it gets James in | pass: `POST /auth/first` 303 → `/`, his console (landing page, clock, banner) |
| 7 | a wrong password is still refused | pass: "Wrong username or password." (the hub's wording for an invalid sign-in) |

Put back after the run, checked live again with a fresh browser (sign-in only, nothing submitted):
- **james**: `axhub users passwd james --temporary` with `password` → state "new password due"; james / password
  shows the new-password page again. Its 3-day temporary window now counts from 13:35 UTC Dec 21.
- **admin**: `plugins/hub-landing/admin.json` restored from the copy taken before the run
  (`admin.json.bak-livetest-20261221`, no hash), version bumped to 4 so the test's admin sessions are void;
  admin / admin shows the first-sign-in form again.
