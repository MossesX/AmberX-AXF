# Claude accounts

The Claude logins on the VPS: one runs the console, the others can be workers that only run headless jobs.

It is a thin front on the host script `/usr/local/bin/claude-account` (`list | save <name> | use <name> | who`).
Saved logins stay in `/root/.claude-accounts/` on the host. The active one is copied to `/root/.claude/.credentials.json`.

## Where

- Settings → Plugins → Claude accounts, or Builds → Claude accounts
- Banner chip with the active account: tap it to switch
- CLI: `axf claude-accounts list | who | use --name <n> | save --name <n>`
- Capability `axf.claude-accounts@1` (`view()`, `use(name, by)`): the same list and the same held switch for other plugins; AI keys lists these accounts beside its own keys through it
- MCP: `claude_accounts_list`, `_who`, `_use`, `_save` (voice: "switch Claude to account 2"; `account 2` becomes `account-2`)

## How it works

| What | Path | Waits for Brett? |
|---|---|---|
| list, who | ssh with the Terminal plugin's key (`axf.headless@1`, `vps_read`) | No |
| use, save | one `vps.run` through Vinny (`axf.vinny@1`) | Yes: a held axHub call |

- **Fixed commands only:** each command is a constant plus a name matching `^[a-z0-9-]{1,32}$`. There is no free-form shell.
- **No credentials:** the plugin never opens a credentials file. From `claude auth status` it keeps only the email and plan.
  Answers carry names, the active marker, email and plan.
- **Owner only:** a signed-in non-admin gets 403. Brett's session and the console token can ask. The hold is what
  guards the change: Deny stops it, Approve runs it at once, and otherwise it runs after the veto countdown.
- **Builds:** running builds keep their account; new launches use the active one. Each headless build runs on its own
  copy of the login (`deploy/claude-login.mjs`, `CLAUDE_CONFIG_DIR`), so a logout, switch or new login here never
  touches a running build. The launcher only reads the saved logins; it never runs save or use.

## One account

Brett picks the single Claude account the console and every VPS build use (build one-account-picker, Nov 13 2026).
While one is picked, every other account (workers, API keys) is off for builds, no routing rule applies and no
account takes over when it hits its limit: the run stops and says so on the build.

- **Where:** the dropdown *One Claude account* at the top of the banner chip's dialog (the chip reads
  `Claude: <name> · only`), Settings → Plugins → Claude accounts → One account, and the Claude accounts page.
  Deep link: action `claude-accounts.one-account` (opens the dialog) or `settings.open:claude-accounts`.
- **REST:** `GET /api/plugins/claude-accounts/build-account` (the pick, whether the console is on it, the options),
  `POST …/build-account {name}` (`off` or empty = the normal routing).
- **MCP / voice:** `claude_accounts_build_account`, `claude_accounts_set_build_account` ("use account 2 for everything").
- **CLI:** `axf claude-accounts build-account` · `axf claude-accounts set-build-account --name <n|off>`;
  host: `node deploy/claude-workers.mjs build-account [<name>|off]`.
- **Capability:** `axf.claude-accounts@1` `build_account()`, `set_build_account(name, by)`.
- **How:** it is `buildAccount` in workers.json (claude-workers@1). The pick is saved at once and read for every new
  job, so it takes effect for the next build; running builds keep theirs. `deploy/worker-routing.mjs` routes every
  job to it, `deploy/claude-headless.sh` runs an explicit `--account` for another login on it, and the dispatcher
  (`pipeline-core.mjs` `accountViews`) reads it from the claude-workers rows (`buildPick`). When the console is on
  another account, picking asks the usual held switch; switching the console moves the pick with it.
- **Only subscription logins** can be picked: an API key bills per token.

## Worker accounts

The console stays on the active account. An account marked as a worker is never made active. It only runs headless jobs,
each on a private copy of its login, so several subscriptions work at once.

- **Which worker:** `deploy/claude-headless.sh` asks `deploy/claude-workers.mjs route` for every job launched without
  `--account`: saved, not active, not limited, fewest running jobs, then list order. No worker free = the job runs on the
  active account, with a note on the build, and the systems check item *Claude worker accounts* turns red.
- **Failover:** see *Failover & alerts* below. The active account never changes for it. The console's own switch (AI
  keys `/switch`) skips workers.
- **Sign in:** `claude auth login` with `CLAUDE_CONFIG_DIR` set to the account's folder, in a tmux session `axf-signin-<name>`
  the Terminal opens, so the live login is never touched. Works for a new account and to re-log an expired one.
- **Remove:** the folder moves to `~/.claude-accounts/.removed/`; nothing is deleted.
- **Records:** `session-login`, `session-part` (a run leaving an account) and `session-end` in
  `/var/tmp/axf-headless/events.jsonl` carry the account and cost; `claude-workers.mjs status` adds them up per account, and
  the build gets a note with runs and cost per account.
- **Not covered:** usage shows what the console's own runs spent, not the subscription's remaining quota. API keys are
  never workers. Two jobs on one worker share a refresh token: the first renewal spends it, so a long second job can
  lose its login and move on. Routing keeps jobs on idle workers first for that reason.

