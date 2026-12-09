# WATCHDOG-RULES — watchdog-rules@1, the six rules every watcher follows

Status: contract since Dec 8 2026 (build `watchdog-rule-support-builds`, Fable step s3). Not wired into any watcher
yet: this step is the pure core only; `deploy/` and the plugins take it up in their own steps.

Source: the Tighten Up Watchdog review (Plan Studio plan `tighten-up-watchdog`, Brett, voice, Dec 7 2026). Rules 1 to 6
of that review are new rules, and Brett kept all six. The review also found (rule 76): "there are several watchers by
name: the build watchdog (sessions, stuck statuses, left-over rows), the expected-state watchdog and its guard, a
layer 2 watchdog, audits, the overnight check-in. Rules 1 to 6 have to cover all of them."

Reference engine: `framework/core/watchdog-rules.mjs` (pure: no I/O, no clock; time comes in as `now`). Fixture:
`framework/spec/fixtures/watchdog-rules.json` (`node framework/spec/check-watchdog-rules.mjs`, `--write` regenerates
the `out` blocks). Kotlin twin deferred: Android port on hold (Brett, Oct 21 2026); the row for PORTING.md is owed by
the step of this build that owns that file.

## The six rules

| n | id | Rule (the review's title) | Brett, Dec 7 2026 |
|---|----|---------------------------|-------------------|
| 1 | `real-state` | The watchdog checks what is really running (slots and live sessions), not labels | keep |
| 2 | `no-progress` | Stuck means no progress, not a clock running out | keep |
| 3 | `watch-the-watcher` | Something watches the watchdog (heartbeat check, alert if it dies or stalls) | keep: "A small separate check (cron) sees when the watchdog's heartbeat stops updating and alerts Brett, since a dead or frozen watchdog can't notice itself." |
| 4 | `no-junk-fixes` | No junk fix builds (log and alert instead; file a fix to Pending only when the same problem repeats) | keep: "Instead of filing a fix build for every session it stops (what made B-0008, B-0009, B-0038), the watchdog logs what it stopped and alerts Brett's phone. It files a fix, into Pending for Brett, only when the same problem keeps coming back." |
| 5 | `reason-to-spend` | No spending without a reason (every retry, relaunch, account switch or fix session needs a checked reason, logged) | keep: "it must have a real, checked reason (e.g. the session is really dead, not just labeled dead) and write that reason in its log. No reason, no spend." |
| 6 | `logged-and-pushed` | Every watchdog action is logged and pushed to the phone (batched) | keep: "with the pings batched so the phone is not flooded." |

Each entry of `RULES` is `{ n, id, title, checks, said, verdict(world, opts) }`.

## The watchers

`WATCHERS` names every watcher; all six rules judge each of them the same way.

| id | What it is | Beat (min) |
|----|-----------|-----------|
| `build-watchdog` | the build orchestrator's watchdog (build-watchdog@1): sessions, stuck statuses, left-over rows | 1 |
| `expected-state` | the expected-state watchdog; the one doer that clears stale slot holders | 1 |
| `expected-state-guard` | the expected-state guard and server watch | 1 |
| `build-id` | the build-ID watchdog | 1 |
| `pipeline` | the Pipeline 2.0 watchdog pass, layer 2 | 1 |
| `pipeline-layer-3` | Pipeline 2.0 layer 3 (watches the tick and layer 2) | 5 |
| `audits` | the store audits | 30 |
| `overnight-check-in` | the overnight check-in | 60 |

`heartbeat-check` is rule 3's small separate check. It is not a watcher (it watches nothing but beats) and is the only
other name allowed to write an action.

## The world

A verdict reads four lists and a clock: `{ now, sessions, slots, logs, builds }`.

- `sessions`: `{ id, build, step, label, known, pid, tmux, startedAt, lastOutputAt, lastSeenAt, limit, stoppedBy, stoppedAt }`.
  `pid` / `tmux` are `true | false | null` (null = not probed). `label` is what a store or a row says; it never
  decides. `known: false` = the session belongs to no open build. `limit`: `usage | auth | ''`.
- `slots`: `{ id, session, build, pid, lastSeenAt }`, an agent slot and its holder.
- `logs`, three kinds of entry:
  - `{ kind: 'session', session, lastLineAt }`: a session's own log.
  - `{ kind: 'heartbeat', watcher, at }`: a watcher's beat, one per pass.
  - `{ kind: 'action', id, watcher, at, action, target: { session, build, slot, watcher }, problem, to, attempt,
    reason: { cause, text, measure }, checked, push: { mode, at, batch, delivered } }`: something a watcher did.
- `builds`: `{ id, status, kind, filedBy, queuedBy, problem, lastProgressAt }`.

`checked` is the evidence the watcher looked at before it acted: `{ slot, log, pid, tmux, startedAt, lastOutputAt,
lastSeenAt, progressAt, known, limit }`. `evidence(sessionId, world)` builds it. `slot` and `log` are `null` when the
watcher looked and found none, and absent when it never looked. That difference is rule 1.

Actions (`ACTIONS`): `stop-session`, `clear-slot`, `reset-row` (they stop or clear something); `retry`, `relaunch`,
`switch-account`, `fix-session` (they spend Claude usage); `file-fix`, `alert`; and `give-up`, `fix-failed`,
`line-stopped`, `watcher-down` (they need Brett).

Causes (`CAUSES`): dead (`session-dead`, `exit-killed`, `exit-oom`, `exit-failed`, `exit-clean`, `pid-gone`,
`tmux-missing`, `crash`), stuck (`no-progress`, `hung`), account (`usage-limit`, `auth-failed`), unknown
(`unknown-session`), own (`step-failed`, `ci-red`, `tests-failed`), other (`stale-slot`, `stale-row`,
`repeat-problem`, `watcher-down`). Dead, stuck and account causes are the outside causes.

## Verdicts

`rule.verdict(world, opts)` returns `{ rule, n, ok, findings }`; a finding is `{ rule, level, code, watcher, action,
target, text }`. Levels:

- `breach`: a watcher broke the rule. `ok` is false.
- `due`: the rule says someone owes an action now. `ok` stays true.
- `noted`: seen and already handled.

`opts`: `now`, `settings`, `watcher` (only that watcher's findings, the ones owed by nobody in particular, and the ones
about it), `watchers` (the ones rule 3 expects a beat from; default all).

### 1 real-state

- `stop-unchecked` (breach): a stop, slot clear or row reset whose `checked` lacks `slot` or `log`.
- `stopped-live-session`, `cleared-live-slot` (breach): the evidence showed life (a process, tmux, or a slot beat, log
  line, output or last-seen stamp inside `staleMin`). For an unknown session only the slot and the log count: a stray
  process with no slot and no log is stopped; one that holds a live slot or writes its log is real work and is not.
  A `hung` / `no-progress` cause is left to rule 2.
- `not-the-slot-clearer` (breach): a slot cleared by anyone but `slotClearer` (review, rule 71 merged into 1).
- `ghost-running` (due): a build marked running, building, waiting or fixing with no live session.
- `stale-slot` (due): a slot with nothing alive behind it; the slot clearer clears it.
- `label-says-dead-but-alive` (due): the label is wrong; the session is left alone.

### 2 no-progress

Progress is the newest of: output, a log line, the last-seen-alive stamp, a step ticked (review, rule 77: "It goes by
output and the new last-seen-alive stamp, never by last-changed").

- `stuck-by-clock` (breach): `reason.measure` is a clock (`updatedAt`, `statusAt`, `last-changed`, `timeout`,
  `deadline`, `age`).
- `stuck-unmeasured` (breach): a stuck cause with no progress stamp in the evidence.
- `stuck-with-progress` (breach): a stuck cause less than `staleMin` after the last progress.
- `inside-grace` (breach): a stop or a spend less than `graceMin` after the session started.
- `hung-session` (due): a running session with no progress for `staleMin`.

### 3 watch-the-watcher

A watcher is down when it never beat or its last beat is older than `beat × beatMisses` minutes.
`heartbeats(world, settings, watchers)` lists each one: `{ watcher, lastBeat, ageMin, limitMin, down, alerted }`.

- `alert-watcher-down` (due, owed by `heartbeat-check`): down, and no `watcher-down` action since its last beat.
- `watcher-down` (noted): down, and Brett was told.

### 4 no-junk-fixes

- `fix-for-unknown-session` (breach): a fix filed for an unknown session. Logged and alerted, never filed.
- `fix-without-problem` (breach): a filing, or a watcher-filed build, that names no `problem`.
- `fix-not-repeated` (breach): the problem was seen fewer than `fixRepeat` times inside `fixWindowMin`
  (`occurrences()` counts logged actions that name it).
- `fix-not-pending` (breach): filed anywhere but Pending.
- `fix-duplicate` (breach): a second fix for a problem whose first fix is still open.
- `watcher-fix-queued` (breach): a watcher-filed build past Pending that Brett did not queue.
- `file-fix-to-pending` (due): a problem seen `fixRepeat` times with no fix filed.

### 5 reason-to-spend

- `spend-without-reason`, `spend-unchecked` (breach): no cause and text, or no evidence.
- `reason-not-true` (breach): a dead cause while the evidence shows life, or an account cause with no such limit seen.
- `retry-own-failure` (breach): a retry or relaunch after the step's own work failed (review, rule 79: "A step whose
  own work failed is not retried blind: it stops and pings"). A `fix-session` may carry an own cause.
- `spend-cause-not-outside` (breach): a retry, relaunch or switch for a cause that is no outside cause.
- `switch-in-one-account-mode`, `switch-without-account-cause` (breach): review, rule 82.
- `inside-cooldown` (breach): a spend on the same build less than `cooldownMin` after the last one.
- `past-max-retries` (breach): retry number `maxRetries + 1`. Account-caused retries never count.
- `fix-second-try` (breach): a second fix session for the same build (the fix rule: one try).

### 6 logged-and-pushed

- `unknown-action`, `unknown-watcher`, `log-incomplete` (breach): the entry is not whole (`at`, a target, a reason).
- `urgent-batched`, `urgent-late` (breach); `push-now` (due): what needs Brett goes at once, inside `urgentMaxMin`.
- `fyi-not-batched`, `not-pushed` (breach); `push-in-batch` (due): an FYI goes in a batch, inside `batchMaxMin`.
- `push-undelivered` (due): the push did not reach the phone; it shows in the console.
- `unlogged-stop`, `unlogged-fix` (breach): a session a watcher stopped, or a build it filed, with no log entry.

`pushPlan(world)` returns `{ now, batch }`: the unpushed action ids that go at once, one push each, and the ones that
share the next batch.

## Asking before acting

`gate(proposed, world, opts)` returns `{ allow, action, breaches }`. `proposed` is the action as it would be logged;
when it names a session and carries no `checked`, the evidence is taken from the world as it is now. `allow` is false
when the action would breach rule 1, 2, 4 or 5 (or is not a registered action). `action` is the entry to log, evidence
attached. An allowed action, logged as returned, replays clean on those four rules.

`evaluate(world, opts)` runs all six: `{ $axf, ok, breaches, due, noted, verdicts }`.

## Settings

`DEFAULTS`, through `normSettings`. The first four are the watchdog settings Brett kept (review, rules 77 to 81).

| Key | Default | Rule |
|-----|---------|------|
| `staleMin` | 20 | 2: minutes with no progress before a session is stuck |
| `graceMin` | 3 | 2: a session that just started is left alone |
| `maxRetries` | 3 | 5: the one retry number |
| `cooldownMin` | 5 | 5: a recovered build is left alone |
| `beatMisses` | 5 | 3: missed passes before a watcher is down |
| `fixRepeat` | 2 | 4: sightings before a fix is filed |
| `fixWindowMin` | 1440 | 4: the window those sightings fall in |
| `urgentMaxMin` | 2 | 6: what needs Brett is pushed within this |
| `batchMaxMin` | 15 | 6: an FYI waits for its batch no longer than this |
| `accountsMode` | `multi` | 5: `one` or `multi` (review, rules 33 and 82) |
| `slotClearer` | `expected-state` | 1: the one doer that clears stale slots |

## Choices made in this step

The review gives the rules in a sentence each. Where it names no number, this contract picked one; each is a setting.

- "The same problem repeats" is two sightings in 24 hours (`fixRepeat`, `fixWindowMin`).
- A watcher is down after five missed passes (`beatMisses`), so a one-minute watcher is reported after five minutes.
- "At once" is two minutes; a batch goes out within fifteen (`urgentMaxMin`, `batchMaxMin`).
- An unknown session is stopped when nothing holds it (no live slot, no moving log), and never gets a fix build.

## Not in this step

- No watcher reads this module yet, and nothing writes the action log it judges.
- `check-watchdog-rules.mjs` is not in the CI workflow yet; the last step of this build runs it with the others.
- No JSON schema file under `framework/schemas/`.
