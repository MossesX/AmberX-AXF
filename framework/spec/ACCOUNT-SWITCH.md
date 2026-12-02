# Account switch on a limit (account-switch@1)

A headless job that stops because its Claude account ran out of credit or hit a usage limit moves to another saved
account and carries on, on the **same model**. When no account has that model left, the job waits, Brett gets one
alert, and the job resumes by itself once an account frees up.

It covers every job the VPS starts on a Claude account: build steps, lander fix sessions, the Pipeline Autofixer and
the orchestrator's split call.

| Part | File |
| --- | --- |
| Picker (pure, no I/O): `pickNextAccount`, `normSwitchRecord`, `waitingOf` | `framework/core/account-switch.mjs` |
| Limit detector (pure): `classify` | `framework/core/claude-limit-detect.mjs` |
| Record schema | `framework/schemas/account-switch.json` |
| Conformance + golden fixture | `framework/spec/check-account-switch.mjs`, `framework/spec/fixtures/account-switch.json` |
| Host command | `node deploy/claude-workers.mjs switch <job> --from <acct> --model <m> --why <reason>` |
| Switch log | data-store namespace `accounts`, keys `accounts/switches/<id>.json`, table `account_switches` |

`node framework/spec/check-account-switch.mjs` runs the picker and the detector against the fixture;
`--write` regenerates the fixture from the engines.

## 1. Which failures count

`classify(exitCode, stdoutTail, stderrTail)` → `{ kind, resetAt, model, match }`.

