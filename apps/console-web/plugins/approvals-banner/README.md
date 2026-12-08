# Approvals banner (veto banner)

A banner at the top of the app whenever axHub holds a call on its countdown (veto@1) or has one waiting for approval,
with Deny, Approve (run it now) and Shelve, the veto screen, notices, the alarm and the phone overlay. Only for admins
signed in to axHub. Data: `.axf-console/plugins/approvals-banner/` (`relay.jsonl`, the relay's decision log).

| File | What |
| --- | --- |
| `web/index.tsx` | the banner, menus, dialogs, settings and the `approvals.*` / `overlay.*` actions (deciding ones are `personOnly`) |
| `web/relay.ts` | Approve / Deny in place through the server relay: `relayDecide` (a tap), `relayVoiceDecide` (his voice), `relayHosts` |
| `web/veto.tsx`, `web/popup.ts` | the veto screen and which held call pops up next |
| `web/alarm.ts`, `web/overlay.ts` | the alarm and notices; the phone's floating overlay |
| `server/__init__.py` | the relay (`GET relay`, `POST decide`), the systems check item, `approvals-relay@1` for Phone Connect |
| `test.py`, `test.mts` | relay server tests; web model tests |

## Who can decide

Approve and Deny are decided by Brett, by tap or by his own voice (rule 27). Nothing else decides:

- **The console token, Claude sessions and agents are refused** (403): `POST decide` takes only the wall's signed-in
  hub admin browser, from the console's own pages, as JSON. The route is left out of the plugin's commands, and the
  deciding actions stay `personOnly`, so no remote console command, MCP tool or CLI reaches them.
- **A tap** goes through the browser's own hub session (`via: "browser"`), or, when that session doesn't reach the
  console, the console's server-side owner sign-in (`via: "owner"`, `AXF_HUB_RELAY_USER` / `_PASSWORD`, optionally
  narrowed by `AXF_HUB_RELAY_OWNERS`).
- **His voice** is the same request marked `via: "voice"` with the words heard:

  ```
  POST /api/plugins/approvals-banner/decide
  {"id": "<approval id>", "action": "approve|decline|deny|approve-now|shelve", "rev": 4, "via": "voice", "heard": "approve the merge"}
  ```

  It is accepted only through his own signed-in hub session (the browser's `axhub_session` cookie). It never falls
  back to the owner sign-in: with no hub session, or one the hub no longer takes, it answers
  `{ok: false, code: "voice_needs_session"}` and nothing is decided. A voice mark without words, any other `via`, or
  `heard` without `via: "voice"` is refused (400). The words are cleaned of control characters and capped at 200.

## The result

Every answer says how it was decided: `{ok, state?, message, code?, via}` where `via` is `browser`, `owner` or
`voice`; a voice answer also carries `heard`. In the web, `RelayAnswer.via` carries it and `viaLabel()` reads
"by voice". `relay.jsonl` records who, the action, `via`, the outcome and, for voice, the heard words; never a cookie
or password.

## Tests

```
python apps/console-web/plugins/approvals-banner/test.py
node --experimental-strip-types apps/console-web/plugins/approvals-banner/test.mts   # Node 22+
```
