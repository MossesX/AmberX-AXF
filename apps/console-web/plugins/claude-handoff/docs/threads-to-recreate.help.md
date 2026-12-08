# Threads to recreate

**Where:** Tools → Claude handoff → Handoff Session.

When you move to another Claude account, the chats you had open do not come with you. **Handoff Session** copies a
summary of everything still open, and its last part, **Threads to recreate**, lists each open thread with a first
message you can paste. The other account starts one thread per entry: one chat per task, never several in one session.

## What gets listed by itself

- **Unfinished changes:** every branch or worktree with files that are not committed, or commits that are not pushed,
  and every change still running in the Codebase changes log.
- **Open pull requests:** each one that is not already covered by an unfinished branch.

## What you add

Some threads only you know about: a chat on claude.ai, something waiting on your decision. Open **Threads to recreate
on the other account** and use **Add a thread**:

- **Title:** the name the new thread gets.
- **First message:** what the thread is, its branch or PR, where it stopped and what to do next. Leave it empty and a
  short one is written from the title. You do not need to say "read the rules first": that is added for you.

Tap a thread to change it, then **Save**. **Move up** and **Move down** change the order they are listed in.
**Remove** takes it off the list.

## Good to know

- If you list a thread that was already found (same title, its branch name, or `PR #51`), it is not listed twice: your
  text is added to that entry as a note.
- Files that are not committed exist only on the machine they are on. The first message says which machine and folder,
  and to commit and push from there first.
- Pull requests are read from GitHub. Without a GitHub token on this console the prompt says they were not read.
- Don't put secrets in a title or a first message. Anything that looks like a key is hidden in the prompt.
- The list is the plugin's own data: uninstalling the plugin with its data removes it.
