# Handoff Dec 7 2026, 10:35 AM Eastern: Tighten Up Watchdog at rule 39; log library filed

Follows handoff-2026-12-07-tighten-up-watchdog.md (8:00 AM). Written by Amber (claude.ai chat session).

## Where it stands

- Review is at rule 39 of 84. Next is rule 40.
- Rules 40 to 84 are NOT decided. At 10:12 AM Brett told Amber to decide all of them herself and keep a detailed log; at 10:14 AM he stopped it before anything was written, to design the log library first. Ask him how he wants 40 to 84 done before deciding any.
- Who decided: rules 1 to 36 are Brett's decisions. 37, 38 and 39 were Amber's calls that Brett agreed with (his words: "I did up to thirty six. The rest were you.").
- axHub pass (everything, no irreversible) is live until about 12:06 PM Eastern.

## Plans in Plan Studio 2.0 (all parked, nothing sent)

- tighten-up-watchdog: one item per rule with its decision. 42 items: rules 1 to 39, two new rules after 14, one new item after 25 (builds store fields).
- watchdog-rule-support-builds: everything that has to be changed or built. 21 items. The last two were added at 10:29 AM: "Log library" (11 items inside) and "Rule decision log" (7 items inside). Brett: it runs after the rules.
- tighten-up-watchdog-clash-check: empty; for a second pass on Fable.
- watchdog-checks-reality-not-labels-slots: draft, not sent; it is rule 1's build.

## How Brett wants the review run

- One rule at a time, in order. Say what the rule DOES, in small pieces. Say any duplicate or conflict FIRST, then the call.
- Check each rule against all the other rules AND against the decisions already made today. He was angry when a call ignored a rule made earlier the same day.
- One rule per job. An honor-system rule gets enforced by the system or dropped.
- His decision goes on that rule's item in tighten-up-watchdog; anything to build goes in watchdog-rule-support-builds.
- No excuses. Short replies, plain words, Eastern time.

## Decisions so far

B = Brett decided. A = Amber's call, Brett agreed.

