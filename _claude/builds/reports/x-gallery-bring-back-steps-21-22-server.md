# X Gallery: bring back steps 21 and 22 with the server tests passing

Build `x-gallery-bring-back-steps-21-22-server` (Pipeline 2.0), Dec 6 2026. Five steps, one PR.

**Result:** steps s21 and s22 are back, with the server test that failed CI now passing. On a scratch merge of all
four code steps on top of main, every check in the CI job "X Gallery (React/TS) + Python API" passes: re-bake,
typecheck, build, and pytest (133 of 133, two clean runs in a row). The browser smoke passes 5 of 5, and the four
framework checks pass.

## Why PR #1105 was reverted

PR #1105 (`lander/x-gallery-photo-video-gallery-app-2-4`, steps s21 "register the app with the framework and CI" and
s22 "end-to-end API test, browser smoke and the build report") was merged into main as `074542df` at 9:01 PM ET on
Dec 5 2026, before its CI finished. Brett ordered it by voice at 8:59 PM ET: merge it, test it, undo it if it fails.
CI run 47595236729 on the same code (head `e97d5caf`) failed in the job "X Gallery (React/TS) + Python API", step
"X Gallery server tests (pytest)". The step before it, "Re-bake the framework into X Gallery, typecheck and build
it", passed. PR #1107 (`revert/x-gallery-pr-1105`, merge `71b905e2`, revert commit `d2919284`) took the merge back
out, so main kept X Gallery steps 1 to 20.

The failure was known before the merge. The s22 build report
(`_claude/builds/reports/x-gallery-photo-video-gallery-app-2.md`) listed it as finding 2 and said the CI job would go
red. The fix touched files outside s22's list, so s22 wrote it up and didn't make it.

## The exact pytest failure (run 47595236729, job 145910672118)

```
.....................................................F.................. [ 54%]
.............................................................            [100%]
=================================== FAILURES ===================================
_____________ test_app_addresses_serve_the_web_app_on_a_cold_load ______________

gallery = <conftest.Gallery object at 0x7ff693540f20>
tmp_path = PosixPath('/tmp/pytest-of-runner/pytest-0/test_app_addresses_serve_the_w0')
monkeypatch = <_pytest.monkeypatch.MonkeyPatch object at 0x7ff6935407a0>

    def test_app_addresses_serve_the_web_app_on_a_cold_load(gallery, tmp_path, monkeypatch):
        ...
        for path in ("/", "/albums", f"/albums/{album['id']}", "/m/0123456789abcdef", "/login", "/upload", f"/s/{token}"):
            r = visitor.get(path)
            shown = path.replace(token, "<token>")
>           assert r.status_code == 200, f"GET {shown} -> {r.status_code}: the link the owner gives out does not open the app"
E           AssertionError: GET /s/<token> -> 404: the link the owner gives out does not open the app
E           assert 404 == 200
E            +  where 404 = <Response [404 Not Found]>.status_code

tests/test_e2e.py:443: AssertionError
=========================== short test summary info ============================
FAILED tests/test_e2e.py::test_app_addresses_serve_the_web_app_on_a_cold_load - AssertionError: GET /s/<token> -> 404: the link the owner gives out does not open the app
1 failed, 132 passed, 1 warning in 6.52s
##[error]Process completed with exit code 1.
```

(`gh run view --log-failed` returned nothing for this run. The log above came from the job logs API:
`gh api repos/<repo>/actions/jobs/145910672118/logs`.)

## Cause and fix

**Cause.** The server has a catch-all route, `web()` in `apps/xgallery/server/main.py`. When a path names a file
under `dist/`, it serves that file. When it doesn't, it serves `index.html` so client-side routes work. One exception
existed: a path with a file suffix that matched no file got a 404 ("a missing file is a 404, never the app shell").
A private album link is `/s/<shareId>.<mac>`, and the dot gives that path a suffix. So a share link opened cold
(typed in, or followed from a message) got `{"detail":"Not found"}` instead of the app. Inside an already-loaded app
the screen worked, because the client router handles it. This was the one failure of private albums nobody would see
until the owner sent a link out.

