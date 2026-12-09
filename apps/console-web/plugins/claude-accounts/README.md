# Claude accounts

The Claude logins on the VPS: one runs the console, the others can be workers that only run headless jobs.

It is a thin front on the host script `/usr/local/bin/claude-account` (`list | save <name> | use <name> | who`).
Saved logins stay in `/root/.claude-accounts/` on the host. The active one is copied to `/root/.claude/.credentials.json`.

## Where

- Settings → Plugins → Claude accounts, or Builds → Claude accounts
- Banner chip with the active account: tap it to switch
- Account mode (one account or multi account) at the top of both: see below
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

## Account mode: one account or multi account

`accounts.mode` is `one` or `multi` (default `multi`; rule 33, Dec 7 2026).

- **One account:** the console and every VPS build use the one account Brett picked. Every other account (workers,
  API keys) is off for builds, no routing rule applies and nothing switches accounts: a build whose account hits its
  limit stops and says so on the build.
- **Multi account:** the routing under *Worker accounts* and *Job routing*.

- **Who:** Brett only, by his own signed-in click. The console token (sessions, MCP, voice), a non-admin and another
  plugin can read the mode; a change is refused with 403. In one-account mode the same holds for switching the console
  to another account: his own Switch moves the pick with it, anyone else's is refused.
- **Where:** *Account mode* at the top of Builds → Claude accounts, of Settings → Plugins → Claude accounts and of the
  banner chip's dialog (the chip reads `Claude: <name> · only`). Deep link: action `claude-accounts.mode` (the page) or
  `claude-accounts.one-account` (the dialog).
- **Console control:** `setting:accounts.mode` (one | multi) and `setting:accounts.account` (the pick) can be found
  and read; both are marked owner-only, so the UI driver never presses them.
- **REST:** `GET /api/plugins/claude-accounts/mode` (mode, account, whether the console is on it, the options,
  `canChange`), `POST …/mode {mode: one|multi, account?}`. `GET` / `POST …/build-account` are the older spelling.
- **MCP / CLI:** `claude_accounts_mode` · `axf claude-accounts mode` read it. `set-mode` exists so a caller is told why
  it is refused. Host: `node deploy/claude-workers.mjs mode`.
- **Capability:** `axf.claude-accounts@1` `mode()` (read). `set_build_account()` is refused.
- **Where it is kept:** `accounts.mode` and `accounts.account` in the Claude settings document
  (`/projects/_shared/_data/claude/settings.json` → `values`), where `deploy/claude-workers.mjs` and the expected-state
  watchdog read them on every call. The change goes through `axf.claude-settings@1` when that service lists the keys;
  until it does, this plugin writes the two values into the same document (merged, one atomic replace, every other
  value kept). The pick is mirrored to `buildAccount` in workers.json (claude-workers@1) for `deploy/worker-routing.mjs`,
  `deploy/claude-headless.sh` and the dispatcher (`pipeline-core.mjs` `accountViews`).
- **Takes effect:** from the next build on; running builds keep theirs. When the console is on another account,
  picking asks the usual held switch.
- **Only subscription logins** can be picked: an API key bills per token.
- **Layouts:** three settings assets (`claude-accounts-mode-switch`, `-segmented`, `-cards`), picked by the setting
  `axf.claude-accounts.mode.layout`.

## Worker accounts

The console stays on the active account. An account marked as a worker is never made active. It only runs headless jobs,
each on a private copy of its login, so several subscriptions work at once.

- **Which worker:** `deploy/claude-headless.sh` asks `deploy/claude-workers.mjs route` for every job launched without
  `--account`: saved, not active, not limited, fewest running jobs, then list order. No worker free = the job runs on the
  active account, with a note on the build, and the systems check item *Claude worker accounts* turns red.
- **Failover:** a worker that hits its limit is out until the reset time in Claude's message (else 5 hours); one whose
  login fails is out for 10 minutes. The run moves to the next worker and is told to carry on from the worktree. The
  active account never changes for this. The console's own switch (AI keys `/switch`) skips workers.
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

`python3 apps/console-web/plugins/claude-accounts/test.py` and `node deploy/claude-workers.test.mjs`

## Rotated tokens

A Claude refresh token is spent by every renewal, so `deploy/claude-token-save.mjs` carries each new pair to every store
of that login at once: a build's watcher (and its release) for its private copy, the `axf-claude-token-save` cron (every
minute) for the live login and for pairs AI keys renews. A store is rewritten only when it holds a token that login has
already spent, so a login that doesn't match its account name can never overwrite another account.
