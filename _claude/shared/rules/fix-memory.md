# Standing rule from Brett (Dec 6 2026): keep a memory file for every fix

Brett's words (voice): "Tell the VPS to keep a memory file every time he tries something. Keep a memory file so he knows what he's doing. And if he forgets, check it every 20 minutes to make sure he's doing the right thing."

Applies to the VPS fixer (lander fix sessions, Pipeline Autofixer, watchdog fixes), every headless build that fixes something, and every Claude session.

1. One memory file per problem: `/projects/_shared/_claude/memory/fix-memory/<problem>.md` (axHub: project `shared`, path `memory/fix-memory/<problem>.md`).
2. Read it before you touch anything. Never repeat a try it already lists as failed.
3. Before each try, append one entry: time (Eastern), who (session, build, agent), what you are about to try and why. After the try, append the result: worked or failed, the evidence (check name, error line, commit, PR) and what to try next.
4. Every 20 minutes while the problem is open, whoever is on it reads the file and checks the work against it: is the current try the one the file calls for, is anything repeating, is it stalled. Off track = stop that try, write why, go to the next.
5. When it is fixed, write what finally fixed it at the top and mark the file closed.

Status on Dec 6 2026: a written rule, and it goes in the brief of every fix build Claude files from now on. Not yet enforced by the pipeline: the lander fix session reading and writing the file, and the watchdog's own 20-minute check, need a build. That is the parked Plan Studio plan "VPS fixer keeps a memory file for every try, checked every 20 minutes".

## Phone notifications (Brett, Dec 6 2026, voice)
Brett's words: "I want notifications on my phone every time he does anything, every time that memory file is accessed, telling me what was accessed, what he did, what he wrote, what he added to it."

6. Every time a fixer reads a fix memory file or adds an entry to it, Brett gets one phone alert: which file, what was read or done, and the words that were added (300 characters at most, never a secret).
7. Until the pipeline does this by itself, the fixer sends the alert after each entry, the way deploy/claude-login-notify.mjs sends its alerts (a console alert through the axf-console container, source "fix-memory").

Status on Dec 6 2026: written rule, given to the running text thread viewer fixer through its memory file at 7:10 PM. Not enforced yet: a watcher on the fix-memory folder that alerts on every read and write belongs in the parked plan "VPS fixer keeps a memory file for every try, checked every 20 minutes".

Status on Dec 6 2026, 9:20 PM (pipeline fixer, hand build pipeline-doctor-1): the fixer sent one alert per entry and per re-read (source "fix-memory", 30 alerts), the way rule 7 says. The console took every one, but none reached the phone: the paired phone (samsung SM-S948U1, Phone Connect) has been offline since Nov 27, so every phone push fails with "offline", and ntfy and web push are off. They are in the console's alert list. To get them on the phone: open the Phone Connect app on it, or re-pair it (Settings, Plugins, Phone Connect, New code). Still not enforced by the pipeline: the watcher on the fix-memory folder (the parked plan).