**Fix** (step s3, commit `68ba7643`): the suffix rule now skips client routes that carry a dotted token. A new
constant, `CLIENT_TOKEN_ROUTES = ("s/",)`, holds those routes, and the check is now
`if Path(path).suffix and not path.startswith(CLIENT_TOKEN_ROUTES)`. A missing `/assets/x.js` or `/favicon.png` is
still a 404. No test was skipped, marked xfail, deleted or weakened. `conftest.py` and `test_e2e.py` are
byte-identical to s22's.

## What was brought back

| Part | Step | What |
|---|---|---|
| CI job | s1 (`53e0227c`) | Job `xgallery` "X Gallery (React/TS) + Python API" in `.github/workflows/android.yml`: re-bake `src/axf`, `npm ci`, typecheck, build, then `pip install -r requirements.txt` and `python -m pytest tests -q` in `apps/xgallery/server`. Identical to #1105's job. Also its place in close-ci-errors. |
| Framework registration | s1 | Catalog item `m.app.xgallery` (status `partial`), `apps/xgallery` listed in `framework/schemas/shared-assets.json`, `tracker.json` regenerated |
| API | s3 (`68ba7643`) | The server fix above. `tests/conftest.py` (in-memory store harness, owner and visitor clients) and `tests/test_e2e.py` (15 end-to-end tests: login, media, albums with kind filter, private albums and share links with password, feed, likes, comments, cold loads of every app address). s21 had no server changes. |
| Console screen | s2 (`aff5d7d7`) | Nothing to re-apply. s21, s22, the #1105 merge and its revert touch no file under `apps/console-web/`. The X Gallery console plugin (`apps/console-web/plugins/xgallery`: page, API relay, settings, health check, help, and the Media, Albums, Feed and Comments panels) came with steps s17 to s19 and is intact on main. s2 checked it: console typecheck, check-theme, check-controls, check-console-control and plugin-lifecycle all clean; `plugins/xgallery/test.py` 48 checks passed. |
| Web app and smoke | s4 (`05a2aef0`) | Shared assets baked at `src/axf/assets`, the app's own assets kept in `src/assets` (this resolves #1105's finding 3, the s16/s21 asset-location conflict). `main.tsx` loads baked, own and override assets in that order. `axf.lock.json` and the baked `shared-assets.json`. `tests/smoke.spec.ts` (the Playwright browser smoke, 5 tests). The original build report with a follow-up note. |
| Albums fix | s4 | #1105's finding 1, the Albums screens crash: `src/api/albums.ts` now reads `url`, `thumbUrl` and `duration` (seconds), which is what the server sends, and counts the add-items answer from its id lists. With finding 2 open as well, 4 of the 5 smoke tests failed. |

Not brought back: s21's one-line additions to `CLAUDE.md` (the `xgallery/` line in the app tree) and
`_claude/rules/RULES.md` ("ten" to "eleven" project manifests). They are docs only, and this build has no docs steps.

## Test results

All runs were in a clean environment: `AXF_DATA_DIR` unset, no hub mounts, a fresh `HOME`, no pytest cache,
Python 3.12 with `server/requirements.txt`.

