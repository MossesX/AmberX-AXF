# Watchdog: a build whose work is on main stays landed (watchdog-keep-landed)

Built Nov 29 2026 on Fable, Pipeline 2.0, three steps landing in one PR:

| Step | What | Branch |
|---|---|---|
| s1 | The watchdog rule "keep landed" | `claude/watchdog-keep-landed--s1` |
| s2 | The writer that flips landed back to building, and the no-downgrade guard | `claude/watchdog-keep-landed--s2` |
| s3 | The end-to-end check of both halves, and this report | `claude/watchdog-keep-landed--s3` |

This report was written in step s3, while s2 was still running. What it says about s1 is read from s1's pushed
commit. What it says about s2 is the contract from the build's description plus what the end-to-end check measured on
main; s2's own finding and fix are in its commit (see Known gaps).

## What Brett said

The build's record of the voice note, verbatim (the only wording on file; the audio itself is not in the repo):

> Brett, Nov 28 6:15 PM (voice): landed builds keep flipping back to building (one-store via PR 955, lock-jam fix via
> PR 956). Add a watchdog rule: every pass, for each build not marked landed, check whether every step branch's commits
> are in origin/main; if so, mark it landed with the merging PR. Also find and fix the writer that flips landed back to
> building (stale step-exit records, the Builds live git sync, or the reconciler) so a landed status is never
> downgraded. One or two steps.

Both builds he named were merged (PR 955, PR 956) and still showed `building`. Their status logs on main show no
`landed` line from the lander at all: each sat at `building` until a session set it `landed` by hand (Nov 29, 01:03
and 01:42 UTC).

## The watchdog rule (step s1)

`framework/cli/watchdog-keep-landed.mjs`, hooked into the watchdog's layer 2 pass (`deploy/watchdog/layer2.mjs`) with
one line. On every pass, for each build in the builds store that is not at rest (`landed`, `built`, `complete`,
`archived`, or deleted), it marks the build landed when all three hold:

1. **Every live step has a branch on record.** A skipped step does not count; a step that never got a branch has no
   work on main, so the build is left alone.
2. **Every step branch is in `origin/main`** (the pass fetches main first). A branch counts as in main when:
   - its tip is an ancestor of main (a merge commit or fast-forward), or
   - merging it into the build's merge commit, or into main, changes nothing (how a squash merge is recognised), or
   - the merge conflicts only in files where the lander resolved it, and 80% of the lines the branch added to those
     files are in the merge commit, or
   - `git cherry` finds every one of its commits already applied (a rebase merge or cherry-pick).
   A deleted branch is judged by its recorded commits: the ones on the step record, and the tips the rule noted on
   earlier passes (`<watchdog dir>/keep-landed.json`).
3. **The merge commit is known.** The newest commit on main's first-parent log that names one of the build's PRs
   (`… (#123)` or `Merge pull request #123`), else a `Land <build id>: …` commit, else the build's recorded merge
   commit once git confirms it is on main. Without a merge commit the build is never landed: a branch with no commits
   yet is "in main" too, and proves nothing.

The write goes through the builds store API: status `landed`, the PR number (from the merge commit, else the build's
recorded PR), `mergedAt`, the merge evidence (`landed.pr`, `landed.sha`, CI as recorded for that commit) and a note
`Watchdog (keep landed): … marked landed; it was building.` by `watchdog`. The store's own guards still judge it
(done-means-merged@1, the Pipeline 2.0 status contract). A refusal is logged as `keep-landed-refused` and tried again
after 6 hours, never forced.

By hand: `node framework/cli/watchdog-keep-landed.mjs scan` (dry run, every open build and its verdict) and
`… run` (one pass). `AXF_WATCHDOG_KEEP_LANDED=off` switches the rule off.

## The writer that flips landed back (step s2)

Three writers were suspected: stale step-exit records, the Builds live git sync, and the reconciler. The end-to-end
check runs each one against a landed build on a scratch store, on main as it is today without s2's guard. Result:

| Writer | What it did to a landed Pipeline 2.0 build on main (no guard) |
|---|---|
| Stale step-exit record (`pipeline.mjs exit-record`, exit 1 and exit 0) | Build stays `landed`. The step itself still changes (`building` → `failed` or `completed`). |
| Pipeline 2.0 step exit (`pipeline2.mjs step-exit`) | Build stays `landed`: the store refuses `landed → build-complete` as "forward-only". The step still changes. |
| Builds live sync, older non-landed copy (`pullFrom`) | Build stays `landed`: newer wins, and the landed copy is newer. |
| **Builds live sync, newer non-landed copy from origin/main (`pullMain`)** | **Build flips to `building`.** The PR text survives, the merge evidence (`landed.pr`, `landed.sha`) is lost. |
| Reconciler plan setting `running`, `building` or `pending` (`applyPlan`) | Build stays `landed`: refused by the status contract. |

So the measured culprit is the **Builds live git sync**. Its merge is newer-wins per build, and the path that takes
main's copy into the store (`pullFrom` → `adoptStore`) runs the done-means-merged guard but not the forward-only
status contract that stops the other two writers. Any copy of the build stamped later than the landing replaces it. A session that still holds the build as
`building` and writes anything to it after the lander's write is exactly that copy.

The guard s2 was asked to add, from its step description:

- The store's write path refuses a write that would move a build from landed / complete to building, queued, built or
  pending, and journals the refusal with the writer's name.
