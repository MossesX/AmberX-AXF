# Claude handoff: Handoff Session prompt recreates the open threads (handoff-session-threads)

Built Dec 8 2026 on Fable, step s1, branch `claude/handoff-session-threads--s1` (lands through PR #1157).

## What changed
The copied Handoff Session prompt ends with **Threads to recreate**: one entry per open thread, each with a first
message ready to paste, and one instruction telling the other account to start one thread per entry (one chat per
task, each with its own row in `_claude/THREADS.md`, never several in one session).

- **Three sources.** Unfinished changes (every branch or worktree with uncommitted files or commits not pushed, plus
  open Codebase changes entries), open pull requests, and a hand-written list.
- **One thread per piece of work.** A PR on an unfinished branch joins that branch's entry. A hand-written entry that
  names a thread already found (its title, its branch, or `PR #n`) becomes a note on it.
- **First message.** What the thread is, branch and PR, where it stopped, what to do next, and to read the rules and
  `_claude/THREADS.md` first. Uncommitted files name their worktree and machine. Secrets are redacted.
- **Hand-written list.** Edited in Tools → Claude handoff → Handoff Session → Threads to recreate on the other
  account: add, edit, remove, move up and down. Stored as one document through the console's data layer (data-store@1,
  key `plugins/claude-handoff/handoff-threads.json`), so uninstalling with data removes it.
- The older one-per-line list moves into the new list the first time it is read.

## Files
| File | Role |
| --- | --- |
| `threads.mjs`, `threads.test.mjs` | pure collector and git-output parsers |
| `threads-prompt.mjs`, `threads-prompt.test.mjs` | pure renderer of the prompt block |
| `server/handoff_threads.py`, `server/test_handoff_threads.py` | storage: list, add, edit, remove, reorder, import |
| `ui/HandoffThreads.tsx`, `ui/handoff-threads.css` | the editor (framework controls, layout-only CSS) |
| `docs/threads-to-recreate.md`, `docs/threads-to-recreate.help.md` | how it works; plain-English help |
| `handoff-core.mjs`, `handoff.mjs`, `server/__init__.py`, `web/ui.tsx`, `web/store.ts` | wiring: git read, routes, the screen |

All under `apps/console-web/plugins/claude-handoff/`. Plugin version 0.3.1 → 0.4.0.

## Decisions taken (nobody was watching)
- **The step brief was cut off** at 2000 characters in the builds store (every copy), so the last two of its six plan
  steps were not readable. From the file list they were the docs and the wiring plus this report; both were done.
- **Work on the default branch is not a thread.** The console's own checkout has thousands of changed data files on
  `main`; listing it would bury the real threads.
- **A clean branch whose remote branch is gone is not unfinished.** It was pushed and then merged or dropped.
- **Runner files are ignored** when counting uncommitted files (`.axf-*`, `<worktree>.jsonl`, `<worktree>.log` at a
  worktree's root); otherwise every headless build worktree would count as unfinished.
- **Caps:** 30 unfinished changes, 30 PRs, 100 hand-written threads. Git is read for at most 15 seconds, newest
  branches first: this VPS has 365 worktrees and 1095 local branches, and reading them all took minutes.
- **The console passes the saved list to the CLI on stdin** (`session --threads-stdin`), so the prompt has it in every
  data-store mode, not only when the file is on local disk.
- Entry headings changed from `### Thread 1: title` to `### 1. title` with a `Source · Branch · PR` line.

## Checks
- `node --test threads.test.mjs threads-prompt.test.mjs`: 18 pass.
- `python3 server/test_handoff_threads.py`: 33 checks pass.
- `python3 test.py` (routes, CLI, core, installer, look): passes up to the lifecycle check, which in the build worktree
  trips on the runner's untracked `.axf-brief.md`; it passes on a clean copy of the commit.
- `npm run build` (tsc + vite) passes. `check-theme`, `check-controls`, `check-toolbars`, `check-chrome-assets` pass.
- A real run on the VPS gave 60 threads (30 unfinished, 30 PRs) in about 20 seconds.

## Open
- UI Review: the editor is waiting there as `r-20261208-c3e715d0` (desktop and phone, list and empty; sent as a single
  option: a small list editor made only of framework controls has no layout or asset choice to offer).
- Known look: a long first message shows on one line in the multi-line field until it is edited. That is how the
  framework's multi-line TextField draws in the preview build; the plugin does not restyle controls.
