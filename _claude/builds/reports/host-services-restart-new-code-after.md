# Host services restart on new code after every pull

Build `host-services-restart-new-code-after`, step s1. Nov 29 2026.

## What broke

The seven host daemons (`axf-builds-live`, `axf-host-api`, `axf-hub-sync`, `axf-maintenance-actions`,
`axf-shipped-features`, `axf-systems-check`, `axf-agent-swarm`) all run `deploy/host-services/axf-hostd.mjs` from
`/opt/axf`. A Node process loads its code once. The update cron pulled main every 5 minutes, but nothing restarted the
daemons unless a file under `deploy/host-services/` itself changed, so a fix in a file a worker imports
(`framework/cli/builds-live.mjs`, the shipped-features ledger) was on disk and not running. On Nov 29 they were still on
code loaded Nov 28 11:29 AM: builds-live kept committing the 19 MB `store.json` and shipped-features kept the 105 MB
ledger upload churn until a manual restart at 4:01 PM. Nothing on any screen said which code a daemon ran.

## What changed

**The hook: `deploy/host-services/code-refresh.mjs`** (spec: `framework/spec/HOST-SERVICES.md` → "New code after a pull").

- Every daemon records the commit it started on (read from `.git` at start, no git binary) and reports it with what it
  is doing: `GET /v1/running` → `{ commit, startedAt, pid, busy }`, and in every heartbeat.
- `run` compares each daemon's start commit with HEAD and restarts only the ones whose **own** files changed: the
  runner, the worker, everything they import, the manifest. A builds status commit or a web change restarts nothing.
- One at a time: the next restart waits until the last daemon is active again and answers with a new commit. A daemon
  that does not come back ends the pass. The host API goes last. Never two refreshes at once (lock file).
- A daemon mid-job (a tick or an action in flight) is waited for (90 s), then skipped; the next call takes it. A
  daemon that gets SIGTERM lets its job finish first (up to 20 s).
- Restart, not HUP: a HUP cannot reload ES modules. Recorded choice.

**Every path that updates `/opt/axf` or puts code on main calls it:**

| Path | Where |
|---|---|
| update cron, every 5 min, right after the pull, changed or not | `axf_update_script` (`AXF_UPDATE_AFTER_PULL`), set by `deploy/install-console.sh` |
| `deploy/install-console.sh` | after the host services block |
| `deploy/install-data.sh` | after the deploy log line |
| builds-live pull and sync | `axf-task builds-live-pull` / `builds-live-sync` |
| lander, when a build has landed | `deploy/lander/run.mjs` → `code-refresh.mjs pull` |
| Autofixer, after its own merge | `fix-cycle.mjs` `finishMerged` → `code-refresh.mjs pull` |
| systems check runner, every pass that finds a stale daemon | `axf-task code-refresh` |

`pull` runs the host's own update script at once (the one cron runs, under the same lock) and then the refresh, so a
merge reaches the running daemons in seconds instead of on the next cron tick.

**What is shown:**

- Settings → Plugins → Host services (and the Systems check's Host services panel): each daemon's row says
  "Runs commit abc123def, loaded 2 h ago · current", or a warning note "Runs old code: commit …, loaded …, N of its own
  files changed on main since (…)". Shots: `host-services-restart-new-code-after/`.
- Systems check: `host-service:<id>` (and `host-api`) turns amber when a daemon is up but on old code, with the commit,
  the load time and the files; its Auto fix restarts the unit. The commit is in every check's details.
- The host's own `host-code` item (systems check runner): "being restarted now" on the pass that finds a stale daemon,
  amber when it is still stale one pass later, with Auto fix `host-code`.
- `_data/host-services/code.json` (`host-code@1`) holds the last verdict per daemon; each restart is a line in
  `history.jsonl`.

## Choices made (nobody was watching)

- **The lander and the Autofixer do not move `/opt/axf` themselves.** There was no post-merge pull in either: the cron
  was the only pull. A second `git reset` outside the update script would make the cron see "unchanged" and skip the
  console rebuild, so they run the update script itself instead.
- **Runs in its own systemd unit** (`systemd-run`) when called with `--detach`: the builds-live pull is a child of
  `axf-builds-live`, and a hook inside that cgroup would be killed by the restart it asks for.
- **A daemon that reports no commit is restarted once.** That is every daemon on the first deploy of this change.
- **Only the checkout the units run from is touched.** In a worktree or a test clone `run` and `pull` do nothing.
- **Ticks are not in the list**: each run is a new process on the checkout's code.
- **The state field is `runs`**, not `code`: `code` is already the error code in host-service-state@1.

## Tests

- `node deploy/host-services/test-code-refresh.mjs` (new, in CI): 20 checks. Pure rules; the pass against a fake host
  (only stale, one at a time, host API last, mid-job waited then skipped, a dead daemon ends the pass, dry run);
  `headCommit` on loose, packed, detached and worktree refs; end to end with three real daemons behind a stub systemctl
  (a status commit restarts nothing, a commit to one worker's import restarts that worker only and the new code runs,
  a commit to `axf-hostd.mjs` restarts all three in order, the host API shows each commit, the lock); every caller.
- `python apps/console-web/server/tests/test_host_services.py`: new `test_stale_code_is_flagged`.
- Still green: `test-hostd.mjs` (31), `test-sudoers.mjs` (6), `check-host-services.mjs`, `framework/deploy/test.sh` (58),
  lander tests (181), Autofixer `fix-cycle.test.mjs` (17), console `npm run build`, theme / controls / toolbars / chrome
  checks.

## Not tested live

Nothing was restarted on the VPS from this branch. The first real run is the deploy of this change: the installer
re-installs the host services (their files changed), which restarts all seven on the new runner; from then on each
reports its commit. Check after the merge: `node /opt/axf/deploy/host-services/code-refresh.mjs status`.

## Limits

- The code set follows relative imports. A file a worker reads at run time (a JSON it opens on each pass) is read fresh
  anyway; a worker that caches such a file for its whole life would not be restarted when it changes.
- Programs a worker starts through `axf-task` are new processes each time and were never stale.
- The sudoers file on the VPS has no `code-status` / `code-refresh` lines until the installer runs; until then the
  systems check runner's two new tasks are refused and its `host-code` item says it cannot tell.
- The shots script's row opener was stale (its click timed out); it now presses "Open all".

## UI Review

The Host services row change (the commit line and the old code warning) is waiting in UI Review:
`r-20261129-7a35afca`, group "host-services-restart-new-code-after - Nov 29 5:49 PM", desktop and phone shots, sent as
a single option (one text line and one framework Note inside an existing row detail). PR 1006 is not ready until
Brett approves it there.
