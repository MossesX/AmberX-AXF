# Text thread viewer at johnny.amberxai.com: build report

Build `text-thread-viewer-johnny-amberxai-com` (Pipeline 2.0), 27 steps. Report written by step s27 on Dec 6 2026,
from a scratch merge of the pushed step branches s1 to s26. The merge is clean: no conflicts between the steps.
s25 and s26 had pushed nothing beyond main when this was written.

## Result

- The app works end to end against a real Postgres: chunked upload with a dropped and resumed chunk, import, report,
  paging, attachments, re-import, share links. 14 of 14 end-to-end checks pass.
- **One blocker, in s2's `server/main.py`:** the production entry (`uvicorn server.main:app`, the Dockerfile's
  CMD) crashes at start. `create_app()` calls `Config()`, but s1's `Config` can only be built with
  `Config.from_env()`. The fix is one line, `server/main.py:72`: `config = Config()` → `config = Config.from_env()`.
  `test_app_boots_from_environment` fails until that line is changed, and passes once it is (checked on the
  scratch merge). The file belongs to s2, so this step did not change it.

## What was built

A small private site at https://johnny.amberxai.com. Brett uploads an SMS Backup & Restore XML file, and the site
splits it into conversations and shows each one as a chat page. Only share links are public: one conversation,
read-only, noindex.

| Step | What | Where |
|---|---|---|
| s1 | Scaffold, manifest, server config (`TT_*` env) | `apps/text-threads/`, `server/config.py` |
| s2 | Server entry, router discovery, admin auth (axHub wall headers, service token, dev mode) | `server/main.py`, `server/auth.py`, `server/context.py` |
| s3 | Postgres schema and store core, imports and messages | `server/schema.sql`, `server/store.py`, `server/store_parts/imports.py` |
| s4 | Store reads: threads, message pages, search, shares | `server/store_parts/threads.py`, `server/store_parts/shares.py` |
| s5 | Streaming parser (sms, mms, RCS-as-mms, surrogate-pair emoji entities, smil skipped) | `server/parser.py` |
| s6 | Attachments out of base64 into files, Range serving, path safety | `server/media.py` |
| s7 | Conversations: participants, number normalisation, own-number inference, names, dedupe key | `server/conversations.py` |
| s8 | Import job: one at a time in the background, counts per thread and in total, only new messages added | `server/importer.py` |
| s9 | Chunked, resumable upload API and its disk store | `server/routers/uploads.py`, `server/upload_store.py` |
| s10 | Imports API and the report (claimed count vs counted, `missing`) | `server/routers/imports.py` |
| s11 | Threads API: list, open, rename, delete, pages, search, media | `server/routers/threads.py` |
| s12 | Share-link API and token / passcode / expiry logic | `server/routers/shares.py`, `server/sharing.py` |
| s13 | Public share API (token-checked on every request, noindex) | `server/routers/public.py` |
| s14 | Web app shell (React, framework controls, asset tokens) | `apps/text-threads/web/` |
| s15 | Upload page: file field, drag and drop, chunked resumable uploader, progress | `web/src/upload/`, `web/src/views/Upload.tsx` |
| s16 | Threads list (shared grid) with rename, delete, share actions | `web/src/threads/`, `web/src/views/Threads.tsx` |
| s17 | Imports list and import report page | `web/src/imports/`, `web/src/views/Imports.tsx`, `ImportReport.tsx` |
| s18 | Share dialog: create, copy, expiry, passcode, revoke | `web/src/share/` |
| s19 | Thread page: bubbles, sender names, Eastern times, day dividers, paging on scroll | `web/src/thread/`, `web/src/views/Thread.tsx` |
| s20 | Inline photos, video, audio (lazy) and the full-size lightbox | `web/src/thread/media/` |
| s21 | Search in a thread and jump to a date | `web/src/thread/search/` |
| s22 | Shared (signed-out) page with passcode unlock | `web/src/shared/`, `web/src/views/Shared.tsx` |
| s23 | Docker image, compose (app + its own Postgres), VPS installer | `apps/text-threads/Dockerfile`, `docker-compose.yml`, `deploy/install-text-threads.sh` |
| s24 | Console plugin "Text Threads" (list, share links, same actions, voice / MCP commands) | `apps/console-web/plugins/text-threads/` <!-- axf-plugin:text-threads --> |
| s27 | Backup generator, end-to-end test, `test.sh`, this report | `server/tests/make_backup.py`, `server/tests/test_end_to_end.py`, `apps/text-threads/test.sh` |