| Check | Before: main (#1105 reverted) | Before: #1105 code (`074542df`) | After: scratch merge of s1 to s4 on main `f5b86bae` |
|---|---|---|---|
| Re-bake, typecheck, build (CI step 1) | (no X Gallery CI job) | pass (CI and local) | **pass** (`tsc` clean, `vite build` OK; chunk-size warning only) |
| Server pytest (CI step 2) | 118 passed (no e2e tests) | **1 failed, 132 passed** (CI; same locally) | **133 passed** twice in a row; `-k cold_load` passes with `AXF_DATA_DIR=off` |
| Browser smoke, `tests/smoke.spec.ts` (not in CI) | (absent) | 1 passed, 4 failed per the s22 report (findings 1 and 2) | **5 of 5** (Playwright 1.62.1, chromium, desktop and phone) |
| `axf.mjs validate apps/xgallery` | | | **valid**, 644 assets (warning only: no `public/` dir) |
| `project.mjs validate --all` | | | **pass**, `apps/xgallery` 0 errors 0 warnings |
| `tracker.mjs --check` | | | **pass** |
| `framework/spec/check-json-data-writes.mjs` | | | **pass**: 209 direct JSON writes in 109 files, none new |
| `shared-assets.mjs check` | | | **pass**: 4 apps ship all 584 shared assets, no own copies |

The four code steps merged with no conflicts. The scratch merge was made in a separate worktree and is not committed
anywhere.

Note on the bake: CI's re-bake rewrites four baked files (`core/data-store.mjs`, `core/pipeline-status.mjs`,
`schemas/data-store.json`, `schemas/data-store-paths.json`; 53 lines). The framework changed on main after X Gallery
was baked (the build `aside` mark and new data-store paths). CI re-bakes before building, so the job is not affected.
`axf validate` on the re-baked tree warns "baked file modified" for these four files. It is clean on the committed
tree. A future step that re-bakes X Gallery and commits the result will clear it.

## What is left for go-live on xgallery.amberxai.com

`sudo bash deploy/install-xgallery.sh --check` (read-only), run on the VPS on Dec 6:

- Coolify proxy: running.
- DNS: `xgallery.amberxai.com` points to 31.97.13.252 (this server). Done.
- **Not ready:** no `AXF_DATA_URL` / `AXF_DATA_TOKEN` for the gallery. `deploy/install-data.sh` (service `xgallery`)
  has not been re-run since X Gallery was added, so `/root/hub/data/axf-data/conf/env/xgallery.env` does not exist.
- Owner password hash: not set yet.

In order:

1. Land this build's PR with CI green.
2. Re-run `sudo bash deploy/install-data.sh` so it writes `conf/env/xgallery.env` (namespace `xgallery` only).
3. Write the expected state (expected-state@1), then run `sudo bash deploy/install-xgallery.sh`. It builds the image,
   starts the container behind Traefik with Let's Encrypt, waits for `/api/health`, logs the deploy and installs the
   5-minute cron.
4. Brett sets the owner password once: `docker run --rm -it xgallery:latest python -m server.routes.auth`, then
   `XGALLERY_OWNER_PASSWORD_HASH='…' sudo bash deploy/install-xgallery.sh`.
5. Brett picks the look in UI Review (item `r-20261205-a6d320e0`: Ember, Studio or Cinema). The pick is then set as
   the defaults in `apps/xgallery/axf.manifest.json` (#1105 finding 5). Until then the app runs on the framework
   defaults.
6. The console panels' owner actions need a bearer path (#1105 finding 4, still open). The console plugin sends
   `Authorization: Bearer $XGALLERY_SERVICE_TOKEN`, but `deps.py` only accepts the owner session cookie. Delete,
   make private, revoke link, hide or delete a comment, and `/comments/recent` will answer 401 from the console. The
   fix is small but needs a decision: `require_owner` accepts a service token (env only, constant-time compare). The
   public site and the owner's own login don't depend on it.
7. After launch: set `m.app.xgallery` to `built` in `framework/catalog/status.json` and run `tracker.mjs`.

Smaller open items from #1105 that don't block launch:

- The browser smoke is not in CI, and `@playwright/test` is not in `package.json`.
- Pillow and ffmpeg are not on this VPS. Thumbnails and posters were only exercised in CI and in the image.
- Comment storage path vs the `xg_comments` table.
- Media 404 vs album 401 when a private album is locked.
- Tap-to-confirm on public toolbars on phones.
- Album tabs are 25 px tall on phones.