| What | How | Waits for Brett? |
|---|---|---|
| role | writes `workers.json` in the data folder | No |
| signin, remove | one `vps.run` through Vinny (`claude-workers.mjs`) | Yes |

CLI: `axf claude-accounts role --name <n> --role worker|saved | signin --name <n> | remove --name <n>`.
Host: `node deploy/claude-workers.mjs status`.

## Failover & alerts

Build `account-failover-notify`. No build dies and stays dead because of one account.

- **What counts:** a run that ends on its account's dead login (`Failed to authenticate: OAuth session expired and could
  not be refreshed`, `invalid_grant`, signed out), its usage limit, or no credits. A plain failure is not an account problem.
- **Out:** a limit is out until the reset in Claude's message; a dead login is out until the account holds a new login
  (signing it in brings it back within a minute, no 10-minute retry into a dead login); a passing auth error keeps the
  short retry.
- **Move:** the run starts again on the next account the routing rules allow (workers, then the console's account; API
  accounts only where a rule sends the job). This now covers a run on the console's own account or one asked for with
  `--account`, not only worker-routed runs. The one build account (*One account*) never hands over.
- **Wait:** every other account busy or out = the run waits for one (*Wait for an account*, default 720 min) instead of
  stopping. Past that it stops with a note, and the server watchdog retries it once an account is back.
- **Phone alert** (notify type `claude-accounts.problem`, AmberX push through the alert hub): which account, what failed,
  where the build went, and what to do (e.g. *Sign account-1 in again: console → Builds → Claude accounts → account-1 →
  Sign in*). One alert per account and problem; it closes when the account works again. When the console is down the
  alert waits in an outbox (`alerts-outbox.jsonl`) and goes with the minute sweep.
- **Screen:** Settings → Plugins → Claude accounts → *Failover & alerts*: who is out, why, since and until; the recent
  account events (out, moved, back); each login's last token refresh and who did it; *Check where each login is kept*;
  *Bring back* per account; the five settings (move on/off, most moves, wait minutes, alerts, alerts for limits).
- **Systems check:** *Claude logins* turns red while a login is dead, with since and the sign-in fix.
- **Commands:** `node deploy/claude-workers.mjs failover-set enabled|alerts|alertOnLimit on|off · maxMoves N ·
  waitMinutes N`, `clear <name>`, `events`, `status` (out / why / until, last refresh per login);
  `node deploy/claude-home.mjs status|audit`; REST `GET/POST /api/plugins/claude-accounts/failover`, `POST …/clear`,
  `GET …/logins`; the plugin's MCP / voice commands `failover`, `failover-set`, `clear`, `logins`. `AXF_FAILOVER=off`
  turns the any-account move off for one launch.
- **Troubleshooting:** a build that still stopped: its notes say which account, what failed and why it could not move
  (failover off, moved too many times, nobody came back in time). An alert that never arrived: `deploy/account-alerts.mjs
  flush` sends the outbox; *Phone alert on every account problem* may be off.

## One home per login

Every build on a saved subscription runs in that account's one shared login (`~/.claude-accounts/.shared/<name>/`), and
every renewal is written back at once, under the host's token lock, to the account's saved login and every other store
of it (see *Rotated tokens*). `.home.json` next to the saved login (login-home@1, hashes and times only) keeps the last
refresh, who did it, and the token lineage; `node deploy/claude-home.mjs audit` lists every place a login is kept
(saved, shared, live, any older per-build copy) and flags a copy that is *behind* (would spend an old token) or
*foreign* (a login no saved account knows). Why account-1 died on Nov 8: `_claude/builds/reports/account-failover-notify.md`.

## Adding an account

Terminal > VPS host > claude > /login, then **Save current login as…** right away.

Save first, because `use` copies the live login back over the active name. If you log in as someone else and then switch,
that would overwrite the old account's saved login. The plugin spots this (the email differs from the one last seen for
the active account), shows a warning and refuses the switch until the new login is saved.

## Data

`workers.json` (claude-workers@1, names in order) and `worker-state.json` (limits) sit next to `seen.json`, and neither holds a credential.

`.axf-console/plugins/claude-accounts/seen.json`: the email + plan last seen per account. The script only reports the
active account, so this is how the other rows show theirs. A saved account the console hasn't seen active yet shows
its name only. Uninstalling leaves the host script and the saved logins alone.

## Test

`python3 apps/console-web/plugins/claude-accounts/test.py`, `node deploy/claude-workers.test.mjs` and `node deploy/account-failover.test.mjs`

## Rotated tokens

A Claude refresh token is spent by every renewal, so `deploy/claude-token-save.mjs` carries each new pair to every store
of that login at once: a build's watcher (and its release) for its private copy, the `axf-claude-token-save` cron (every
minute) for the live login and for pairs AI keys renews. A store is rewritten only when it holds a token that login has
already spent, so a login that doesn't match its account name can never overwrite another account.
