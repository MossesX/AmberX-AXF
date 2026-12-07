# Text Threads

A small private site at <https://johnny.amberxai.com>. Brett uploads a text-message backup (the XML file
written by the Android app SMS Backup & Restore); the server splits it into conversations and each one opens
as a chat-style page. An admin area lists every import and thread, and any single thread can be shared with
a link.

## Layout

| Path | What it is |
| --- | --- |
| `project.manifest.json` | The project manifest (`project-manifest@1`). |
| `server/` | The API, a FastAPI app (Python): chunked upload, the streaming importer, threads, share links, media. |
| `web/` | The site, a React app built on AXF: upload, admin and thread pages. |
| `_claude/` | Claude's rules, instructions and memory for this project. |

## Data

Nothing the site stores lives in the repo or in a folder a web server serves directly.

- **Postgres** holds imports, threads, messages, attachment records and share links (`TT_DATABASE_URL`).
- **A private data folder** holds the files (`TT_DATA_DIR`, default `~/hub/data/text-threads`):
  - `uploads/`: uploaded backup files and the chunks of uploads in progress.
  - `media/`: photos, videos, audio and other attachments pulled out of a backup.

Media is only ever sent by the API, after the admin sign-in or a valid share token.

## Configuration

`server/config.py` reads everything from the environment.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TT_DATA_DIR` | `~/hub/data/text-threads` | Private data folder; `uploads/` and `media/` live under it. |
| `TT_DATABASE_URL` | none | Postgres connection string. Required to run. |
| `TT_PUBLIC_URL` | `https://johnny.amberxai.com` | Public base URL; share links are built on it. |
| `TT_CHUNK_BYTES` | `5242880` (5 MB) | Size of one upload chunk. |
| `TT_OWN_NUMBERS` | none | Optional comma list of Brett's own numbers, so his side of a thread is recognised. |
| `TT_WALL_HUB` | none | axHub's base URL (the installer sets it). The web app offers the hub's sign-in page to a person the wall let through who is not an admin here. |

## Access

The admin API (`/api/…`, everything but `/api/share/…`) sits behind axHub's sign-in wall, and the server checks the
wall's signature again on every request. The page shell (the built web app: no data) answers without the wall, so a
visitor who is not signed in gets the splash and nothing else: the name, that the viewer is private, and Sign in. The
web app mounts no menu and no screen until `GET /api/session` says the visitor is a hub admin.

Sign in is a visit to `/api/session/signin?next=<page>`: the wall sends a signed-out browser to the hub's sign-in and
back, and the server passes it on to the page it asked for. The session states the server tells apart (`admin`,
`not-admin`, `unverified`, `signed-out`) are described in `server/auth.py`; `unverified` means the app's wall secret
is not the hub's, which `deploy/install-text-threads.sh --check` tests.

Share links are public: read-only, one conversation each, with media served through the share token. A link that is
wrong, expired or turned off shows the same splash. Every answer is marked noindex.

## Server setup

```sh
python3 -m venv .venv
.venv/bin/pip install -r apps/text-threads/server/requirements.txt
```
