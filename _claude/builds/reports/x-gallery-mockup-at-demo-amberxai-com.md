# X Gallery mockup at demo.amberxai.com: build report

Build `x-gallery-mockup-at-demo-amberxai-com` (Pipeline 2.0), 15 steps. Report written by step s15 on Dec 4 2026,
from a scratch merge of all fourteen other step branches (s1 to s14) as pushed at 3:36 AM UTC. The merge is clean:
no conflicts between the steps.

## What was built

A clickable mockup of the new X Gallery: a static React app in `apps/xgallery-mockup`, built by Vite and published
to demo.amberxai.com. It has sample content and nothing real behind it: no server, no accounts, no real streaming,
no real payments. It is where Brett and Claude settle the look and the specs before the full app
(plan `x-gallery-app-photo-video-gallery`, xgallery.amberxai.com) is built. It replaces the earlier plan
"X Gallery demo at demo.amberxai.com", which was a working demo with a server.

| Step | What | Where |
|---|---|---|
| s1 | Scaffold and shell: hash router, screen discovery by folder, header, light / dark switch, `xg-gallery` layout and nav (side nav on desktop, bottom nav on a phone) | `src/App.tsx`, `src/shell/` |
| s2 | Colour themes `xg-dark` (default) and `xg-light`, style theme `xg-style`, plus `xg-pill` button, `xg-card` container, `xg-segmented` tab group, `xg-day-night` theme switch | `src/assets/` |
| s3 | Avatars (Brett's and 12 anonymous ones), AmberX logos, `Avatar` and `Logo` components | `public/avatars/`, `public/logos/`, `src/look/` |
| s4 | Typed sample data (26 photos, 14 videos, 6 albums, 6 posts, shows, live chat, the profile) and generated placeholder art | `src/sample/`, `public/sample/`, `scripts/make-sample.mjs` |
| s5 | Feed | `src/screens/feed/` |
| s6 | Library (by date, photo / video filter, albums) | `src/screens/library/` |
| s7 | Item: one photo or video, mock player, comments, prev / next | `src/screens/item/` |
| s8 | Live room: mock stream, live chat, chat name with no account | `src/screens/live/` |
| s9 | Tips: Venmo / PayPal mock tip bar, tip dialog, tip lines in chat | `src/tips/` |
| s10 | Shows: on now, upcoming with "Remind me", past | `src/screens/shows/` |
| s11 | Profile: banner, avatar, stats, Posts / Media / Shows tabs | `src/screens/profile/` |
| s12 | Mock owner login (localStorage flag, nothing checked) | `src/owner.ts`, `src/screens/login/` |
| s13 | Archive script for the old demo | `deploy/xgallery-mockup/archive-old-demo.sh` |
| s14 | Publish workflow (`xgallery-mockup-site` branch) and the VPS installer for demo.amberxai.com | `.github/workflows/xgallery-mockup.yml`, `deploy/xgallery-mockup/install.sh` |
| s15 | `scripts/check-mockup.mjs`, wired into the publish workflow after the build; this report; UI Review shots | |

## Screens

Seven routes, all resolving to a built screen folder:

| Route | Screen | In nav |
|---|---|---|
| `#/feed` (default) | Feed | yes |
| `#/library` | Library and albums | yes |
| `#/live` | Live room | yes |
| `#/shows` | Shows | yes |
| `#/profile` | Profile | yes |
| `#/item/<id>` | One photo or video | no |
| `#/login` | Owner login (mock) | no |

These cover the five screens of the Design canvas "X Gallery UI previews" (phone feed, phone library, phone single
video, desktop library and albums, phone live room) and add Shows, Profile and the mock login.

## What was taken from the old demo

Only the look, as Brett asked ("I just want like the way it looks, like the avatars, the profile"):

- The visual style: the warm dark surfaces and ember-orange accent, carried into `xg-dark` / `xg-light` / `xg-style`.
- The avatars: Brett's photo and the anonymous set, with the old demo's name hash so the same name always gets the
  same face, the accent ring for the signed-in user and the live ring.
- The profile: banner, round avatar, name and handle, stats row and tabs.

Nothing else: no code, no data, no server parts. Nothing from xchat or the old xGallery.

## Where the old files are archived

Not archived yet. s13 wrote `deploy/xgallery-mockup/archive-old-demo.sh`, which mirrors `/opt/axp-demo/html` into the
private repo `MossesX/axp-demo-archive`, then clones it back and checks the file count and every SHA-256. The run
stopped at creating the repo: the token broker has no GitHub App user authorization, and the fallback token gets
HTTP 403 on repo creation. Nothing was created or pushed and `/opt/axp-demo/html` is untouched (the repo still did
not exist when this report was written). To unblock: authorize the GitHub App (console: Settings > Plugins > GitHub >
Authorize) or create the empty private repo `MossesX/axp-demo-archive` by hand, then run
`bash deploy/xgallery-mockup/archive-old-demo.sh` as root on the VPS (safe to re-run). Do this before
`deploy/xgallery-mockup/install.sh` points demo.amberxai.com at the mockup.

## Checks

Run on the combined tree described at the top.

| Check | Result |
|---|---|
| `node apps/xgallery-mockup/scripts/check-mockup.mjs` | pass: 7 screen folders with a default export and meta; 7 / 7 routes resolve; 54 app files and the built bundle have no network calls or outside URLs (the only `fetch(` in the bundle is Vite's same-origin modulepreload polyfill, which is allowed); 40 items, 6 posts, 6 albums, 60 item references all resolve, media and avatars present; `xg-dark`, `xg-light`, `xg-style` valid against `framework/schemas/asset-types.json` |
| `axf validate apps/xgallery-mockup` | pass: 613 assets valid |
| `project.mjs validate --all` | pass: 0 errors, 0 warnings for every app, `xgallery-mockup` included |
| `check-theme.mjs` | `src` passes: 33 files, theme-conformant. Run on the whole app folder it reports 11 literal colours, all in `scripts/make-sample.mjs`, the generator that writes the placeholder SVG art (the colours are the art itself, not UI) |
| `check-controls.mjs` | pass |
| `check-toolbars.mjs` | pass (17 files) |
| `check-chrome-assets.mjs` | pass (17 files, 0 left over) |
| `npm run build` (`tsc --noEmit && vite build`) | **fails at tsc**: 2 errors in `src/sample/index.ts` lines 120 and 121 (`randomNames[...]` and `COMMENT_TEXTS[...]` are `string \| undefined` under `noUncheckedIndexedAccess`). `vite build` on its own succeeds (one 1.4 MB JS chunk) |
| Screenshots | 28 shots: 7 screens × phone (S26 Ultra width, 412 CSS px at DPR 2) and desktop (1440 × 900) × light and dark. No page errors. Outside requests were blocked during capture; the only one attempted was the Google Fonts link in `index.html` (gap 7) |

UI Review: the shots are waiting for Brett, one item per screen, in group
"x-gallery-mockup-at-demo-amberxai-com - Dec 4 3:34 AM". The first login item (`r-20261204-51056249`) was shot from
s12's working copy before it was pushed; `r-20261204-67917904` in the same group is the pushed login screen and
replaces it. The other six screens were re-shot from the final tree and still show what their items show.

CI: `.github/workflows/xgallery-mockup.yml` runs `check-mockup.mjs` straight after `npm run build`, so a failing
check stops the publish. It runs after the build so it also scans the built bundle.

## Known gaps

1. **The build fails the typecheck** (s4, `src/sample/index.ts:120-121`). Until it is fixed the publish workflow
   stops at Build and nothing reaches demo.amberxai.com. Fix: `?? ''` on the two index reads, or a non-null
   assertion.
2. **The old demo is not archived** (s13, see above). It needs the GitHub token fixed first.
3. **The live avatar is drawn huge**: on Feed (phone, live banner) and Shows (desktop, "On now" card) the
   `Avatar` with `live` renders Brett's photo far larger than its size and over the text. The cause is in the
   live variant in `src/look/Avatar.tsx` / `look.css` (s3), not in the screens.
4. **The profile identity is mixed**: the sample profile is "Amber Rae / @amberrae" (s4) with a placeholder avatar on
   posts, while the Profile header and live ring show Brett's photo. Pick one: Brett's name and avatar, or a sample
   persona everywhere.
5. **Profile post tiles in light mode**: the caption over the image is dark text on a dark scrim and hard to read.
6. **The header has no title on desktop**, only the small logo mark and the theme switch.
7. **`index.html` loads Google Fonts** (template default). It is outside `src` so the offline check does not cover
   it, and `xg-style` uses Segoe UI / system fonts anyway. Drop the font links so the mockup makes no outside requests
   at all.
8. **Sample media paths are site-absolute** (`/sample/...`) while Vite uses `base: './'`. Fine at the root of
   demo.amberxai.com; it breaks if the mockup is ever served from a sub-path or from the `build:single` file.
9. **Baked framework data has outside URLs** (stock link and xlayout assets in `src/assets`, e.g. amberxai.com,
   github.com). They are data, not requests, and the check skips stock assets that match `framework/assets`.
10. **`check-theme.mjs` flags `scripts/make-sample.mjs`** when it is pointed at the whole app folder (11 literal
    colours in generated SVG art). Point the check at `src`, or have the scanner skip `scripts/`.
11. **The checks have not run on the real merge.** They ran on a scratch merge of the step branches; the publish
    workflow runs `check-mockup.mjs` for real once the lander's PR is on main.
12. **The bundle is one 1.4 MB chunk** (gzip 400 kB), mostly the baked framework. Acceptable for a mockup.
