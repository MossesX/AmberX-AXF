# Watchdog switches accounts when credits run out (watchdog-switches-accounts-when-credits)

Built Nov 30 2026, branch `claude/watchdog-switches-accounts-when-credits`, PR #1052. s1–s6 (contract, schema, picker,
detector, CI check, `claude-workers.mjs switch`) on Fable; s7–s18 on Opus (account hulu0241). Contract:
`framework/spec/ACCOUNT-SWITCH.md` (account-switch@1).

## What it does
When a job's Claude account runs out of credit or hits a usage limit, the job moves to the next saved account that has
the **same model**: subscriptions first, an API account only with overflow on. The model is never changed. With no
account left for the model, the job **waits**: one waiting record, one phone alert, and it resumes by itself once an
account with that model is back.

## Every job kind goes through one switch (`deploy/account-switch.mjs switchJob`)
- **Build steps:** `deploy/claude-headless.sh`. When a run ends, `claude-workers.mjs classify` reads it (credits |
  usage-limit | none). On a limit it calls `claude-workers.mjs switch` and records the relaunch with
  `expected-state.mjs launch <build> --why "account switch: …"`. The same session then carries on on the new account
  with the same `--model`. Exit 6 parks the job as waiting-for-account (the run ends 75). The loop is capped at the
  number of saved accounts. `AXF_ACCOUNT_SWITCH=off` keeps the older path.
- **Lander fix sessions:** they start through the launcher as `AXF_JOB_KIND=lander-fix`. At its fix timeout the lander
  reads the switch log. A session waiting for an account keeps its place, and one that moved account has its timeout
  counted from the move. Neither uses the fix budget.
- **Pipeline Autofixer:** it starts through the launcher as `AXF_JOB_KIND=autofixer`. A wait is written into its task
  memory. The watchdog never touches its session.
- **Split call** (`pipeline.mjs intake`): a limit retries on the next account with the same model. With no account
  left, the build is parked with the wait reason (no rules split, no other model), and the intake does not ask again
  before the retry time.
- **Watchdog** (`deploy/watchdog/` layer 2):
  - **Account-limit rule:** for a step whose session is gone or silent, with a limit in its log and no switch record
    (e.g. a session killed mid-run). It runs the same switch, kills the session, fails the step as "<from> hit its
    usage limit" pinned to the new account, and relaunches it **without using an attempt**.
  - **Waiting steps** are left alone.
  - **Retry pass** (`resumeWaiting`, every pass): resumes every waiting job whose account is back.
- **Dispatcher** (`pipeline2.mjs`): after a limit-only failure a step is never re-triaged to another model, never
  charged an attempt, and never sent out while it waits for an account.

## Notifications (claude-accounts `notify.json`, through the alert hub)
- `account-switch-fyi`: from, to, model, why, job. One per switch.
- `account-wait-alert`: no account has <model> left, plus the jobs waiting. One when a job starts waiting.

## Banner (health@1)
**Jobs waiting for a Claude account**, red while any job waits. It says the model, how many jobs and since when.
Auto fix re-runs the retry pass.

## How each feature is reached
| Feature | Deep link | REST (`/api/plugins/claude-accounts/…`) | MCP (plugin commands) | CLI (`node deploy/claude-workers.mjs …`) | Voice / actions |
| --- | --- | --- | --- | --- | --- |
| Switch log | `view:claude-accounts/tab:switches` (`tab:claude-accounts.tabs=switches`), `grid:claude-accounts-switches/row:<id>` | `GET switches?build=&account=&since=&outcome=` | `switches` | `switches [--build] [--account] [--since]` | "which builds switched accounts today"; action `claude-accounts.switches` |
| Waiting jobs | `grid:claude-accounts-waiting/row:<id>` | `GET waiting` | `waiting` | `waiting` | "is anything waiting for an account" |
| Retry pass | `button:claude-accounts.retry-waiting`, systems check Auto fix | `POST retry-waiting` | `retry-waiting` | `retry-waiting [--dry]` | "retry the waiting jobs" |
| API overflow | the API overflow switch on the tab | `GET/POST settings {apiOverflow}` | `settings`, `overflow` | `overflow on\|off\|get` | "turn API overflow off"; actions `claude-accounts.overflow-on\|off` |
| A switch by hand | | | | `switch <job> --from <acct> --model <m> --why <reason>` (exit 6 = wait) | |

Turning overflow **on** sends jobs to paid API accounts, so over REST/MCP/voice it is Brett's own signed-in click (the
same rule as raising a spend cap). Turning it off, and reading it, is open to everyone. The host CLI is direct.

## Installed on landing
- `deploy/account-switch-install.mjs install|status`, called by the claude-accounts plugin's install hook. It covers
  the switch log folder, the `account_switches` table, the notify types, the watchdog rule and the launcher path.
- Build rule `account-switch-install` (phase after, VPS) runs `status` as its check. Branches without the installer
  pass the check.
- `framework/spec/EXPECTED-STATE.md`: a section on switch relaunches.

## UI
Builds → Claude accounts now has two tabs (framework `TabGroup`): Accounts and **Switches**. The Switches tab has
two framework `DataGrid`s (waiting jobs, then the switch log), the API overflow switch and Retry waiting jobs.
Tokens only.
- **Layouts:** three, as settings assets (stacked / side by side / compact). The setting is
  `axf.claude-accounts.switches.layout`.
- **UI Review:** item `r-20261130-572e6f30`, waiting for Brett's pick.

## Tests (all green)
- `bash deploy/test/claude-headless-switch.test.sh` (new, CI): a fake claude hits a weekly limit on w1. The run moves
  to w2 with the same `--model`, with one record and one FYI. With only an Opus-only subscription and an API account
  left (overflow off), it waits: one record, one wait alert.
- `node --test apps/console-web/plugins/build-orchestrator/split-switch.test.mjs` (new, CI).
- `node deploy/account-switch.test.mjs`: 30 checks, notifications included.
- `node --test deploy/watchdog/`: 38 (4 new for the account-limit rule).
- `node --test deploy/lander/test/`: 187 (1 new: no fix-timeout while waiting).
- `python3 apps/console-web/plugins/claude-accounts/test.py`: 118 (the health item, switches/waiting routes, overflow
  owner rule).
- Checks: `check-account-switch.mjs`, `check-json-data-writes.mjs`, `check-console-control.mjs`, `check-theme.mjs`,
  `check-controls.mjs`, `check-chrome-assets.mjs`, the plugin lifecycle check, `notify-control/test.py`, and
  `tsc --noEmit`.

## Known limits
- A lander fix session that waited and then resumed counts its timeout from the resume. If the original session had
  already ended, the next fix session starts after that timeout, and it counts as a fix.
- The Pipeline Autofixer's own restart loop resumes it after a wait. The retry pass only marks its record resumed.
- No Android/Kotlin twin. The picker and detector are reference engines in `framework/core` with golden fixtures.
