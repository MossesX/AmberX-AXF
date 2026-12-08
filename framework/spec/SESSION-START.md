# Session start — `session-start@1`

**Rule (Brett, Tighten Up Watchdog review, Dec 7 2026; decisions 22, 23, 31, 39, 44, 49):** a Claude session has
**one** start. It calls `claude_session_start` before anything else and gets everything it needs to begin in one
answer; it is then **checked in**. Nothing a session used to do by hand at its start (find its agent, read the Claude
settings, look for its builds, work out which rules to load, start the recorder, put itself on the banner) is a
separate step any more.

This file is the contract. The server is the console's Claude sessions plugin; the guard that refuses writes until a
session has checked in is its own piece (see [Enforcement](#enforcement)). <!-- axf-plugin:claude-session -->

## Call

`claude_session_start` (console MCP) · `POST /api/plugins/<the Claude sessions plugin>/session-start` (REST) ·
`axf claude-session start` (CLI). Console token, like every console command.

| Field | | |
| --- | --- | --- |
| `client` | required | `voice` · `chat` · `code` · `headless` |
| `summary` | | what the session is about (300 characters) |
| `session` | | the session's own id (letters, digits, `.` `-` `_`, at most 80). None = the console makes one (`cs-…`). |
| `agent` | | a headless brief's named agent |
| `build` / `builds` | | build ids the session was started for (a headless brief's build); at most 5 |

Calling again with the same `session` (a resume) changes nothing the session has: same agent, same check-in token.
Every call is counted as a check-in.

## Answer: one bundle

```jsonc
{
  "$axf": "session-start@1",
  "session": "cs-19a…", "client": "code", "summary": "…",
  "status": "asking",            // asking | set | picked | default | ended
  "asking": true, "source": "default",
  "agent":     { "id": "…", "name": "…", "role": "…", "avatar": …, "persona": "…", "voice": "…", "intro": "…", "env": { "AXF_AGENT": "…" } },
  "settings":  { "available": true, "values": { "<key>": <value>, … }, "rev": 7 },
  "builds":    { "available": true, "items": [ { "id": "…", "number": "B-0425", "title": "…", "status": "building", "branch": "…", "pr": "…", "steps": 40, "stepsDone": 13, "updatedAt": "…", "why": "origin" } ] },
  "rules":     { "source": "files", "load": "…", "files": [ { "path": "CLAUDE.md", "what": "project rules", "exists": true, "bytes": 1234, "sha256": "…" } ], "goPass": { "changed": false, "note": "…" } },
  "recording": { "state": "starting", "name": "…", "group": "…", "message": "…" },
  "banner":    { "id": "claude:cs-19a…", "state": "running", "title": "…", "shown": true },
  "checkIn":   { "$axf": "session-checkin@1", "token": "…", "at": "…", "count": 1, "env": { "AXF_SESSION_CHECKIN": "…" }, "marker": "…/checkins/cs-19a….json" },
  "checkedIn": true, "checkedInAt": "…"
}
```

| Part | What it is | Where it comes from |
| --- | --- | --- |
| `agent` | The crew agent the session works as now: the default until Brett picks (`asking`), the brief's agent for a headless build. Unchanged from `agent-pick@1`. | the plugin's own store, the crew (`axf.crew@1`) |
| `settings` | Every Claude setting in force, as `{key: value}`. | capability `axf.claude-settings@1` |
| `builds` | The builds already started for this session, newest first, at most 20. `why`: `origin` (the build's origin names the session), `launched` (the session launched it), `running` (the pipeline runs it in this session), `named` (the session named it in `build`). A session with no id of its own has none yet. | the builds store (`builds@1`), one read, never a write |
| `rules` | The rules to load before anything else: each file with its size and SHA-256, so a session can tell that what it has is current. `source: "brief"` with no files for a headless build: its rules are in its brief. | the console's checkout |
| `recording` | Session recording at the start: `starting` (the recorder is being asked, off the request), the recorder's own answer on a later call (`asked` · `joined` · `phone-offline` · `failed`), or `off` with the reason (a headless build, the setting, no hub). | the recorder, through axHub |
| `banner` | The session's in-progress banner entry: its id, state and title. `shown: false` (with `reason`) when no banner feed is installed. | the session itself, see [Banner entry](#banner-entry) |
| `checkIn` | The check-in token, see [Check-in](#check-in). | made once per session |

**Every part answers by itself.** A part that can't be read is `available: false` (or `state: "off"`, `shown: false`)
with a `reason` in plain words, and the start still answers: a session is never refused its agent or its check-in
because another service is down.

**The go pass stays as it is.** `rules.goPass.changed` is always `false`. A session that can't reach the console at
all can't call this; it follows the go pass rule exactly as before. This contract neither reads nor writes a pass.

## Check-in

- The **token** is made once per session (24 random bytes, URL-safe), kept for the session's life, and returned only
  in the session's own start answer. No list, picker, ask or banner entry ever carries it.
- The session keeps it in **`AXF_SESSION_CHECKIN`** (`checkIn.env`), next to `AXF_AGENT`.
- The session is recorded as **`checkedIn`**: `{at, lastAt, count}` (first check-in, latest, how many starts). Every
  read of a session shows `checkedIn` (true / false) and `checkedInAt`. A session recorded before this contract has
  no check-in and reads `false` until it starts again.
- The **marker** (`session-checkin@1`): `<the plugin's data folder>/checkins/<session>.json`, mode 0600:
  `{"$axf": "session-checkin@1", "session", "client", "agent", "at", "tokenSha256"}`. It holds the token's SHA-256,
  never the token, so a guard on the console's machine can match `AXF_SESSION_CHECKIN` against it without a network
  call. It is removed when the session ends (its final booking); one left behind is dropped after 7 days.
- **Asking:** `GET …/check-in?session=<id>[&token=<token>]` (MCP `claude_session_check_in`) answers
  `{session, checkedIn, at, lastAt, count, ended}` and, with a token, `valid`. An unknown session is not an error: it
  is simply not checked in. Other console plugins ask capability `axf.claude-sessions@1` → `checked_in(session, token)`.

## Enforcement

The server records and answers; it refuses nothing by itself. What makes the start *enforced* is a guard in front of
a session's writes (a PreToolUse hook for Claude Code, the launcher for a headless build) that lets reads through and
refuses writes until one of these holds:

1. `AXF_SESSION_CHECKIN` is set and matches the session's marker (`sha256(token) == tokenSha256`), or `check-in`
   answers `valid: true` for it;
2. the console can't be reached and a go pass is in force (the go pass rule, unchanged).

A guard never asks for a token in chat and never prints one. A booking (`claude_session_book`) says whether its
session checked in (`checkedIn`), so a run that skipped the start shows on its own record.

## Banner entry

Every active session shows as in progress until it ends. The session's entry is served by capability
`axf.claude-sessions@1` → `activity()`, the open shape any banner feed reads (`{id, kind: "session", title, detail,
state, startedAt, updatedAt, finishedAt?, by}`), so no feed is named and none is needed for the start to work:

- **id:** `claude:<session>` when the id is one a Claude Code session's own hooks report under (letters, digits and
  dashes, at most 40), so both land on one row; `claude-session:<session>` otherwise.
- **state:** `running` from the start (also while Brett's agent pick is pending) · `stale` when the session has not
  been heard from for 2 hours · `done` after its final booking, then gone after an hour.
- A session is "heard from" on every start, `claude_session_agent` and `claude_session_book`.

## Ports

| Piece | Where | Status |
| --- | --- | --- |
| Server (reference) | the console's Claude sessions plugin, `server/` (`bundle.py`, `builds.mjs`) | **built** (Dec 8 2026) | <!-- axf-plugin:claude-session -->
| Write guard for Claude Code | PreToolUse hook | its own step of the same build |
| Clients (voice, chat, headless launcher) reading the bundle | each client | not yet: they keep working on the fields they already read (`agent`, `asking`, `recording`) |
| Android / Kotlin | | none needed: a console server contract, no kernel engine |

## Not yet

- The bundle lists the rules files; it does not carry their text. A session still reads them from its checkout or
  from axHub.
- `builds` matches on the session id a build's origin recorded. A build queued by voice with no session id on its
  origin is not found; the session names it in `build`.
- The marker is on the console's machine. A session on another machine is checked through `check-in`.
