# Standing rule from Brett (Dec 6 2026): check main before anything pulls it

Brett's words (voice): "We need a rule on the VPS to check main before it pulls anything in. Before anything ever pulls main in. Why would it even pull in a red main?"

Applies to the dispatcher, the lander, the watchdog, every fix session, every hand build and every Claude session.

1. Before anything pulls or merges main, it checks main: is the last full CI run on that exact commit green?
2. Green: go on.
3. Not green, or not known: do not pull. Hold, start the fix-forward for main, and send Brett one phone alert in plain words: main is red, since when, which check, what is fixing it.
4. When main is green again, everything that was held pulls the patched main and goes on.
5. Brett is told the same hour main goes red. Never days later.

Status on Dec 6 2026, 9:15 PM: enforced by code, on main and running on the VPS (PRs 1140 and 1144, hand build pipeline-doctor-1).
- One gate: `node framework/cli/main-hold.mjs blocks building|landing|pulling [--build <id>] [--sha <main commit>]`. Exit 0 = go, exit 4 = held, with the reason in plain words. It holds while the CI run on main's exact head commit is red, still running, or not known. A `[skip ci]` bookkeeping commit stands on the commit under it. An older green run never counts.
- Who asks it: the dispatcher before a build starts and before a step merges main; the lander before it works on a build (that covers its merge of main into a PR branch); the re-pull (`main-repull.mjs apply`); the VPS's own update script (`/usr/local/bin/axf-console-update`) before it resets the checkout to main.
- A red main: the lander's tick (every minute) reads main's head, starts the hold and the Fable fix-forward, and raises one phone alert (`main-hold:red:<sha>`, type "Main is red"). Not known or still running: everything waits, no fix-forward.
- Cost: after a merge, main's CI takes about 30 minutes when the merged code was not already tested as it is. For that time nothing new starts, lands or is pulled, and the VPS stays on the commit before.
- Not covered: a hand build's first worktree is still cut from main without the check (a hand build is how a person fixes a red main). The other apps' update scripts (X Gallery mockup, static site) are not gated.
- Not proven live: a real red main since the change (the fix-forward start and the alert are proven by tests only). On Dec 4 the fix-forward session was stopped by the VPS watchdog as "belongs to no open build"; whether that can still happen is not proven.
- Off switches (never use them to get past a hold): `AXF_MAIN_HOLD_WATCH=off`, `AXF_UPDATE_MAIN_GATE=off`.
Details: framework/spec/MAIN-HOLD.md, "Main is checked before anything pulls it".
