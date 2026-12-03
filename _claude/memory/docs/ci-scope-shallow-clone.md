# CI scope on a shallow clone

How the "CI scope (what changed)" job gets its changed-file list without the whole history. The full checkout
(`fetch-depth: 0`) cost 9.5 min on PR 1072 and 15 min on PR 1073 before any check started.

## Who does what

- The workflow (`.github/workflows/android.yml`) fetches. It checks out shallow and partial (depth 2, `blob:none`),
  fetches the base (`git fetch --no-tags --filter=blob:none --depth=1 origin main`, or the base SHA) and may deepen in
  small capped steps until `git merge-base` answers.
- `framework/cli/ci-scope.mjs` only reads. It never deepens, never unshallows and never fetches history. The one fetch
  it makes is the queue heads on a push to main, and on a shallow clone that fetch takes the tips only (`--depth=1`).

## What the script needs from git

- A base commit and a head commit, both present in the clone. From `--base` / `--head`, else `AXF_CI_BASE` /
  `AXF_CI_HEAD`, else the default: the commit before the push on a push to main (`--before`), `origin/main` everywhere
  else, and `HEAD`. So the workflow's base fetch must leave `refs/remotes/origin/main` behind, or pass the base SHA.
- Trees for both commits. Blobs are not needed: every diff runs with `--no-renames`, so a `blob:none` clone downloads
  nothing. A rename shows up as two paths (the old one and the new one), which can only add checks.
- On a push to main, depth 2 is enough for the "already tested" answer: the merge commit and its parents (the merged
  branch head is a parent).

## How the list is read (`diffFiles`)

| The clone holds | Diff | Result |
| --- | --- | --- |
| base, head and a merge base | `git diff --name-only <base>...<head>` | what the change touched, same as a full clone |
| base and head, no merge base (history cut) | `git diff --name-only <base>..<head>` | every path that differs between the two trees: the change plus what main did since. More checks, never fewer |
| no base or no head, base = head, or the diff fails | none | everything changed: every part runs |

An unreadable diff is never an empty list. Before this, a failed `git diff` read as "no files" and every heavy job was
skipped.

The job log says which row applied, one line on stderr: `ci-scope: merge-base diff …`, `ci-scope: two-dot diff … (no
merge base in this clone …)` or `ci-scope: <why>: everything`.

## Checks

`node framework/spec/check-ci-scope.mjs` builds throwaway repos and proves each row: a full clone, a shallow
`blob:none` clone with the merge base in reach (same list as the full clone, no commit fetched), a clone with the
history cut (two-dot, still shallow afterwards), a missing base, and a tree missing from the clone.
