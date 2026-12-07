# MAIN-HOLD — main-hold@1, main is green before anything else builds or lands

Status: contract since Nov 28 2026 (build `ci-skip-gate`, Fable step s2). Brett, Nov 28 2026: "Main has to pass CI
before anything else gets built or merged. After a CI skip, nothing new builds or lands until main is green again."
and "Once main is patched, every open build and branch re-pulls (merges) main before it continues building or lands."

Reference engine: `framework/core/main-hold.mjs` (pure: no I/O, no clock, no git; every function returns a new record
and time comes in as `at`). Fixture: `framework/spec/fixtures/main-hold.json` (`spec/check-main-hold.mjs`, `--write`
regenerates the `out` blocks). Kotlin twin deferred: Android port on hold (Brett, Oct 21 2026); the row for PORTING.md
is owed by the step of this build that owns that file.

## What it is

The CI skip gate lets a build land without CI in a few named cases (docs only; the only red check is on the build's
last step). That is a bet on main. This contract is what covers the bet: one record that says whether main is trusted
right now, and three rules that follow from it.

1. **A skip starts a hold.** The moment a CI skip merges, nothing new builds and nothing lands until CI on main has
   passed on a commit that contains the skip.
2. **Red main is fixed forward, by Fable.** If CI on main fails, a Fable fix-forward session is wanted. It is the only
   work that builds and lands through the hold. Nothing is reverted.
3. **Patched main is re-pulled.** Once the fix is green on main, every build and branch that was open merges main
   before it continues or lands.

The engine decides; it does nothing. The dispatcher asks it before starting a build or a step, the lander before
merging, the watchdog feeds it CI on main and starts the fix-forward. Those callers are other steps of the build.

## The record

```json
{
  "$axf": "main-hold@1",
  "state": "clear | watching | red | fixing | patched",
  "since": "ISO time the state was entered",
  "skip": { "build": "build id", "pr": "945", "mergeSha": "merge commit on main" },
  "redSha": "the commit CI failed on",
  "fix": { "session": "", "build": "", "startedAt": "", "attempts": 0 },
  "patchedSha": "the green commit that ended a red main",
  "repull": { "requiredSince": "ISO time main was patched", "done": ["build or branch ids that merged it"] }
}
```

`skip` is `null` when no skip is on record. `fix.attempts` counts fix-forward sessions started in this red period and
is zero again once main is green. `repull.requiredSince` empty means no re-pull is owed. `redSha` and `fix.build` are
additions to the shape in the build brief: the first tells a real patch from a green re-run, the second lets the record
name the exempt build.

| State | Means | Builds and lands | Fix-forward wanted |
| --- | --- | --- | --- |
| `clear` | main is green, nothing owed | yes | no |
| `watching` | a CI skip merged, CI on main has not answered | no | no |
| `red` | CI on main failed | no | yes, until the attempts run out |
| `fixing` | a fix-forward session is on it | no | no (one at a time) |
| `patched` | main is green again after red, the re-pull is owed | yes, once the build merged main | no |

```
            afterSkip                 onMainCi red              onFixStarted
  clear ───────────────▶ watching ───────────────▶ red ───────────────────▶ fixing
    ▲                       │                       ▲  ◀── onFixEnded (not pushed) ──┘ │
    │      onMainCi green   │                       └──── onMainCi red, newer commit ──┤
    ├───────────────────────┘                                                          │
    │                                              onMainCi green (a new commit)       │
    └──── settle (every open build merged) ◀── patched ◀───────────────────────────────┘
```

## Transitions

**`afterSkip(state, { build, pr, mergeSha, at })`**: `clear` or `patched` → `watching`. A re-pull owed from an earlier
patch stays owed. A second skip while `watching` keeps `since` and records the newest merge, the one CI has to answer
for. While `red` or `fixing` nothing changes: the hold is already on and the first skip stays on record. In practice a
second skip cannot land during a hold, because `blocksLanding` is true.

**`onMainCi(state, { sha, conclusion, at, covers })`**

- Verdicts: `success` is green; `failure`, `timed_out`, `startup_failure` are red. Anything else (pending, `cancelled`,
  `skipped`, `neutral`) is no verdict and changes nothing.
- `covers: false` marks a run on a commit that does not contain the skip merge or the fix. It proves nothing and is
  ignored. The engine cannot see ancestry, so the caller either passes `covers` or only feeds runs at or after
  `skip.mergeSha`.
- Green from `watching` → `clear` (or back to `patched` when a re-pull was already owed).
- Green from `red` or `fixing` → `patched`: `patchedSha` is the green commit, `repull.requiredSince` is `at`, `done` is
  emptied (a build that merged an earlier patch merges this one too), the fix record is reset.
- Green on the same commit that was red (a re-run, the failure was a flake) patched nothing: → `clear`, no re-pull.
- Red from any state → `red`. That includes `clear` with no skip on record: the rule is that main passes CI before
  anything else builds or lands, however main got red.
- Red while `fixing`: on the commit already known red, nothing changes (the session is working on it). On a newer
  commit, the session's push did not fix main: → `red`, attempts kept, the next session is wanted.

