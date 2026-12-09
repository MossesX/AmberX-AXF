# Claude sessions (agent-pick@1, session-start@1)

Every Claude session (voice and chat Amber, Claude Code, headless builds) works **as** a crew agent Brett assigns
(Brett, Nov 3 2026). Built on Opus (orchestrator build `agent-pick`, Urgent profile).

## How a session runs as an agent

1. **Start:** the session calls `claude_session_start` first (MCP; REST `POST /api/plugins/claude-session/session-start`;
   CLI `axf claude-session start --client code --summary "…"`) with `client` (voice | chat | code | headless),
   `summary`, optional `agent` (a headless brief's named agent), `session` (its own id) and `build` (a headless
   brief's build id). The answer is one bundle (see **One enforced session start** below); its `agent` is the agent
   to work as now: id, name, avatar, persona / voice notes, `intro` and `env.AXF_AGENT`.
2. **Ask:** with **Ask me every session** on (default), Brett gets the agent picker as a console pop-up, a bell item
   and one held axHub approval (`axf.claude_session_answer`, which reaches his phone through the AmberX app).
   Approving it on axHub = the default agent; picking another agent happens in the console pop-up. Until he answers
   (or for 30 minutes, then it lapses), the session is the **default agent**. Headless builds keep their brief's
   agent with no prompt unless **Ask for headless too** is on.
3. **Who am I:** `claude_session_agent {session}` answers the agent now and `asking` while Brett's pick is pending.
   The session introduces itself by the agent's name and follows its persona / voice notes.
4. **Booking:** `claude_session_book {session, usd, usage?, model?, summary?, commits?, branch?, build?, final?}` puts
   the session's cost, time and commits on the agent's card as a `job` run of type `agent-session` (Agent swarm,
   capability `axf.crew@1`); `final: true` closes it and posts the report in the group chat. A session that never
   started books by `agent` (its `AXF_AGENT`).

Only Brett answers an ask: his own signed-in click in the console, or the axHub approval carrying the ask's ticket.
Tickets are never shown to a session.

## Where it shows

- **Picker** (`claude.picker` dialog; context menu **Choose Claude's agent…** everywhere, Plugins menu, settings):
  every agent with avatar, Working / Idle, current job, today's cost, hours, pay, rating; tap a row for every stat
  (jobs, success / fail, average cost and time, recent runs, write-ups, raises, persona / voice) and links to the
  card, history, Session browser, Terminal and group chat. One tap on **Pick** picks.
- **Assign to Claude:** under every crew card and on the profile (slot `swarm.agent.actions`), and in the agent
  right-click menu (context target `agent`, from crew-live's `AgentAvatar`).
- **Settings → Plugins → Claude sessions:** Claude agent (the default), Ask me every session, Ask for headless too,
  recent sessions.

## Commands (declared once: REST + MCP + CLI through plugin-commands@1)

| MCP | REST | What |
|---|---|---|
| `claude_session_start` | `POST /session-start` | start a session: one bundle and a check-in token |
| `claude_session_check_in` | `GET /check-in` | did this session check in (read) |
| `claude_session_agent` | `GET /agent` | who this session is (read) |
| `claude_session_book` | `POST /book` | book cost / time / commits on the agent's card |
| `claude_session_answer` | `POST /answer` | Brett's pick (his click or the axHub approval only) |
| `claude_session_assign` | `POST /assign` | Assign to Claude (the default agent) |
| `claude_session_persona` | `PUT /persona` | an agent's persona / voice notes |
| `claude_session_agent_settings(_set)` | `GET/PUT /agent-settings` | the settings |
| `claude_session_picker`, `claude_session_asks` | `GET /picker`, `GET /asks` | picker rows, waiting asks |

No model is ever called (test: `python3 apps/console-web/plugins/claude-session/test.py`).

## Files and lifecycle

- Code: this folder. Data: `.axf-console/plugins/claude-session/agent-pick.json` (settings, personas, sessions;
  `AXF_CLAUDE_DIR` moves it) and `checkins/<session>.json` next to it (one check-in marker per live session).
  Bookings live on the agents' cards (the swarm's `runs.json`).
- Remove: `node apps/console-web/plugins/claude-session/uninstall.mjs --all`.

## Gaps

- The Claude settings plugin (build `claude-settings`) isn't built yet: when it lands, its registry lists these
  three settings (they stay stored here) and `claude_settings_get` includes them.
- follow-amber's console pop-up stream isn't built yet: the picker opens through this plugin's own ask watcher (polls
  `/asks` every 5 s). When follow-amber lands, asks go through its stream instead.
- crew-live (`AgentAvatar`, the `agent` context menu, `agent-swarm.profile`) is on PR #273, not main yet: the picker
  draws faces with the framework card rules and falls back to the Breakroom for the links until it merges.
- Pay shows `$/h` when the crew data carries an hourly rate, else the weekly salary. Rating = the agent's `rating`
  when set, else its success rate on five stars.

## Every session recorded (Nov 6 2026)

`session-start` asks AmberX's recorder to start for voice, chat and code sessions, off the request, so a session never
waits on the phone (`server/recording.py`). The state lands on the session as `recording` {state: asked | joined |
phone-offline | failed, name, group}, shown in Recent sessions with a Transcript button. Sessions no longer call
`amberx.recorder_start` themselves. Setting: `recording.autoStart`.

## One enforced session start (session-start@1, Dec 8 2026)

Contract: `framework/spec/SESSION-START.md`. `claude_session_start` answers everything a session needs to begin, in
one call, and records the session as checked in:

| Part | What |
|---|---|
| `agent` | the crew agent to work as (as before) |
| `settings` | the Claude settings in force, `{key: value}` (capability `axf.claude-settings@1`) |
| `builds` | the builds this session already started (its id on a build's origin or pipeline run, or named in `build`), read from the builds store by `server/builds.mjs` |
| `rules` | the rules files to load, each with its size and SHA-256; a headless build's rules are its brief. The go pass is not touched |
| `recording` | `starting`, the recorder's answer, or `off` with the reason |
| `banner` | the session's in-progress banner entry (`claude:<session>`) |
| `checkIn` | the check-in token, `env.AXF_SESSION_CHECKIN` and the marker's path |

- **Check-in:** the token is made once per session and returned only in the session's own start answer. The session
  record carries `checkedIn` `{at, lastAt, count}`; every read of a session shows `checkedIn` and `checkedInAt`, and a
  booking says whether its session checked in. The marker (`checkins/<session>.json`, 0600) holds the token's
  SHA-256, never the token; it goes when the session ends.
- **Asking:** `claude_session_check_in {session, token?}`; other plugins use capability `axf.claude-sessions@1`
  (`checked_in(session, token)`).
- **Banner:** the same capability's `activity()` lists every live session as an in-progress entry (running, stale
  after 2 hours of silence, done after the final booking), which any banner feed reads without naming this plugin.
- **A part that can't be read says so** (`available: false` and a `reason`) and never fails the start.
- The server records and answers; refusing a session's writes until it has checked in is the guard's job (a
  PreToolUse hook, built as its own step).
- Not changed here: the web picker and settings tab, and the clients, which keep reading the fields they already use.
