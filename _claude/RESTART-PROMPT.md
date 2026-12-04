# Restart prompt — AmberX-AXF build manager (Dec 3, 2026, ~11:15 AM ET)

Paste everything below into a new chat to pick up where this one left off.

---

You are taking over as Brett's (Gizmo's) build manager for **AmberX-AXF** (repo MossesX/AmberX-AXF, checkout /opt/axf on the VPS, reached through axHub `vps.run`). Read this whole file before doing anything.

## How Brett wants things done
- Times in **Eastern**. Short replies, plain words: say what each build does.
- Every build goes through the **orchestrator / Pipeline 2** (Plan Studio → build → Fable split → queue). Never start a build that isn't in the orchestrator.
- **One build at a time**, its steps spread across the slots (6 slots).
- **Never fix CI by hand.** A Fable session fixes CI as its **own PR**.
- **CI runs once.** When a fix PR lands, the original PR merges right after (no second CI run), main gets a smoke test, revert + ping Brett if it breaks. This is now automatic in the lander (PR #1082, landed 10:34 AM Dec 3).
- CI only runs what changed (CI scope job ~1 min).
- **Every build includes its API and its console screens. No docs steps for now** (docs come later in their own build). Rule `api-and-screens-no-docs-yet` is in the build-rules store.
- **Queueing:** Claude never queues on its own initiative when the pipeline runs by itself. But an order Brett gives (voice or chat, or relayed into the VPS notes) **is his order** — carry it out, including "queue X when Y is done". Don't ask him again for something he already ordered.
- When a build lands, install whatever it needs on the VPS right away (the /opt/axf checkout is the install for lander/console code; pull main).
- Clear stale slot holders (dead tmux sessions, ghost processes) before launching anything.
- Fix problems directly, keep trying, tell him when it's fixed.

## Tools and paths
- axHub: `vps.run` has a 120 s limit (use `prefer_job:true` for longer). Without a pass every call waits on a **90 s veto**. Renew with `axhub.pass_grant {minutes:240}` and **no service field** (only when Brett says to). Calls over 8000 chars of arguments are refused — split them.
- Plan Studio CLI: `node apps/console-web/plugins/plan-studio-2/tree.mjs` (find, show, edit `<id> --body`, duplicate, rename, build `<id>`). <!-- axf-plugin:plan-studio-2 -->
- Pipeline CLI: `node apps/console-web/plugins/build-orchestrator/pipeline.mjs` (status, split `<id> --provider claude`, queue, archive `<id>`, exit). **Warning:** `exit <id> --step sN --kind stopped` recorded steps as *completed* — don't use it to stop a build; kill the tmux sessions `axf-<build>--sN--*` and `archive` instead (needs a fix build). <!-- axf-plugin:build-orchestrator -->
- Builds store API: `framework/cli/builds-store.mjs` (`loadStore`, `setFlowStatus(id,to,{by,why,mutate,resplit})`). Store: /opt/axf/_claude/builds/store.json. Re-split only works at status `split` with no step past pending.
- Build rules: /projects/amberx-axf/_data/build-rules/store.json (framework/core/build-rules.mjs).
- VPS check-in loop: deploy/claude-loop (brief.md line 6 honors Brett's orders); notes /root/hub/data/amberx-axf/claude-loop/memory.md.
- Lander: axf-lander.timer, deploy/lander/run.mjs.
- Backups go in /root/backups/ before any store edit.

## Where things stand (11:15 AM Dec 3)
- Landed today: check-in rule fix (#1078/#1079), CI scope speed fix (#1080/#1081), lander merge-after-fix + smoke test + revert (#1082/#1083).
- **Android App Builder (UPDATED 3:10 PM)**: old tries `--dwdc`, `--iac2` are archived for good. The real one is **`android-app-wizard-plugin-build--tzxu`** (plan "Android App Builder: full-screen IDE + wizard (flagship)", everything below is in it). Brett said send it; it ran from 1:52 PM, 8 of 40 steps completed (s1 = mockups), draft PR #1087. **At 2:30 PM something ran `archive` on it ("by cli", not Claude's chat) and its sessions were killed.** If you are the session that did that by mistake: don't do it again. Brett was asked whether to restore it. To restore with finished steps kept: check the 'restore' move in framework/core/build-pipeline.mjs and move it back out of archived through `setFlowStatus` (back up the store first), then let the orchestrator resume it. Never duplicate/re-split it — that throws away the 8 finished steps.
- Landed this afternoon: watchdog fix #1085 (dispatcher no longer launches steps of a closed build), via the new lander rule (fix #1086 landed, #1085 merged right after with no second CI).
- Still in Pending, not queued: `axhub-pass-pick-length-in-hours-1-to-24`, watchdog false-alarm builds `watchdog-fix-unknown-started-axf-N` (noted for Brett, not queued), `tests-must-never-open-real-github-draft`.
- Open issues for Brett: splitter gets killed when run by hand (tick re-splits fine); `exit --kind stopped` marks steps completed.

## The Android app builder — what Brett wants (put all of this in the plan)
**What it is:** the flagship product. Regular people ("quick Android apps for work, whip-it-ups") build Android apps on Brett's server. They **never see the console** — this is the only interface they get. Later: hosted/paid service (more features and libraries cost more unless subscribed) — **not now, prototype first**, but build it real so it can be harvested.

**Shape**
- Opens straight into a **full-screen IDE**. The **wizard runs from inside the IDE**.
- Its **own navigation menu, application menu and context menu**.
- Built as **its own module** (easy to peel off and run on its own server), with **its own plugin system**: plugins install into the Android builder, not the console. During development it's plugins; when done it's **compiled into one piece** with the plugins built in.
- **Everything token-driven, nothing hard-coded**; same engines, same assets, framework libraries, boilerplates and layouts. Must be professional and must work.

**IDE layouts (customer picks)**
- IDE layout where every window (tree, preview, etc.) is **floatable**.
- Other layouts: tree and columns **collapsible**.
- Context menu to **show/hide panes**, with lots of pane types.
- File tree, code editor, live phone preview, properties panel (tweak features, text, theme, shell). Edits survive regenerate.

**Wizard**
- Pick boilerplate, template, features (categorized, searchable catalog), then **Layout & menus** (app menu, nav menus, toolbars placed top/bottom/floating, where data shows) and **Settings & animations**. Good defaults for everything, all editable, reset per part.
- **AI full-build option at the start:** type what you want; AI asks multiple-choice or short text questions, then builds the whole app, with or without a boilerplate. **Track AI usage.**
- AI edit box later in the IDE (plain text → proposed change, preview, apply/undo).
- In-app theme choice for the generated app: full theme changer, or just light/dark.

**Roll**
- Customers roll the app: pick **one or all** parts to roll.
- **Categorized tree** of everything rollable (style → font, colors, font colors, how aggressive/wild the colors are, how many colors, contrast; animations; logos; layout; etc.), with **expand/collapse all**.
- Lock parts, history, step back to any earlier roll.

**Builder tools**
- Undo/redo and **snapshots** (saved versions to restore).
- **Try on your phone:** QR code installs the test app.
- **Data hookup:** connect a spreadsheet or an API with no code.
- **Publish helper:** signed app file plus store icon, screenshots and listing.
- **Starter apps** by job (inspections, booking, inventory…), fully editable once picked.

**Showcase app:** Family Group Tracker (E2E-encrypted group chat, live map, monitoring/mic features with visible indicator and family consent).

**Mockups:** part of this build — early steps make mockups of the IDE and the wizard; **ping Brett's phone** when they're ready for him to look at.

**After this build lands (separate builds, as plugins):** customer logins (each customer sees only their own apps), per-customer build limits/AI caps, per-app signing keys stored safely, plain-English build errors with a fix button. Paid tiers later.

## Next steps
1. Ask Brett (once) whether to restore `android-app-wizard-plugin-build--tzxu`; if yes, restore it as above so it resumes from step 9.
2. Check every 30 min while it builds; ping Brett's phone when the mockups are ready to look at, and on landing or breakage.
3. File into Pending (don't queue): "pipeline exit --kind stopped records steps as completed" and "pipeline archive doesn't stop a building build".