**`wantsFixForward(state, policy)`**: true in `red` while `fix.attempts < policy.maxFixAttempts` (default 3).
`fixForwardPlan(state, policy)` gives what to start: `{ model: 'Fable', sha, skip, attempt }`. When the attempts are
used up `needsHand(state, policy)` is true instead: the hold stays, no further session starts, and the caller raises
one systems check banner item. A green main from a hand's fix releases it like any other green.

**`onFixStarted(state, session, { at })`**: `red` → `fixing`, `fix.attempts + 1`. `session` is an id or
`{ session, build, at }`. Ignored in any other state, so two sessions never run at once.

**`onFixEnded(state, { session, result })`**: the session ended and main is not green yet. `pushed` (its fix is on main,
CI pending) stays `fixing`; `failed`, `crashed`, `timeout`, `gave-up` → `red`. An end from a session that is not the
one on record is ignored. Main going green is always told through `onMainCi`.

## The gates

`blocksBuilding(state, build?)` and `blocksLanding(state, build?)` are true in `watching`, `red` and `fixing`.
"Building" is starting a build or handing a session its next step; a step already running is left to finish, its
branch cannot land anyway.

`isFixForward(build, state?)` exempts one build: it says so itself (`fixForward: true` or `kind: 'fix-forward'`), or
the record names it while `fixing` (`fix.build` is its id, or `fix.session` its session).

`mayBuild(state, build)` and `mayLand(state, build)` put the hold and the re-pull into one answer:
`{ ok, action: '' | 'wait' | 'repull', why }`. `wait` (the hold) wins over `repull`. `describe(state)` is the record
in one line for the console, the CLI and voice.

### Main is checked before anything pulls it

Brett, Dec 6 2026: "We need a rule on the VPS to check main before it pulls anything in. Before anything ever pulls
main in. Why would it even pull in a red main?" The record alone cannot answer that: it only changes when the driver is
told. So the driver (`framework/cli/main-hold.mjs`) adds one check to the gates, outside the pure engine:

- `tick` reads the CI run on main's **head commit** on every pass, hold or no hold, and gives it to `onMainCi`. A red
  head holds with or without a skip on record, the fix-forward starts, and one phone alert (`main-hold:red:<sha>`,
  notify type `main-hold.red`) says which commit, which checks and what is fixing it.
- The head's run is the push run of the CI workflow on that very commit. A commit pushed with a skip marker
  (`[skip ci]`: the builds store's bookkeeping commits) has no run by design and stands on the commit under it. A
  commit with no run and no marker is `pending` for 15 minutes, then `unknown`. An older green run never counts.
- `blocks building | landing | pulling [--build <id>] [--sha <main commit>]` answers held (exit 4) while the hold is on
  **or** the head is not green: red, pending or unknown. A read that fails is unknown. With `--sha`, the reading must
  be about that commit (the one the caller just fetched); if main moved since, the answer is held and the caller asks
  again on its next pass. The fix-forward build is let through, as before.
- The tick stores its reading when it changes and every 10 minutes; a stored reading older than 12 minutes (no tick is
  keeping it) is read again by `blocks` itself.
- Who asks: the dispatcher before a build takes the active place (`blocks building`) and before a step's worktree
  merges main (`blocks pulling`, pipeline2.mjs `pullMain` / `cutWorktree`); the lander before it works on a build
  (`blocks landing`, which covers its merge of main into the PR branch); the re-pull before its merge
  (`main-repull.mjs apply`, state `held`). A wait is never a failure: the step or build stays where it is.
- `AXF_MAIN_HOLD_WATCH=off` turns the check off; a checkout with no data store (`AXF_DATA_DIR=off`) has it off unless
  `AXF_MAIN_HOLD_WATCH=always`.

## The re-pull

`needsRepull(state, build)` is true while `repull.requiredSince` is set, in any state, unless the build:

- is the fix-forward,
- is in `repull.done`,
- carries `mainSha` equal to `patchedSha` (the main commit it last merged),
- is closed (`landed`, `built`, `complete`, `archived`, `deleted`),
- is `pending` or `queued` with no branch (it will be cut from the patched main),
- has `branchedAt` at or after `requiredSince`.

A bare branch is passed as its name or `{ id: '<branch>' }`. `markRepulled(state, buildId)` records the merge once.
`settle(state, openBuilds, { at })` closes the debt: `patched` → `clear` once none of the open builds and branches
owes it. It does nothing in a holding state, so a skip that lands while a re-pull is owed carries the debt through
the hold.

## Journal

`apply(state, event)` is one reducer over `skip`, `main-ci`, `fix-started`, `fix-ended`, `repulled`, `settle`
(`{ type, at, ... }`), so a caller can keep a journal and replay it. `norm` accepts any stored record and repairs it to
the safe side (`fixing` with no session is `red`; a re-pull owed is never dropped); `validate` says what was wrong.

## Decisions taken in this step

- Any red main holds, with or without a skip on record.
- A green re-run of the red commit clears without a re-pull; a green on any other commit is a patch.
- Fix-forward attempts are capped at 3, then a hand is asked for. The hold is never released by the cap.
- Running steps are not killed by the hold; only new work is stopped.