- Two exceptions: an explicit restore (`builds-store.mjs restore <id> <rev>`), and an addendum that adds new steps.
- A stale step-exit record for a landed build is dropped.
- The Builds live merge treats landed as winning over any non-landed status, whatever the timestamps say.

The two halves cover each other: the guard stops the downgrade at the write, and if a writer still gets past it, the
watchdog's next pass marks the build landed again from git. The end-to-end check shows the second part on today's
main: after the sync flips the build, the next watchdog pass puts it back to `landed` with PR 77.

## The checks added

| Check | Step | What it covers | Run |
|---|---|---|---|
| `framework/spec/check-watchdog-keep-landed.mjs` | s1 | The pure verdict (all branches in main → landed with PR; one branch not in main, no branches, already landed → untouched; deleted branch with recorded commits → landed), the merge commit search, the write against the store guards, and the git side on a throwaway repo | `node framework/spec/check-watchdog-keep-landed.mjs` |
| `framework/spec/check-landed-no-downgrade.mjs` | s2 | Stale step-exit after landing, sync with an older and a newer non-landed copy, a reconciler pass, explicit restore still works, an addendum with new steps still reopens | `node framework/spec/check-landed-no-downgrade.mjs` |
| `framework/spec/check-keep-landed-e2e.mjs` | s3 | Both halves together, below | `node framework/spec/check-keep-landed-e2e.mjs --strict` |

The end-to-end check builds a throwaway git repo (bare origin plus a clone) and a scratch builds store, and runs the
real modules in child processes. Nothing outside its temp folder is read, written or published.

1. Two Pipeline 2.0 builds are `building`, step s1 `completed`, step s2 still `building` (its exit never arrived).
   One build has both step branches squash-merged into origin/main as `Land keep-landed-demo: … (#77)`. The other
   has only its first step branch in main.
2. One watchdog pass (`watchdog-keep-landed.mjs run`): the pass fetches origin/main; the merged build is `landed`
   with PR 77 (read from the merge commit, since no PR is on the record), the merge commit, and a watchdog note. The
   other build is untouched. A second pass does nothing.
3. Nine writes, each alone on the build as the landing left it, then all nine in a row: two stale `exit-record`s,
   two `step-exit`s, the sync with an older copy, the sync with a newer copy fetched from origin/main, and three
   reconciler plans. After each the build must still be `landed` with PR 77 and its merge evidence.
4. A final watchdog pass leaves the build `landed`, and the unmerged build was never marked landed.

Flags: `--strict` fails when a half is missing (use it on the joined tree), `--verbose` prints what each writer
answered, `--keep` leaves the temp folder.

Results on the s3 branch (main plus this step):

- Alone: passes, 3 checks, 2 skips. Each skip names the missing step.
- With s1's module copied in (not committed here): passes, 15 checks, 1 skip. The watchdog half is fully asserted.
- The no-downgrade half printed 3 downgrades without the guard: the newer-copy sync alone, and the status and merge
  evidence after all nine writes in a row. These are the lines s2's guard has to turn green.

**Not run: the joined tree.** s2 had not pushed when this step finished, so the script has never run with the guard
in place. The first `--strict` run on the lander's branch is the real test.

## Known gaps

- **s2's finding is not in this report.** The table above is what the e2e check measured on a scratch store. s2 was
  asked to read the journal history of the two real builds; that journal could not be read from the s3 worktree
  (`builds-store.mjs history` answered `builds/journal/2026-10 not found`). If s2 names a different or a second
  writer, its commit message is the authority.
- **The two real builds may never have been flipped by a writer at all.** Their status logs show no lander `landed`
  entry before the manual one. That fits a newer-copy sync wiping the landing, and it also fits the lander never
  recording it. The watchdog rule fixes both cases; the guard fixes only the first.
- **The e2e check detects s2 by its check file.** `check-landed-no-downgrade.mjs` present means "the guard is in this
  tree". If s2 ships the guard under another file name, the no-downgrade half stays observe-only and passes without
  asserting anything, unless run with `--strict`.
- **Steps of a landed build can still change.** A stale exit moves step s2 from `building` to `failed` or
  `completed` while the build stays `landed`. The e2e check prints this as a note and does not fail on it. s2's
  "stale step-exit is dropped" would stop it; nothing asserts that end to end.
- **The reconciler is tested at `applyPlan`, not `reconcile()`.** A full run needs GitHub and fetches in the real
  checkout. The plans used have the shape `reconcile()` builds (a status in `set`, with its reason).
- **The sync is tested at `pullFrom` and `pullMain`.** The push side (`syncAll` publishing a stale local copy to main)
  and the git merge driver (`mergeFile`) use the same newer-wins merge and are not run here. If the guard sits only in
  the store's write path, the merge driver can still write a downgraded store file in a checkout.
- **Legacy builds@1 builds are not in the e2e check.** It seeds Pipeline 2.0 builds only. The status contract that
  already stops the step-exit and reconciler writes applies to Pipeline 2.0; a legacy build has no such protection
  until s2's guard.
- **The watchdog rule needs a merge commit it can name.** A build merged under a commit subject with no PR number and
  no `Land <id>:` prefix, and with no recorded merge commit, is never marked landed. That is on purpose (see rule 3).
- **A landed build with a red merge commit stays unlanded.** The store's done-means-merged guard refuses it, the rule
  logs `keep-landed-refused` and retries every 6 hours. Nobody is paged for it.
- **The e2e check is not wired into CI by this step.** s3 owns two files only. Add the `--strict` run to
  `.github/workflows/android.yml`, next to s1's check, when the PR is joined.