| `kind` | Means | Messages that count (case-insensitive) |
| --- | --- | --- |
| `credits` | The account has no credit left (an API key, or a subscription's extra usage). | `Credit balance is too low`, `out of credits`, `insufficient credit(s)`, `billing_error`, `your credit balance` |
| `usage-limit` | A subscription window is used up. | `You've hit your [weekly\|daily\|session\|5-hour\|<model>] limit`, `usage limit reached`, `Claude usage limit reached\|<epoch>`, `limit reached ∙ resets …`, `out of extra usage`, a stream-json `rate_limit_event` whose status is `rejected` |
| `none` | Anything else. | |

Rules:

1. `credits` wins over `usage-limit` when both appear.
2. These never count: a dead login (`invalid api key`, `please run /login`, an expired OAuth token), a short rate
   limit or an overloaded API (`429`, `rate_limit_error`, `overloaded_error`, `529`), a crash, a signal. They keep their
   own handling.
3. A clean exit (`0`) with one of the messages still counts: the CLI can end a turn with the limit text and exit 0.
4. Only the tail of the run is read (the caller passes the last lines), so a build that prints those words early in
   its own output does not trip it. A line that is a tool result or the assistant's own text in a stream-json run is
   not read at all.
5. `resetAt` is the ISO time the limit ends when the message says so (`resets 3am (UTC)`, `resets in 4h 30m`,
   `resets Nov 21, 3am`, `|<epoch>`, `"resetsAt":<epoch>`), else `''`. The host falls back to 5 hours (a weekly limit:
   one day).
6. `model` is the model the limit names (`fable`, `opus`) when the message is for one model only
   (`You've hit your Fable limit`, a `seven_day_fable` window), else `''` = the whole account.

## One credit checker (Dec 1 2026)

There is one place that decides an account is out for a credit or usage limit: `limitSeen` in
`deploy/account-switch.mjs`. It reads the text with the one classifier (`framework/core/claude-limit-detect.mjs`)
and marks the one limit record (`claude-workers` `limits`, model-scoped when the message names a model). Text the
classifier does not call a limit marks nothing.

Everything that sees a limit hands it there:

| Caller | Before | Now |
|---|---|---|
| The launcher (`claude-headless.sh`) | `switch` for a classified limit; `limit` for any other log line that matched the workers' own pattern, and the "next worker" move with the switch path off | `switch` only. An unclassified match benches nobody; the old usage path is gone. A dead login still moves a worker's run |
| Watchdog layer 2 (`deploy/watchdog/layer2.mjs`) | `markLimit` directly, every model | `limitSeen` |
| Recovery watchdog (`watchdog/sessions.mjs`) | `markLimit` directly, every model | `limitSeen` for a usage limit; a dead login stays the workers' record |
| `claude-workers.mjs limit --kind usage` | `markLimit` directly | `limitSeen` |
| The pipeline's account sweep (`pipeline-core` `healthOf`, every 5 minutes) | its own verdict: `credits: false` made the account unusable for every model through a second store (`accounts.json` health) | hands a credit or limit answer to `limitSeen`; decides sign-in and Fable only. `accountView` reads the limit record |

Not credit checks, left where they are: a dead login (`markLimit` kind `auth`), the usage meter (`recordUsage`, the
run's own `rate_limit_event`), the sweep's sign-in and Fable answers.

## 2. The model rule

**The job keeps the model it was assigned. A switch never changes it.**

- `pickNextAccount` only returns an account that has the job's model. It has no input that could ask for another one.
- The relaunch passes the same `--model` the first launch had.
- The record's `model` is the job's model. `check-account-switch.mjs` fails when any picked account lacks it, and when
  any record names a different model than its job.
- Lander fix sessions are repairs and run on Fable (`model-policy@1`); they stay on Fable across a switch.
- No account with the model = the job waits (section 5). It is never downgraded or upgraded to get going.

Models are the policy's names, lower case: `fable`, `opus` (Sonnet and Haiku run as Opus, as in `claude-workers@1`).

### Model-scoped limits (Dec 1 2026)

A limit that names one model stops only that model's jobs on the account. A Fable-only usage limit moves Fable jobs
to another account; Opus work keeps running there, and the account is never benched as a whole.

- The limit record carries `models` when the message names a model ("your Fable weekly limit") or the rejected
  rate-limit window is one model's own (`seven_day_fable`). No model named = the whole account, as before.
- Every picker asks one function, `limitHolds(limited, model, now)` in `framework/core/account-switch.mjs`: the
  workers' router, the account switch (`limitedFor`), the pipeline's `candidates` (the account view keeps a scoped
  limit as `limitedModels` and stays `usable`), and Pipeline 2.0's `pickAccount` / `pinnedAccount`.
- The launcher asks `claude-workers.mjs out <name> --model <m>`: out for that model, or not.
- Test: `node deploy/model-scoped-limits.test.mjs` simulates a Fable limit: Fable routes to another account, Opus stays.

## 3. The order accounts are tried

`pickNextAccount(accounts, { model, exclude, overflow, now })` → `{ to, kind }` or `{ wait: true, reason, retryAt, detail }`.

`accounts` is the host's roster, in its order (subscription workers in their configured order, then the console's own
account, then API accounts). Each entry:

| Field | Meaning |
| --- | --- |
| `name` | the saved account |
| `kind` | `subscription` \| `api` |
| `models` | models the account can run; missing or empty = every model |
| `enabled` | `false` = taken out by Brett (Stop worker, an API worker switched off, no key). Default `true` |
| `limited` | `null`, or `{ until, models? }`: on its limit until `until` (ISO); `models` missing or empty = for every model, else only for those |
| `capped` | API accounts: `true` when at or over a spend cap |

An account is skipped when any of these holds, checked in this order:

1. its name is in `exclude` (the from-account and every account already tried for this job run);
2. `enabled` is `false`;
3. it does not have the job's model;
4. it is on its limit for the job's model and `until` is later than `now`;
5. it is an API account and `overflow` is off, or it is `capped`.

Of what is left: **subscriptions first**, in roster order; an **API account only when the overflow setting
(`claudeAccounts.apiOverflow`, default off) is on** and no subscription is left. API accounts bill per token; overflow
is Brett's switch and nothing else turns it on.

The one build account (`claude-workers build-account`) decides where builds start. It does not stop a switch: a job
whose account hit a limit moves to the next account with its model, and the pin stays as it was. An account Brett took
out (`enabled: false`) is never used.

The loop is capped: a job run switches at most as many times as there are accounts.

## 4. The switch record

One record per switch or wait, one row each (no-json-data@1). Schema `framework/schemas/account-switch.json`.

| Field | Type | Meaning |
| --- | --- | --- |
| `$axf` | `account-switch@1` | |
| `id` | string | `sw-<yyyymmddThhmmss>-<job slug>-<4 hex>`; the row key |
| `jobKind` | `build-step` \| `lander-fix` \| `autofixer` \| `split` | what was running (an open list: a new kind is a new word) |
| `job` | string | the job's own id: the tmux session, the fix session, the Autofixer run, the split call |
| `build` | string | build id, `''` when the job has none |
| `step` | string | step id when known |
| `from` | string | the account that hit its limit |
| `to` | string | the account that took over; `''` on a wait |
| `toKind` | `subscription` \| `api` \| `''` | |
| `model` | string | the job's model, unchanged |
| `why` | `credits` \| `usage-limit` | the detector's kind |
| `detail` | string | the message line that matched, cut to 300 characters |
| `at` | ISO | when the switch was decided |
| `resetAt` | ISO \| `''` | when the from-account works again |
| `outcome` | `switched` \| `waiting` \| `resumed` \| `dropped` | see below |
| `waitReason` | string | section 5 reason word, `''` unless the job waited |
| `retryAt` | ISO \| `''` | waiting: the first time an account with the model frees up |
| `resumedAt` / `resumedOn` | ISO / account | set when a waiting job was resumed |
| `overflow` | boolean | the overflow setting when the decision was made |
| `by` | `launcher` \| `watchdog` \| `lander` \| `autofixer` \| `pipeline` \| `retry` \| `cli` | who decided |

`outcome`: `switched` = the job went on at once on `to`. `waiting` = no account; the job is parked. `resumed` = a
waiting job that the retry pass started again on `resumedOn`. `dropped` = a waiting job that no longer exists (its
build was stopped, landed or removed), closed without a resume.

The waiting list is every record whose `outcome` is `waiting`.

## 5. Waiting

`pickNextAccount` returns `{ wait: true, reason, retryAt, detail }` when nothing is left. `reason`:

| `reason` | Means |
| --- | --- |
| `no-accounts` | no enabled account at all |
| `all-tried` | every enabled account was already tried in this job run (one account only: the one that hit its limit) |
| `model-unavailable` | accounts are left, but none of them can run this model (or the job names no model) |
| `api-only` | only API accounts have the model free and overflow is off |
| `all-limited` | every account left with the model is on its limit, or over its spend cap |

Checked in that order; the first that holds is the reason.

`retryAt` is the earliest `limited.until` among the enabled accounts that have the model and may be used under the
current overflow setting (`''` when none has a reset time). The from-account counts: it frees up at its own reset.

What the host does on a wait:

1. `claude-workers.mjs switch` writes a `waiting` record and exits **6** with the reason on stdout.
2. The job is parked as **waiting-for-account**: nothing is relaunched, no retry or fix budget is charged, and the
   build is not marked failed.
3. One alert, `account-wait-alert`: "No account has `<model>` left; N job(s) waiting". It is sent again only when the
   set of waiting models changes.
4. The systems check shows a red item per model: which model, how many jobs, since when, with Auto fix = run the retry
   pass now.
5. The watchdog's retry pass runs on every tick: for each waiting record it calls the picker again; when an account
   is free (a reset time passed, overflow was turned on, an account was added) the job resumes on it with the same
   model and the record becomes `resumed`.

## 6. The host flow

```
run ends → classify(exit, tail) → none: the old path
                               → credits | usage-limit:
   claude-workers.mjs switch <job> --kind <jobKind> --from <acct> --model <m> --why <kind> [--build b] [--step s]
     marks <acct> on its limit until its reset (for that model only when the message says so)
     pickNextAccount(roster, { model, exclude: from + tried, overflow })
       → to:   writes a `switched` record, sends account-switch-fyi, prints the account, exit 0
       → wait: writes a `waiting` record, sends account-wait-alert, prints the reason, exit 6
```

Callers: `deploy/claude-headless.sh` (build steps), `deploy/lander/` (fix sessions; a limit-only failure does not use
the fix budget), the Pipeline Autofixer, `pipeline.mjs intake` (the split call), and the watchdog's account-limit rule
for jobs whose launcher never got to switch (a session killed mid-run). The Autofixer's protected entries are never
touched by the watchdog rule.

Each relaunch records its reason with `deploy/expected-state/expected-state.mjs launch <build> --why`, so the
expected-state guard knows the restart is wanted.

## 7. Notifications (notify-types@1)

Declared in `apps/console-web/plugins/claude-accounts/notify.json`, sent through the alert hub (`axf.notify@1`): <!-- axf-plugin:claude-accounts -->

| Type | When | Carries |
| --- | --- | --- |
| `account-switch-fyi` | every switch | `from`, `to`, `model`, `why`, `job` |
| `account-wait-alert` | a model has no account left | `model`, `jobs`, `since`, `retryAt` |

## 8. Reaching it

| | Read | Change |
| --- | --- | --- |
| REST | `GET /api/plugins/claude-accounts/switches?build=&account=&since=&outcome=`, `GET …/waiting`, `GET …/settings` | `POST …/settings { apiOverflow }` (on = Brett's own click), `POST …/retry-waiting` | <!-- axf-plugin:claude-accounts -->
| MCP | plugin commands `switches`, `waiting`, `settings` | `overflow`, `retry-waiting` |
| CLI | `claude-workers.mjs switches \| waiting \| overflow get` | `claude-workers.mjs overflow on\|off`, `switch …`, `retry-waiting` |
| Voice | "show account switches", "which jobs are waiting for an account" | "turn API overflow on/off", "retry waiting jobs" |
| Deep link | `view:claude-accounts/tab:switches` (`tab:claude-accounts.tabs=switches`), `grid:claude-accounts-switches/row:<switch id>`, `grid:claude-accounts-waiting/row:<id>` | `button:claude-accounts.retry-waiting`, actions `claude-accounts.switches`, `claude-accounts.overflow-on\|off` |

## 9. Growing it

- `jobKind`, `why`, `reason` and `by` are open word lists: a new value is added here, to the schema and the fixture.
- An account's `models` list is how a plan without a model is described; a provider with other model names adds them
  to the policy, not here.
- Kotlin twin: deferred (`framework/spec/PORTING.md`).
