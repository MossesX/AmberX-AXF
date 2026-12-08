# Threads to recreate (Handoff Session)

The Handoff Session prompt ends with a **Threads to recreate** part: one entry per open thread, each with a first
message that is ready to paste. It tells the other account to start one thread per entry: one chat per task, each
with its own row in `_claude/THREADS.md`, never several in one session.

## Where the threads come from

| Source | What counts | Read from |
| --- | --- | --- |
| unfinished changes | A branch or worktree with uncommitted files, or commits that are not pushed. Open Codebase changes entries (running, queued, or without a result) count too and are joined to their branch. | git in the console's checkout, and the change log |
| open PR | Every open pull request that no unfinished branch already covers. | GitHub (needs `GITHUB_TOKEN`) |
| hand-written | Threads only a person knows about: a claude.ai chat, something waiting on a decision. | the list kept in the console |

One piece of work is one thread:

- An open PR on an unfinished branch joins that branch's entry instead of getting its own.
- A hand-written entry whose title is the title or branch of a thread already found, or `PR #<n>` of a listed PR, is
  folded into that entry as a "Note from the other account".
- Two hand-written entries with the same title (any case) are one.

Left out on purpose: work on the default branch itself, a clean branch whose remote branch is gone (it was merged or
dropped), and the files a headless session's runner leaves at a worktree's root (`.axf-*`, `<worktree>.jsonl`,
`<worktree>.log`). At most 30 unfinished changes, 30 pull requests and 100 hand-written threads are listed, newest
unfinished work first. On a machine with hundreds of worktrees git is read for 15 seconds, newest branches first.

## What an entry looks like

````
### 2. Unfinished work on claude/voice-notes

Source: unfinished changes · Branch: `claude/voice-notes` · PR: [#51](https://github.com/…/pull/51)

```text
This thread picks up unfinished work from another Claude account: branch `claude/voice-notes`. PR #51 (draft)
"Voice notes" is open on it. Where it stopped: 3 uncommitted files (…); 2 commits not pushed; last commit "…" (2 h ago).
… What to do next: check what is on the branch and the PR (CI, conflicts), tell me where it stands, then finish it
once I pick a model. Before anything else read `CLAUDE.md`, the rules files and `_claude/THREADS.md`, and add a row
for this thread to `_claude/THREADS.md`. This thread works on this one item only.
```
````

Every first message says what the thread is, its branch and PR, where it stopped, what to do next, and to read the
rules and `_claude/THREADS.md` first. A hand-written first message is used as written, with the rules line added when
it does not already name `_claude/THREADS.md`; left empty, a short one is written from the title. Uncommitted files
exist only in their worktree, so the message names the worktree and the machine and says to commit and push from there.
Secrets are redacted.

## The parts

| File | What it does |
| --- | --- |
| `threads.mjs` | Pure collector: `collectThreads({ worktrees, changes, prs, handwritten, lines, now })` returns the de-duplicated list of `{id, source, title, branch?, pr?, prUrl?, firstMessage}`. Also the parsers for git's output. |
| `threads-prompt.mjs` | Pure renderer: `threadsPrompt(entries)` returns the markdown block. |
| `server/handoff_threads.py` | The hand-written list: `list_entries`, `add`, `edit`, `remove`, `reorder`, `import_lines`. |
| `ui/HandoffThreads.tsx` + `ui/handoff-threads.css` | The editor in Tools → Claude handoff → Handoff Session. |
| `handoff.mjs` | `unfinishedWork()` reads git; `session` puts it all together. |
| `handoff-core.mjs` | `sessionThreads()` and `sessionMd()` call the collector and the renderer. |

## The hand-written list

One document, `handoff-threads.json` (`handoff-threads@1`: `{entries: [{id, title, firstMessage}]}`), in the plugin's
data folder. It is read and written only through the console's data layer (data-store@1, key
`plugins/claude-handoff/handoff-threads.json`), so it follows the namespace's mode and is removed with the plugin's
data on uninstall. A title is at most 120 characters, a first message 4000.

Routes (console token, under `/api/plugins/claude-handoff/`):

| Route | Does |
| --- | --- |
| `GET threads` | the list and its limits |
| `POST threads` `{title, firstMessage?}` | add one (last) |
| `PUT threads/{id}` `{title?, firstMessage?}` | change one; only what is sent changes |
| `DELETE threads/{id}` | remove one |
| `POST threads/order` `{ids}` | reorder; ids left out keep their order after the named ones |

The older one-per-line list (`Title: where it stood`, the `threads` field of `POST session`) still works: its lines
move into the saved list the first time the list is read, and the old text is cleared.

The console passes the saved list to the CLI on stdin (`handoff.mjs session --threads-stdin`), so the prompt has it in
every data-store mode. Run by hand, the CLI reads the copy in the data folder.

## Tests

```
node --test apps/console-web/plugins/claude-handoff/threads.test.mjs apps/console-web/plugins/claude-handoff/threads-prompt.test.mjs
python3 apps/console-web/plugins/claude-handoff/server/test_handoff_threads.py
python3 apps/console-web/plugins/claude-handoff/test.py        # runs all of the above, plus the routes
```