1. Watchdog checks what is really running (slots, live sessions), not labels. KEEP (B). Clashes found: 71 (dispatcher already clears stale slot holders: same job, two doers; Amber's call is fold 71 into 1), 63 (hard build limit already counts live sessions; rule 1 should use that count), the 20-minute stale setting (a clock, not reality), the watchdog's habit of stopping sessions that belong to no open build and filing a fix (made junk builds B-0008, B-0009, B-0038). The 3-minute grace is fine.
2. Stuck means no progress, not a clock running out. KEEP (B). Not fully checked against the others when decided. The new "last seen alive" field supports it.
3. Something watches the watchdog. KEEP (B). A tiny separate check (cron) on the watchdog's "I'm alive" stamp; pings Brett if it goes stale. A dead watchdog cannot notice itself.
4. No junk fix builds. KEEP (B). Stop the junk session, log it, ping the phone; file one fix into Pending only when the same problem keeps repeating; never queued on its own.
5. No spending without a reason. KEEP (B). Before any retry, relaunch, account switch or fix session, a checked reason is logged. No reason, no spend.
6. Every watchdog action is logged and pushed to the phone, batched. KEEP (B). Phone Connect has been offline since Nov 27; Brett: he will deal with it when the review is done.
7. Only the lander merges. CHANGE (B). Lander merges by default; an on/off switch on VPS Configuration on the rule's row; a one-merge override through the API only on Brett's own order, never a session's own choice. Duplicate: 45 says the same; Brett asked to be reminded at 45; Amber's call there is delete 45.
8. CI green on the exact commit that lands. KEEP (B). GitHub alone would merge red; this is the lander acting on the result.
9. Tests right after the lander remakes generated files. KEEP (B). Brett did not fully follow this one and has a note for later.
10. Theme tokens only, no hard-coded styling. KEEP (B).
11. Framework controls only, never raw ones. KEEP (B).
12. Toolbars marked and named; every tab bar is the framework's TabGroup. KEEP (B).
13. UI Review holds UI PRs. CHANGE (B). On/off switch (VPS Configuration, same place as 7); a phone notification on every UI change whether the hold is on or off.
14. No code clash with main. KEEP (B). Lander sorts easy clashes; a real clash adds a merge-main step to the same build. The clash is found right before the build's one CI run.
NEW after 14. A queued build cannot start until the previous build has completely landed (B). One build at a time, start to landed.
NEW after 14. A fix starts right away, ahead of any other build, and lands before its build; the line holds; a fix that fails ONCE stops and pings Brett (B). He rejected 3 tries: with main frozen, a failed fix is a real problem. Amber also suggested, not decided: the watchdog confirms the fix is really running; nothing merges during the hold unless Brett orders it.
15. Auto-lander. CHANGE (B). Follows the new fix rule: one fail, stop, ping the phone (was 3 tries and a banner note). Clash handling stays as a safety net.
16. Smoke test after a fix merge. CHANGE (B). Instead: run CI before landing, on the build with its fix under it; only the parts that changed.
17. CI skip. CHANGE (B). No automatic skips. Only Brett skips, through the API or a right-click Skip CI on a build in the orchestrator. After a skip nothing builds or lands until main is green. A fix for red main follows the new fix rule; its model comes from triage, not forced Fable.
18. One home card per plugin, made by the VPS. KEEP as it is (B). He tried more cards per feature and went back.
19. Every plugin has a help entry; the VPS writes a missing one. KEEP (B).
20. Every plugin action on REST, MCP, CLI and voice. KEEP and TIGHTEN (B). Every screen, dialog, pop-up and every element (field, text area, text box, checkbox) is voice-controllable: select, operate, type, Enter, Space. Small actions go through the general screen driver, not one API command each.
21. The VPS runs the rule check commands before landing. DELETE (B). Same scripts CI already runs. The checks themselves stay (10, 11, 12).
22. Read Claude settings first. CHANGE (B). Enforced: the launcher puts the settings in a headless build's brief; axHub blocks any changing call until the session has loaded them; owner-only settings change only by Brett's own signed-in click.
23. Threads log. CHANGE (B). The THREADS file is removed. Sessions Brett starts get every started, unlanded build from the builds store (Postgres) at start, enforced through axHub; headless builds get their own build's info in the brief; no carry-on block. Touches 29, 39, 52, 56, 62: remind him at each.
24. Every project has a validated manifest. KEEP (B). Runs before a build, so it is not a wasted repeat of CI.
25. One builds store, every write versioned. KEEP (B). Status lives only there. Finished states are built and landed; "complete" is dropped.
NEW with 25. Builds store fields (B): added and last-changed stamps on builds and steps (last changed is info only, not for a gate), started and finished, last seen alive (the watchdog may use it), waiting on, changed by, tries and last fail reason, predicted cost (splitter) and actual cost (launcher per step, summed at landing), fix of, PRs. Add only what is missing.
26. Every build carries Brett's exact words. KEEP (B).
27. Approve and Deny stay with Brett. CHANGE (B). By tap or his own voice, only through his own signed-in session; the console token is refused. No passcode.
28. Priority tags. DELETE (B). With one build at a time the queue's order is the priority.
29. Every step reaches main at once. DELETE (B). Status is never committed to main; it lives in the builds store.
30. Shipped features ledger. CHANGE (B). Drop Shipped features and the feature tracker; one features table in Postgres listing the builds that touched each feature; a viewer plugin later. The tracker is wired into CI and the plan tools, so removing it is a real build.
31. Every session works as the assigned agent. CHANGE (B). Folded into the one enforced session start with 22 and 23.
32. Heavy steps take turns. KEEP and ENFORCE (B). The launcher forces the lock. Still needed with one build at a time: a build runs steps side by side.
33. Console on one Claude account, workers run builds. CHANGE (B). Keep, plus a switch: multi account like now, or one account Brett picks where builds, console and everything run.
34. Orchestrator pins steps to Fable or Opus, upgrades need Brett. DELETE (B). No approval for Fable.
35. GitHub tokens from the GitHub App. KEEP and ENFORCE (B). The launcher hands every build its key. 46 repeats its token line: strip it there.
36. Opus or Fable only. CHANGE (B). A switch for automatic or manual triage; model pickers for both (any model he has; Fable locked on in automatic); manual triage rules he turns on and off, edits and adds; "Opus or Fable only" removed everywhere so another model breaks nothing; config screen with a collapsible tree and a grid of switches. 37, 38 and 58 merge into it.
37. Model upgrades need Brett. DELETE (A). Same as 34 and against his rule 34 call; clashes with 58.
38. No parked Fable rebuilds. DELETE (A). Its line moves into 36: build on the right model the first time, no redo later. Brett's reason is quality, not cost.
39. Load the rules from axHub first, or stop (go pass). CHANGE (A). Loading the rules joins the one enforced session start; the THREADS part is dropped; the go pass stays as a switch Brett controls.

## Number fixes

The VPS build rules are 18 to 75 in the order of plugin_read gate/build-rules-list (doer vps). Two numbers were said wrong on the call:
- "Pull main in before every step" is rule 66, not 52. Rule 52 is "The Build orchestrator tracks every build" (it points at the old tracker file and THREADS).
- Emergency builds is rule 74, not 73. Rule 73 is "Only Brett queues builds". The rule 28 talk said to settle emergency at 73: it is 74.

## Flags for the rules still to come (Amber's reading of the rule texts, not decisions)

- 40 change-log: honor system, no check; a second record of builds next to the builds store; it is a log, so a log library candidate.
- 41, 42, 43, 67: four UI Review rules; check against 13. 42 has Claude ask Brett for a group name: honor system.
- 44 record every session, 49 session shows in progress: session-start jobs; candidates for the one enforced session start.
- 45: duplicate of 7. Brett asked for the reminder. It also says auto-land is off by default: check against 15.
- 46: repeats 35's token line; "never merge a PR" overlaps 7.
- 47: says pushes come from the AmberX Android app, but rule 65's text says AmberX is being retired for Phone Connect. Looks stale. Ties to 6 and 13.
- 51 rebuild log: writes a log file in the repo and commits shots with skip-ci; log library candidate.
- 52: points at the tracker file 25 made a read-only export, at THREADS (gone with 23) and at committing the tracker (gone with 29). Amber's call: delete. Brett asked for the reminder.
- 53 build profiles: only one profile (all) exists now.
- 54 small steps: overlaps 60 (splitter makes steps of 30 minutes or less) and 64.
- 55: model badge; check against 36 now that any model is allowed.
- 56: duplicate, settled on 23. Delete. Brett asked for the reminder.
- 57 recurring work goes to hired agents: overlaps 31.
- 58: merges into 36 (agreed on 36).
- 59 glossary and catalog: reads the feature tracker that 30 removes; may be the same list as the features table.
- 60 build pipeline: repeats "only Brett queues" (73); "Launch builds without asking ON queues split builds by itself" clashes with 73; "a crash, 3 runs at most" clashes with rule 5 and the one-fail stance; the dispatcher starting the next build when a slot is free clashes with the new one-build-at-a-time rule; "Fable only where needed" vs 36.
- 61, 62 (headless runs get no MCP and no CLAUDE.md chain) vs 22, 39: the direction already chosen is that the brief carries the settings, rules and the build's own info. 62's THREADS part is dead.
- 63 hard build limit (default 8): overlaps 32 from another angle; rule 1 should use its live count.
- 64 parallel step groups, 74 emergency builds: check against one build at a time, 32 and 63.
- 65 CI only for what changed: "main skips the CI run after a merge" may count as an automatic skip, which Brett banned on 17. Raise it.
- 66 pull main before every step: its premise (main keeps moving under a build) is gone with one build at a time; a safety net at most.
- 68 account switch, 72 try a named account: check against 5 and 33.
- 71: same job as 1; fold into 1 (earlier call).
- 73: keep; duplicate line in 60.
- 74 emergency: a second way to jump the line now that 28 is deleted; "takes every free slot" vs the fix-goes-first rule.
- 76 to 84 watchdog settings, live values at 10:15 AM: enabled true, staleMin 20, graceMin 3, maxRetries 3, intervalMin 1, cooldownMin 5, retryOtherAccount true, fyi batch, fillSlots false. staleMin is a clock (rule 2). maxRetries 3 and retryOtherAccount clash with rule 5 and the one-fail stance. Earlier calls, not decided by Brett: keep the 3-minute grace (78), change 83 (kill a session only after its slot and log are checked), drop 84 (fix builds for unknown sessions).

## Gaps, said straight

- The exact list for items 76 to 84 was only in the first session's import, which never landed. The 9 setting keys are known. The two actions (stop a session, file a fix build) are not in the settings read. Rebuild that list before reviewing 76 to 84.
- The gate rules (7 to 17) were not re-read in this session.
- "The rule screen" for the decision log: Amber reads it as VPS Configuration (Rules and Build rules tabs). Not confirmed with Brett.
- The name "Looks": the framework had a look token set (tokens.look) retired Nov 1 2026; the new Look store must not collide with it.
- Brett has no single logs plugin. Separate logs exist: axHub approvals log, Codebase changes log, watchdog Cleanups log, rules History in VPS Configuration.

## Open elsewhere (from the 8:00 AM handoff, not rechecked)

- Phone Connect offline since Nov 27, so no alerts reach Brett.
- 3 stale rows: B-0003, B-0024, B-3522.
- 7 builds on hold and 4 failed, stopped, waiting for Brett's go.
- Viewer menu cut-down on its own branch, not merged.


---

# Update Dec 7 2026, 10:50 AM Eastern: all 84 rules are called

This replaces 'Where it stands' above. Everything from rule 40 on above ('Flags for the rules still to come') has now been decided; the plan items hold the calls.

## What happened after 10:35 AM

- Brett gave the log library its own plan: Plan Studio plan log-library (parked). It holds his words, the 11 pieces, and what he added: every log in the framework conforms to the library; a log browser lists every log and says whether it conforms; one that does not can be ported; the library takes over the regular log when built. The support plan has one line pointing to it.
- Brett: do a regular rule decision log for now, default look, guessing at the library. Its item is in watchdog-rule-support-builds. A first version exists as a Claude page titled Rule decision log (87 rows: every rule and the 3 new ones, who decided, why, clashes).
- Brett told Amber to decide rules 40 to 84 on her own and report one line each. Done. Each rule has its item in tighten-up-watchdog (87 items now) with the call, the reason and the clashes, marked as Amber's call.
- watchdog-rule-support-builds has 22 more items, one per change that needs building (51 items counting the ones nested under the rule decision log).

## Amber's calls, 40 to 84

- Cut: 40, 45, 52, 56, 66, 84.
- Merged: 42 into 43; 58 into 36; 62 into 61; 67 into 41; 68 into 70; 71 into 1; 72 into 33.
- Changed: 44, 46, 47, 49, 51, 53, 57, 59, 60, 74, 79, 82, 83.
- Kept: 41, 43, 48, 54, 61, 63, 65, 69, 76, 77, 78, 80, 81.
- Kept and enforced: 50, 55, 64, 70, 73, 75.

Who decided, whole review: Brett 1 to 36 and the 3 new items. Amber 37 to 39 (Brett agreed) and 40 to 84 (Brett handed them over).

## Numbering of 76 to 84

Rebuilt from the live settings read (build-orchestrator/recovery-watchdog-settings), in the order it returns them: 76 enabled, 77 staleMin, 78 graceMin, 79 maxRetries, 80 intervalMin, 81 cooldownMin, 82 retryOtherAccount, 83 fyi, 84 fillSlots. The first session's 'change 83' (watchdog stops a session) and 'drop 84' (watchdog files fix builds for unknown sessions) are NOT these: they are the expected-state watchdog's two actions, now covered under rules 1 and 4 and noted on items 83 and 84.

## Corrections to things said earlier today

- staleMin 20 is not a bare clock: its description is 'a session with no output for this long is hung'. It is rule 2's measure. Kept.
- 'Pull main before every step' (66) has never run: no check, no last result. It was described on the call as running.
- Rule 53's text (one profile, all) is out of date: there are build stores now, 'default' and the active 'Fresh Dec 4'.

## Needs Brett

- Confirm Phone Connect is the app that delivers pushes (rule 47).
- 65: main skips its repeat CI run after a merge. Amber kept it as not the kind of skip he banned on 17. He can overrule.
- 60/73: the 'launch builds without asking' switch only queues builds Brett himself ordered. Confirm.
- 46: protecting main on GitHub and a secrets scan are Amber's suggestions, not his decisions.
- 74: 'every free slot' against the emergency command's '2 emergency slots'.
- 'The rule screen' for the console log: Amber read it as VPS Configuration. Not confirmed.
- Second pass: the clash-check plan (tighten-up-watchdog-clash-check) is still empty. Amber checked each of 40 to 84 against the other rules and today's decisions while deciding; Brett has not said whether he still wants the separate pass.

## Live problems seen at 10:42 AM while reading the watchdog (nothing was changed)

- tmux-keepalive.scope is inactive. The expected-state watchdog's own line: without it the first service to use tmux owns the server, and its cgroup kill takes every build session with it. It names a script to put it back (deploy/tmux-keepalive/keepalive.sh). Not run: Amber has not read what the script does, and builds were running.
- The expected-state watchdog expects 1,086 builds; the active store has 39. It flags a store jump on every pass since the Dec 4 clean start.
- The left-over-rows watch (rows.enabled) is off.
- The phone was last seen 11 days ago.
