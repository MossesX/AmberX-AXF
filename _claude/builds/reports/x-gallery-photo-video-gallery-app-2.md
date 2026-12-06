# X Gallery: photo and video gallery app (x-gallery-photo-video-gallery-app-2), Dec 5 2026

Brett's ask: a Google Photos style gallery on the AmberX framework at xgallery.amberxai.com. He logs in and is the
only one who posts; photos and videos; albums that hold both with a photos / videos / all filter; private albums with
a private link and an optional password; a main feed; visitors like and comment.

Pipeline 2.0, 22 steps, one branch per step (`claude/x-gallery-photo-video-gallery-app-2--s<N>`), all merged by the
lander into one PR (#1101). This report is step s22: the end-to-end tests and what they found.

## Follow-up, Dec 6 2026 (build x-gallery-bring-back-steps-21-22-server)

PR #1105 was merged before CI finished, CI failed on the server test for finding 2, and the merge was reverted. The
follow-up build brings steps 21 and 22 back. What changed against the text below:

- Finding 1 (Albums screens crash) is fixed in `apps/xgallery/src/api/albums.ts`: album media reads `url`,
  `thumbUrl` and `duration` (seconds) as every server route sends them, and the add-items answer is counted from its
  id lists. Browser smoke on this code: 4 of 5.
- Finding 2 (`/s/<token>` is 404 on a cold load) is the server step's fix in the same build. With that one-line fix
  applied locally the browser smoke is 5 of 5.

The rest of this report is as written on Dec 5.

## Where it stands

**Not ready to ship as merged.** The API is solid: 131 of its 132 server tests pass and the full journey (login to
hidden comment) passes end to end. Two bugs break what a person sees, both found by the new tests, both small:

1. **The Albums screens crash.** `/albums` and `/albums/:id` throw on the first album that has anything in it.
2. **A private link does not open.** `/s/<token>` opened as an address answers 404 instead of the app.

With both fixed in a scratch copy (two one-line changes, below) every test in this report passes: 133 of 133 server
tests and 5 of 5 browser tests. Neither file is in this step's list, so the fixes are written up here and not made.

## Test results

Run against all step branches merged together in a scratch worktree (s1 to s20; s21 does not merge cleanly, see
finding 3). Nothing here needs axf-data: the server tests run on an in-memory stub of `store`.

| Suite | Result | How to run |
|---|---|---|
| End-to-end API, `server/tests/test_e2e.py` (new) | **14 passed, 1 failed** | `cd apps/xgallery/server && python -m pytest tests/test_e2e.py -q` |
| Whole server suite, `server/tests/` | **131 passed, 1 failed, 1 skipped** (132 passed, 1 failed with Pillow installed, as in CI) | `cd apps/xgallery/server && python -m pytest tests -q` |
| Browser smoke, `tests/smoke.spec.ts` (new) | **1 passed, 4 failed** | `cd apps/xgallery && npm run build && npm i --no-save @playwright/test && npx playwright test tests/smoke.spec.ts` |
| Typecheck and build of the web app | passed | `npm run build` in `apps/xgallery` |
| `check-theme`, `check-controls`, `check-toolbars`, `check-chrome-assets` | all passed | `node framework/cli/<name>.mjs` |
| `plugin-lifecycle.mjs check xgallery` | clean | |

### The failures

| Test | What fails | Cause |
|---|---|---|
| pytest `test_app_addresses_serve_the_web_app_on_a_cold_load` | `GET /s/<token>` is 404 | finding 2 |
| smoke `shared link: opens the app, asks for the password, then shows the album` | the same cold load is 404; also the `/albums` list at its end | findings 2 and 1 |
| smoke `album: All, Photos and Videos tabs filter the grid` | no album cards render | finding 1 |
| smoke `light and dark: the theme swap leaves no colour behind` | stops at the Albums screen | finding 1 (the feed part passes) |
| smoke `phone viewport: …` | stops at the Albums screen | finding 1 (the feed part passes) |

The failing server test will turn the build's CI job red (s21 runs `pytest tests` in CI). That is on purpose: a
private link that does not open is the one failure of the private-album feature nobody would see until a link was
sent out.

Proof the tests are right and not the app: with finding 1 patched in the scratch build the smoke is 4 of 5; with
finding 2 patched as well it is 5 of 5 and the server suite has no failure.

### What the new tests cover

`test_e2e.py` (15 tests, the real app, routes, cookies and password hashing on the memory store):

- The journey in one pass: wrong then right owner password, the session cookie (HttpOnly, SameSite=Lax); upload a
  photo and a video (type sniffed from the bytes, a script named `.png` refused, range requests on the video); an
  album holding both; `kind=photo | video | all`; two posts; album made private (link issued at once), then a
  password; the album, its media, its bytes and its post gone for visitors everywhere (lists, by id, feed, likes,
  comments) while the owner still sees them flagged; the link locked, wrong password refused, right one opens it for
  that browser only; a new password voids the unlock; a rotated link kills the old one; visitor like (one per
  browser, idempotent) and comment (markup kept as text); owner hides, unhides and deletes a comment; sign out.
- Only the owner writes: 19 owner routes each answer 401 to a visitor and change nothing; a forged cookie, or a
  visitor cookie put in the session's place, is not the owner; a write from another site's Origin is 403.
- Private rules: media also in a public album stays public; a link opens its own album and nothing else; a public
  album takes no link and no password; a revoked link is dead at once.
- Rate limits: login, album password, comments, likes; the honeypot stores nothing.
- The app around the routes: every route file mounted, unknown `/api` paths are JSON 404, odd ids are plain 404,
  every app address serves the shell on a cold load (the failing one).

`conftest.py`: `memory_store` replaces `store.table` and `store.blobs` with dicts for one test; `gallery` builds the
whole app on it with a one-off owner password and secret and resets the in-process rate limiters. Nothing is autouse,
so the seven older test files, which bring their own stubs, run unchanged.

`smoke.spec.ts` (5 tests, Chromium): starts the FastAPI server itself on the memory store, on a free port, serving
`dist/`, and seeds a gallery through the API as the owner. Feed; album filter tabs (and that they are the framework
TabGroup); the shared link prompt; light and dark; a 390 x 844 phone with touch. The theme test reads every colour
the screen paints (text, background, borders, SVG) in light and in dark and fails on any solid colour that stayed
the same without being one of the new theme's own colours; it checks that light after dark is exactly the light it
started from, and it plants a hard-coded colour to prove the check catches one. On the feed, Albums and album
screens it finds none left behind.

## Findings

Ordered by what they cost. None is fixed in this step: the files belong to other steps of the same PR.

### 1. Albums screens crash (ship blocker)

`src/api/albums.ts` (s9) reads media as the contract's first draft wrote it, `urls: { thumb, display, poster }`.
Every server route (s6, s8, s10, s12) and the other clients (media, share, feed) use `url` and `thumbUrl`. `stillOf()` reads
`m.urls.thumb` of an object that has no `urls`: `TypeError: Cannot read properties of undefined (reading 'thumb')`,
and the screen is gone. Each step tested against its own stub, so nothing caught it.

Fix, in `apps/xgallery/src/api/albums.ts`: make `AlbumMedia` carry `url` / `thumbUrl` as `api/media.ts` does and have
`stillOf` return `m.thumbUrl ?? (m.kind === 'video' ? '' : m.url)`. Tried in scratch: the album tabs, theme and phone
tests then pass. The same file also expects `durationMs` (the server sends `duration`, seconds) and counts for
`added` / `already` (the server sends id lists); neither crashes; durations and the added count may show wrong.

### 2. A private link opened as an address is 404 (ship blocker)

`server/main.py` (s4) treats any path with a file suffix as a missing file. A share token is `<shareId>.<mac>`, so
`/s/<token>` has a "suffix" and gets `{"detail":"Not found"}`. Inside the app the screen works; the link Brett copies
and sends does not.

Fix, in `web()` in `apps/xgallery/server/main.py`: do not apply the suffix rule to app routes, for one
`if Path(path).suffix and not path.startswith("s/")`. Tried in scratch: both failing tests pass.

### 3. s21 does not merge with s16

s21 moves the app's assets from `src/assets/` to `src/axf/assets/`; s16 adds the X Gallery look under `src/assets/`.
Git reports a file-location conflict on every `xgallery*` asset (banner, colour themes, containers, density, layout,
sizing, toolbar and more). The lander has to place s16's assets where s21 moved the folder. The results above are
without s21.

### 4. The console panels cannot do owner actions

The console plugin (s17) calls the app with `Authorization: Bearer $XGALLERY_SERVICE_TOKEN`. The app (`deps.py`, s4)
knows one owner identity, the session cookie; it has no bearer path and xgallery@1 names none. Reads of public data
work; delete media, make private, revoke link, hide or delete a comment and `/comments/recent` will answer 401.
Needs a decision and a small change: a service token accepted by `require_owner` (env only, constant-time compare).

### 5. The designed look is not what the app shows yet

The app runs on the framework defaults (`fresh-light`, `portal-top`): `axf.manifest.json` names no X Gallery skin,
layout or theme switch. The look is waiting on Brett's pick in UI Review (below); whichever option he picks still
has to be set as the manifest defaults. The smoke passes on any look: it reads tokens, not colours.

### 6. Smaller

- Comments are stored under `comments/<target>/<targetId>/<id>.json`; the `xg_comments` table (s2) matches
  `comments/<id>.json`. They are kept (axf-data's general records table) but do not land in `xg_comments`. Likes, shares, album items and post media match their tables.
- Media bytes are stored under `media/<id>/…`; s2's note says `files/`. Works; the note is stale.
- A locked private album's media answers 404 where the album route answers 401 `locked`. Nothing leaks; the two
  routes disagree.
- On a phone the framework's tap-to-confirm applies to every `role="toolbar"`: a visitor taps Like, Post comment,
  Open album and each album tab twice. It is the framework rule working as built; for a public gallery Brett may
  want it off for these (per-toolbar setting `axf.toolbar.<id>.tapConfirm`).
- Album tabs are 25 px tall on a phone (compact density): above the 24 px minimum, small for a thumb.
- `@playwright/test` is not in `apps/xgallery/package.json`, and the smoke is not in CI. Pillow and ffmpeg are not on
  this VPS: thumbnails and posters were not exercised here (the routes skip them cleanly; CI installs Pillow).

## What shipped, per step

| Step | Model | What |
|---|---|---|
| s1 | Fable | Contract xgallery@1: `apps/xgallery/spec/XGALLERY.md` (data model, REST surface, roles, the private rule, errors) |
| s2 | Fable | The `xgallery` namespace and the eight `xg_*` tables in axf-data, with indexes and tests |
| s3 | Fable | Web app scaffold `apps/xgallery/` (react-ts, baked framework, settings interface, view registry) |
| s4 | Fable | FastAPI scaffold: `main.py` (health, built app, auto-mounted routes), `store.py`, `deps.py` (signed cookies) |
| s5 | Fable | Owner login: API, client and `/login` screen |
| s6 | Opus | Media API: upload, list, file and thumb with ranges, caption, delete |
| s7 | Fable | Media screens: client, `/upload`, `/m/:id`, grid |
| s8 | Opus | Albums API: list, create, edit, delete, items with the kind filter, order |
| s9 | Opus | Album screens: client, `/albums`, `/albums/:id` with the TabGroup filter |
| s10 | Opus | Private albums and share links API: privacy, links, password, unlock |
| s11 | Fable | Private album screens: share client, privacy dialog, `/s/:token` |
| s12 | Opus | Feed and posts API |
| s13 | Fable | Feed screen, post card, post composer |
| s14 | Opus | Likes and comments API |
| s15 | Fable | Likes and comments UI |
| s16 | Fable | The look: skin, light and dark themes, layout, nav, toolbar, banner; three options in UI Review |
| s17 | Fable | Console plugin shell: page, panel loader, API relay, settings, health check |
| s18 | Opus | Console panels: Media, Albums |
| s19 | Opus | Console panels: Feed, Comments moderation |
| s20 | Fable | Deploy: Dockerfile, `deploy/install-xgallery.sh`, dry run |
| s21 | Fable | Framework registration, shared assets, the CI job |
| s22 | Fable | This step: `test_e2e.py`, `conftest.py`, `smoke.spec.ts`, this report |

## Routes

Owner = needs the owner session. Grant = also open to a visitor holding a live link (and the unlock, when the album
has a password). Everything else is public.

| Route | Who | |
|---|---|---|
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | anyone | password in, session cookie out |
| `POST /api/media` | owner | multipart upload, one or more files |
| `GET /api/media?kind=&cursor=` | public | visitors: public media only |
| `GET /api/media/{id}`, `/file`, `/thumb` | public, grant | ranges on `/file`; private media is 404 |
| `PATCH /api/media/{id}`, `DELETE /api/media/{id}` | owner | caption; delete |
| `GET /api/albums` | public | owner also sees private ones, flagged |
| `POST /api/albums`, `PATCH`, `DELETE /api/albums/{id}` | owner | |
| `GET /api/albums/{id}`, `GET /api/albums/{id}/items?kind=photo\|video\|all` | public, grant | a private album is 404 |
| `POST /api/albums/{id}/items`, `DELETE …/items/{mediaId}`, `PUT …/items/order` | owner | |
| `GET`, `PUT /api/albums/{id}/privacy` | owner | private on or off, set or clear the password |
| `POST /api/albums/{id}/privacy/shares`, `DELETE …/shares/{shareId}` | owner | one more link; revoke one |
| `GET`, `POST`, `DELETE /api/albums/{id}/share` | owner | the current link; make; revoke and rotate |
| `GET /api/shared/{token}`, `POST /api/shared/{token}/unlock` | anyone with the link | title and locked or open; password in, unlock cookie out |
| `GET /api/feed` | public | the public feed, the same for the owner |
| `GET /api/posts`, `GET /api/posts/{id}` | public | owner sees hidden posts, flagged |
| `POST /api/posts`, `PATCH`, `DELETE /api/posts/{id}` | owner | |
| `GET`, `PUT`, `DELETE /api/{media\|posts}/{id}/likes` | public, grant | one like per browser |
| `GET`, `POST /api/{media\|posts}/{id}/comments` | public, grant | |
| `DELETE /api/{media\|posts}/{id}/comments/{commentId}` | owner, or its writer | |
| `PATCH /api/{media\|posts}/{id}/comments/{commentId}` | owner | hide or unhide |
| `GET /api/comments/recent` | owner | the moderation queue |
| `GET /api/health` | public | |

Screens: `/` feed, `/albums`, `/albums/:id`, `/m/:id`, `/s/:token`, `/login`, `/upload` (owner), Settings (owner).
Console: plugin `xgallery` with Overview, Media, Albums, Feed and Comments panels.

## Tables

In axf-data, namespace `xgallery`; media bytes are blobs in the same namespace. Fields a table does not name are kept
in its `extra` column.

| Table | Key | Holds |
|---|---|---|
| `xg_media` | `media/<id>` | one photo or video: kind, blob and thumb keys, size, caption |
| `xg_albums` | `albums/<id>` | title, cover, private, the password hash |
| `xg_album_items` | `album-items/<albumId>/<mediaId>` | membership and position |
| `xg_posts` | `posts/<id>` | text, dates |
| `xg_post_media` | `post-media/<postId>/<mediaId>` | a post's media and their order |
| `xg_comments` | `comments/<id>` (see finding 6) | name, text, target, hidden |
| `xg_likes` | `likes/<target>/<targetId>/<visitorId>` | one like |
| `xg_shares` | `shares/<id>` | a link: album, nonce, token fingerprint, revoked |

## Environment variables (names only; values live outside the repo)

| Name | Used by | For |
|---|---|---|
| `XGALLERY_SECRET` | app | signs the session, visitor and unlock cookies (16 characters or more) |
| `XGALLERY_OWNER_PASSWORD_HASH` | app | the owner's password hash (`python -m server.routes.auth` makes one) |
| `XGALLERY_SHARE_SECRET` | app | share link tokens; derived from `XGALLERY_SECRET` when unset |
| `AXF_DATA_URL`, `AXF_DATA_TOKEN` | app | the data store |
| `XGALLERY_DATA_NS` | app | namespace, default `xgallery` |
| `XGALLERY_PUBLIC_URL` | app | origin printed in share links |
| `XGALLERY_MAX_UPLOAD_MB` | app | per-file cap, default 256 |
| `XGALLERY_LOGIN_MAX_ATTEMPTS`, `XGALLERY_LOGIN_WINDOW_SECONDS` | app | login rate limit, default 5 in 900 s |
| `XGALLERY_OWNER_NAME` | app | name on the owner's comments |
| `XGALLERY_DIST` | app | the built web app, default `../dist` |
| `XGALLERY_URL`, `XGALLERY_SERVICE_TOKEN`, `XGALLERY_COOLIFY_UUID`, `XGALLERY_UPLOAD_MAX_MB` | console plugin | where the app is and how the console reaches it (see finding 4) |
| `XGALLERY_SMOKE_DIST`, `XGALLERY_SMOKE_PYTHON` | smoke test | optional overrides |

## Security notes

**Owner-only posting.** One account. The password is checked against a scrypt or PBKDF2 hash from the environment in
constant time; the session is an HMAC-signed cookie (HttpOnly, SameSite=Lax, Secure over https, 30 days, renewed
daily). The token's kind is part of what is signed, so a visitor cookie cannot pass as a session. Every write route
except like and comment depends on `require_owner`: tested route by route. Writes that carry an Origin from another
site are refused. Upload type comes from the bytes, never the name; files are served with `nosniff`.

**Private albums.** A private album, and media held only by private albums, answers 404 (never 403) on every route:
lists, by id, bytes, thumbnails, likes, comments. A post left with only private media leaves the feed; private media
cannot be attached to a post. A link token is 32 random bytes; the database keeps a nonce and a fingerprint, never
the token. The album password is an argon2id hash (bcrypt fallback), never returned. Unlocking sets a 24 hour cookie
bound to that link and that password: a new password voids it, a revoked link dies at once, and a link opens its own
album and nothing else. Answers given under a link are `private, no-store`, `no-referrer`, `noindex`.

**Rate limits** (in memory, per server process):

| What | Limit |
|---|---|
| Owner login, failed tries | 5 per address in 15 min, 50 overall; then 429 before the password is looked at |
| Album password, failed tries | 5 per link and address, 50 per link, 20 per address, in 15 min |
| Comments | 5 a minute and 30 an hour, per visitor and per address |
| Like changes | 60 a minute, per visitor and per address |

Comments are plain text, 2000 characters, shown as text. A honeypot field drops bots without telling them.

Open: the limits are per process and reset on restart (fine for one container); finding 4 adds a second owner
credential and needs the same care as the first.

## UI Review

**X Gallery look**, item `r-20261205-a6d320e0`, kind app, 18 shots (desktop and phone, light and dark), waiting for
Brett. Three options, each a real skin asset with its own themes, layout, nav, toolbar and banner:

| Option | Skin | In short |
|---|---|---|
| **Ember** | `xgallery-look-ember` | The mockup as built: warm near-black, ember-orange accent, cream by day, a labelled side nav, soft cards |
| **Studio** | `xgallery-look-studio` | Light first, in the Google Photos manner: white paper, neutral greys, gold for what you press, pill nav on top |
| **Cinema** | `xgallery-look-cinema` | The pictures carry it: true black, gold accent, a slim icon rail, an edge-to-edge mosaic with square corners |

Ten more X Gallery items wait there, one per screen step (shell, login, media, albums, shared album, privacy dialog,
feed, likes and comments). This step changed no screen and adds none.

## Deferred gaps

- **Android twin.** Web only. No Kotlin in this build; the Android port is on hold (Brett, Oct 21 2026). Recorded
  in the contract (`XGALLERY.md`, "Android twin: deferred gap").
- **Live room.** Its own build: he streams, anonymous viewers chat and tip through Venmo or PayPal, scheduled shows
  in his feed. Nothing of it is in xgallery@1.
- **To do before this ships:** findings 1 to 3; then finding 4 for the console panels and finding 5 once Brett picks
  a look.
