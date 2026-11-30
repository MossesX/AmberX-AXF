# Saved Claude logins never end up on a spent refresh token

Brett, Nov 9 2026: "Why is it expiring when it gets a new refresh token every time? ... we need to do something about that so it doesn't happen."
Addendum 1: the build failing is the check (no test before a run); a refresh-token failure is not a no-credits failure; both statuses show in the orchestrator and in Claude settings.
Addendum 2: out of credits until a date is known to the orchestrator, and no sign-in is tried before that date.

## History
The first attempt (PR #412, Nov 12) was closed unmerged and its branch deleted. Since then main changed how logins are kept:
every build on an account shares one config dir (`<accounts>/.shared/<name>`, builds-share-one-claude-login-write), and
the token saver has a host lock plus a lineage of spent tokens. That covers the root cause #412 fixed with per-copy
registration and keepers, so this attempt does not port that part. It builds what main still lacked: the addenda.

## What changed
- `deploy/claude-workers.mjs`
  - `hitOf` returns `refresh` when a failed run says its refresh token is spent ("could not be refreshed", `invalid_grant`, …), apart from `usage` (limits, out of credits) and `auth` (other login failures).
  - `markLimit(kind: 'refresh')` benches the account until it is signed in again. It records the hashes of the tokens it failed on, and `limitOf` ends the bench as soon as the account holds a different token. 30 days is the outer bound. `auth` keeps its 10-minute retry.
  - "out of credits until Dec 3[, 2026][, 9am]" parses as the reset (`parseReset`: "until" counts only right after a credits or limit message). The reason reads `out of credits` (or `out of API credit` for an API balance).
  - A sign-in failure on an account already out of credits until a date keeps that date (`outUntil`). The row reads "out of credits until … UTC; sign in again after that" (`then: refresh`).
  - `signin` refuses while the account is out of credits until a date its message gave (`--force` overrides). The sign-in's output is logged via `script(1)`, and `signin-done` benches the account if Claude answers "out of credits until …".
- `deploy/claude-headless.sh`: a `refresh` hit benches and moves the run like any limit. Run-end records map it to `auth` (the framework's `RUN_END_LIMITS`), so no engine change.
- Orchestrator (`pipeline-core.mjs` `limitWhy`): "sign-in expired (refresh token spent): sign in again", "out of credits until …", "login failed until …". The self-check counts `refresh` as not signed in. Exit reasons in `pipeline.mjs` and `pipeline2.mjs` say "sign-in expired".
- Claude settings (`claude-accounts/web/limit.tsx`, used by Accounts and Job routing): the chips read Sign-in expired (red) / Out of credits until … / Out until … / Login failed. The reason shows under the row. Sign in is disabled, with the reason, while out of credits until a date.
- Systems check: new `claude-signin` item ("Claude sign-ins"). It goes red when an account's refresh token is spent, and its Start sign-in fix (ask first) starts the sign-in for that account. Accounts out of credits until a date are listed in the summary and never asked to sign in.

## Tests
`deploy/claude-workers.test.mjs` (new block: refresh kind, sign-in ends it, credits date, carried date, refused sign-in, signin-done). The test now also clears `AXF_ACCOUNT_SWITCHES` from the session environment.
`claude-accounts/test.py` 107, `build-orchestrator/pipeline.test.mjs` 72, `worker-routing` 54, `claude-token-save` 34, `claude-shared-login` 14, `notify-control` 133, `systems-check` 230.
The end-to-end tmux parts of `claude-workers.test.mjs` / `claude-login.test.mjs` and `build-orchestrator/test.mjs` fail on this VPS on plain main too (host environment). CI runs them clean.

## Deferred
No framework/core engine change, so no Android twin. `RUN_END_LIMITS` stays `usage|auth`. A later build may add `refresh` there with fixtures.
