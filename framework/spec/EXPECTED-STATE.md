# Expected state (expected-state@1)

Brett, Nov 29 2026: "You need to put a watchdog in the VPS to make sure this never happens again. Why can't we have a
watchdog that you keep updated on the regular that just keeps us straight? … You're gonna constantly keep updating him
all the time with every change." and "That's not going to be anything I have to do, right? It's going to be
automatically updated. It's just going to be for me to monitor."

What happened: the database cutover of Nov 29 2026 brought about 1,000 old builds back, 150+ of them marked landing,
and the lander kept opening repair sessions on them while only the Pipeline Autofixer was supposed to run. Nothing on
the VPS knew what was *supposed* to run, so nothing could tell.

## The file

One file on the VPS says what may run right now. Everything else that runs is wrong by definition.

| | |
|---|---|
| Where | `/projects/amberx-axf/_data/expected-state/state.json` on the VPS (`AXF_EXPECTED_STATE_DIR` elsewhere, `~/.axf/expected-state` off the VPS) |
| History | `history.jsonl` beside it: one `expected-state-change@1` line per change, append-only |
| Contract | `deploy/expected-state/expected-state-core.mjs` (pure) |
| Command | `deploy/expected-state/expected-state.mjs` (the only writer) |
| Seed | `deploy/expected-state/seed.json`: only the Pipeline Autofixer runs |

```jsonc
{ "$axf": "expected-state@1", "version": 1, "rev": 7, "updatedAt": "…", "updatedBy": "…", "why": "…",
  "sessions": [ entry ],   // tmux sessions that may exist
  "builds":   [ entry ],   // builds that may stand in an active status
  "store": { "key": "builds/store.json", "where": "axf-data", "mode": "cutover",
             "expectedBuilds": 1086, "tolerance": 25, "at": "…", "by": "…", "why": "…" } }

entry = { "match": "axf-my-build--*", "label": "", "why": "…", "by": "…", "at": "…", "until": "", "protected": false }
```

- `match` is an exact name or a glob where `*` is any run of characters. A bare `*` is refused.
- `until` empty = allowed until taken off. With a time, the entry allows nothing once it has passed and leaves the
  file with the next change (that change's history line lists it under `expired`).
- `protected` is set only by the seed. No command takes a protected entry off, replaces it or shortens it. The
  Pipeline Autofixer's entries are protected: its session (`axf-pipeline-autofixer-*`) and the canary and fix builds it
  files itself (`autofix-*`, sessions `axf-autofix-*`). The watchdog never touches what a protected entry allows.
- `store` names the one active builds store and how many builds it should hold. A count further than `tolerance` from
  `expectedBuilds` is a jump (old builds re-imported, a store swapped or wiped): `storeCheck()`.
- Until a file exists, every read answers with the seed (`seeded: false`), so a fresh host is never "everything
  allowed". The first change writes the seed first, as its own history line.
- Unknown top-level keys are kept on every write. A new kind of thing to allow (a systemd unit, a cron, a container)
  is one more entry in `KINDS`; nothing else changes shape.

## The rule

Every change updates the file first, automatically. Brett never updates it; he only reads it.

Before a session, launcher, dispatcher or lander queues, launches, relaunches or stops anything that runs on the VPS,
or moves, restores or re-imports the builds store, it runs the command with the reason:

```
node deploy/expected-state/expected-state.mjs launch <build> --why "…" [--until 2h]   the build + its sessions (axf-<build>--*)
node deploy/expected-state/expected-state.mjs finish <build> --why "…"                both off again
node deploy/expected-state/expected-state.mjs allow session|build <name-or-glob> [session|build <…>] --why "…" [--until …] [--label …]
node deploy/expected-state/expected-state.mjs disallow session|build <name-or-glob> --why "…"
node deploy/expected-state/expected-state.mjs store --sync | --expected <n> [--tolerance <n>] --why "…"
node deploy/expected-state/expected-state.mjs get [--full] | history [--limit n] [--since iso] | check session|build <name> | path
node deploy/expected-state/expected-state.mjs reset --why "…" --confirm                back to the seed
```

`--why` is required on every change (three characters or more). Who is `--by`, else `AXF_SESSION`, else the tmux
session's name, else `user@host`. Exit codes: 0 ok, 1 failed, 2 usage or invalid, 3 not allowed / refused. `check`
exits 0 when allowed and 3 when not, so a launcher can gate on it.

The rule is build rule `expected-state-first` (in every build brief and every interactive session, build-rules@1) and
a line in `CLAUDE.md`.

## History: word for word

Every change appends one line:

```jsonc
{ "$axf": "expected-state-change@1", "rev": 8, "at": "…", "by": "axf-my-build--gina", "why": "…", "op": "allow",
  "source": "cli",            // cli · api · mcp · voice · dispatcher · watchdog · seed
  "session": "…", "build": "…", "host": "…",
  "said": "expected-state launch my-build --why \"Brett queued it from the console\"",   // the request as it was sent
  "added": [{ "kind": "build", "match": "my-build" }], "removed": [], "expired": [],
  "store": null,              // { before, after } when the store entry changed
  "counts": { "sessions": 3, "builds": 2 } }
```

A refused change writes nothing: not to the file, not to the history.

## Reach it

| | |
|---|---|
| CLI | `node deploy/expected-state/expected-state.mjs …`, `axf expected-state …` |
| REST | `/api/plugins/build-orchestrator/expected-state` (GET), `…/history`, `…/check?kind=&name=`, POST `…/allow`, `…/disallow`, `…/launch`, `…/finish`, PUT `…/store`, POST `…/reset` (`confirm: true`) <!-- axf-plugin:build-orchestrator --> |
| MCP / voice | the Build orchestrator's plugin commands `expected-state`, `expected-state-history`, `expected-state-check`, `expected-state-allow`, `expected-state-disallow`, `expected-state-launch`, `expected-state-finish`, `expected-state-store`, `expected-state-reset` |

All four run the same command (`expected-state.mjs api <op>`), so they refuse and record alike. Brett's own click in
the console is recorded as `console:<name>` whatever the request says.

## For the watchdog

The watchdog (same build, later steps) reads the file through the contract and never writes entries of its own
accord: `allowed(state, 'session' | 'build', name)`, `isProtected(…)`, `storeCheck(state, liveCount)`,
`ACTIVE_STATUSES` (the build statuses that count as active). What it stops, parks or blocks is its own log; this file
stays the one statement of what may run.