## Routes

Web pages (one React app, served by the same server):

| Page | Who |
|---|---|
| `/` home, `/upload`, `/imports`, `/imports/:id` (report), `/threads`, `/threads/:id` | admin (behind the wall) |
| `/s/:token` shared conversation | public, `X-Robots-Tag: noindex, nofollow` |

Admin API (axHub sign-in wall, admins only; or `Authorization: Bearer $TT_ADMIN_TOKEN` for server-to-server):

| Method and path | What |
|---|---|
| `POST /api/uploads` | start or resume an upload `{filename, size, fingerprint}` → `{id, chunkBytes, received, totalChunks}` |
| `PUT /api/uploads/{id}/chunks/{n}` | one chunk, raw body; counted only when it arrives whole |
| `GET /api/uploads/{id}` | what has arrived |
| `POST /api/uploads/{id}/complete` | join the chunks, start the import → `{importId}` |
| `DELETE /api/uploads/{id}` | drop an unfinished upload |
| `GET /api/imports`, `GET /api/imports/{id}` | imports; one import's report (SMS, MMS/RCS, attachments, new, per thread, claimed, missing) |
| `GET /api/threads`, `GET /api/threads/{id}` | threads (name, numbers, count, first/last date, media size, share state) |
| `PATCH /api/threads/{id}` `{name}` | rename |
| `DELETE /api/threads/{id}` | delete the thread and its files |
| `GET /api/threads/{id}/messages?before=&after=&around=&limit=` | a page of messages |
| `GET /api/threads/{id}/search?q=` | search in the thread |
| `GET /api/threads/{id}/media/{attachmentId}` | an attachment (Range supported) |
| `POST /api/threads/{id}/shares` `{expiresAt?, passcode?}` | new share link (replaces the thread's live one); the token is shown once |
| `GET /api/shares`, `DELETE /api/shares/{id}` | list links (live / expired / revoked); revoke at once |
| `GET /api/health` | health |

Public API (no sign-in; the token is checked on every request; noindex, private cache):

| Method and path | What |
|---|---|
| `GET /api/share/{token}` | the conversation's name and counts (no id, no numbers) |
| `POST /api/share/{token}/unlock` `{passcode}` | passcode links: sets an HttpOnly cookie; wrong tries are rate-limited |
| `GET /api/share/{token}/messages`, `/search` | that one conversation only |
| `GET /api/share/{token}/media/{attachmentId}` | only that conversation's attachments |

Console: plugin "Text Threads" under `/api/plugins/text-threads/…` <!-- axf-plugin:text-threads --> (threads, messages,
rename, delete, create share, shares, revoke, imports, report, settings), each one a plugin command, so voice and MCP can
drive it.

## Public and private

- Behind axHub's sign-in wall (Traefik forwardAuth, admins only): every page and API above except the share routes.
  The app also checks axHub's signature on the wall headers itself, so another container on the Docker network
  can't get past the proxy by forging them.
- Public: `/s/`, `/api/share/`, and `/assets/` (the JS and CSS the share page needs). An unknown, revoked or expired
  token is a 404 on the next request.
- Uploaded backups and extracted media live in `~/hub/data/text-threads` (mode 0700). That folder is outside every
  web folder and is only reached through the media routes above, after the admin or token check.

## Deploy

On the VPS, as root, from the repo checkout once this build is merged:

```
bash /opt/axf/deploy/install-text-threads.sh            # install or update, safe to re-run
bash /opt/axf/deploy/install-text-threads.sh --check    # health, wall and share-link checks only
```

The script makes the private folders and generates the secrets (`/etc/axf/text-threads/app.env`, 0600). It writes
the Traefik labels (the wall router, the public share router, http → https), builds the image, starts the app and
its own Postgres, waits for health, and prints the DNS state. HTTPS (letsencrypt) starts once the A record resolves.

## Tests

Run everything: `node framework/cli/agent-slots.mjs heavy -- bash apps/text-threads/test.sh` (server tests, web
npm ci, typecheck, unit tests and build, console plugin tests). Set `TT_TEST_DATABASE_URL` for the store and
end-to-end tests. Without it they are skipped and say so.

Results on the scratch merge of s1 to s26, with a throwaway Postgres 16:

| Part | Result |
|---|---|
| Server tests, steps s2 to s13 | 284 passed |
| End-to-end (`test_end_to_end.py`) | 14 passed, 1 failed: `test_app_boots_from_environment`, the `main.py` blocker above |
| End-to-end at load size (8,000 SMS, 600 MMS, 10 threads, 200 KB attachments, 1 MB chunks) | 14 passed in 71 s |
| Web typecheck | pass |
| Web unit tests (5 files) | pass |
| Web build | pass (one 1.6 MB JS chunk: a size warning only) |
| Console plugin: server self-test | 64 checks passed |
| Console plugin: lifecycle check | clean |

What the end-to-end test proves, over real HTTP:

- A generated backup is uploaded in 64 KB chunks. One chunk is cut off halfway and the connection drops.
  `complete` is refused (409). The resume with the same fingerprint gets the same upload, which lists only the
  chunks that arrived whole, and only the missing ones are sent again.
- The report counts every SMS and every MMS/RCS row (RCS rows included), equal to the file's `count=""`, with
  `missing` 0. Attachments and every per-thread count match, for one-to-one and group threads.
- Thread names come from contact names, or numbers when there is no contact.
- A thread pages backwards and forwards through every message in order. Text with emoji entities, `&`, quotes and
  newlines decodes exactly. Group messages name their sender. Jump-to-date and search find the right message.
- Every attachment is served byte for byte, and Range answers 206. Another thread's attachment through this
  thread's URL is a 404.
- A longer backup of the same phone adds exactly the new messages, with no duplicates and no new threads.
- A backup that claims 9 more messages than it holds shows `missing: 9`.
- Signed out, every admin route is a 401. A share link opens that one conversation (noindex, no thread id or numbers)
  and serves its media. It answers 404 for another thread's media, and 404 once revoked, replaced or expired. A
  passcode link stays locked without the passcode.

`server/tests/make_backup.py` writes a realistic backup of any size:
`python3 make_backup.py out.xml --sms 20000 --mms 3000 --threads 25 --attachment-kb 220` gives about 445 MB in about
5 s. `--lie N` claims N more messages than the file holds.

## Gaps found

- **Blocker:** the `server/main.py` start-up crash above. Fix it before deploying.
- The console plugin can't reach the service yet. The plugin calls the service with `TT_ADMIN_TOKEN`, but
  `install-text-threads.sh` doesn't generate that token. To fix: generate it into `app.env`, then put the same value
  into the console's environment as `AXF_TEXT_THREADS_TOKEN`. The plugin's `serviceUrl` also needs a route that
  doesn't go through the wall (the internal Docker address); the public URL answers it with a sign-in redirect,
  which the plugin reports as a 502.
- `TT_OWN_NUMBERS` is not set by the installer. The importer works out Brett's own number from the backup, which
  worked in every test. If his threads come out split wrong, set it in `/etc/axf/text-threads/app.env` and re-import:
  nothing is duplicated.

## What still needs Brett

1. **Sign in to Hostinger again** (the connector's session has expired). Then the A record can be made: name
   `johnny`, type A, value = the VPS IP (the install script prints it), in the amberxai.com zone. Check with
   `bash /opt/axf/deploy/install-text-threads.sh --check`; HTTPS starts by itself once it resolves.
2. **The final acceptance test: his real 400 MB+ backup, from his phone.**
   1. On the phone, sign in to axHub, open https://johnny.amberxai.com/upload and pick the SMS Backup & Restore
      XML file, or drop it on the page. Mobile data is fine. If the connection drops, open the page again and pick
      the same file: it carries on where it stopped.
   2. **Report:** open Imports → the new import. Wait for "done". "SMS" plus "MMS/RCS" must equal the count the
      backup claims, so "missing" must be 0. Check the per-thread rows look right.
   3. **A thread with pictures:** open Threads → a conversation with photos. His messages are on the right and
      theirs on the left, times are Eastern, with day dividers. Photos load as he scrolls, and tapping one shows it
      full size. Videos and audio play. Scroll back to the start, try search, and jump to a date.
   4. **Signed-out share link:** on that thread, Share → create → copy the link. Open it in a private window, or on
      a phone that is not signed in. Only that conversation shows, pictures included. Revoke the link, reload it:
      the page now says the link is not found.
