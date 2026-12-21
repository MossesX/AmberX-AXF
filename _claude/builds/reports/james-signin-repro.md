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
