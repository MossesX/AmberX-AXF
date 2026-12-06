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

## Access

The admin pages and the admin API sit behind axHub's sign-in wall. Only share links are public: read-only,
one conversation each, marked noindex, with media served through the share token.

## Server setup

```sh
python3 -m venv .venv
.venv/bin/pip install -r apps/text-threads/server/requirements.txt
```
