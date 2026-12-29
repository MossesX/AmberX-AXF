# The splitter's own build steps, proved on real plans and one real build (Dec 29 2026)

Build p-6b7a96df, step s-9bff7565 "Prove it on real plans, with real slots".
Rules version: d28-17da43a4 (the framework's shipped defaults).

## The short answer

Three real plans, each split both ways on a copy, with the real Fable pass, for 6 step slots. Nothing was queued,
changed or started: each plan was read once (`build-studio.plan`, a read) and saved as a file.

| Plan | Way | Steps | Start at once | Most slots used at the same time | Rounds | Models |
| --- | --- | --- | --- | --- | --- | --- |
| Move Phone Connect to the new console (p-e85c5d05) | old | 11 | 2 | 2 | 9 | 2 Fable, 9 Opus |
| | new | 13 | 3 | 4 | 6 | 3 Fable, 10 Opus |
| Phone Connect 2.0 (p-ddd3c721) | old | 22 | 1 | 3 | 16 | 7 Fable, 15 Opus |
| | new | 39 | 4 | 6 | 13 | 9 Fable, 30 Opus |
| Overlay fixes (p-12c1d5ff) | old | 6 | 2 | 2 | 4 | 2 Fable, 4 Opus |
| | new | 13 | 6 | 6 | 3 | 3 Fable, 10 Opus |

"Old" is the plan's steps kept as they are (`split`). "New" is Fable's own build steps from the whole plan
(`design`), then the file pass and Build Studio's own rounds, as the host does at a take. No design answer was
refused; one (Overlay fixes) ran past the old 420 second limit on its first try (fault 2). Every planning step of all
three plans is covered by at least one build step (counted by the dry run itself, not taken from the splitter's
word); the tables are below. Every step has a model and one line why.

One real small build then ran in a test lane with this branch's code: Fable made 5 build steps from 2 planning
steps, and **4 of them ran in 4 slots at the same time for 15 minutes 37 seconds** (07:22:44 to 07:38:21 UTC), 3 for
another 4 minutes. Times of every step are below.

**The proof found five faults. Three are fixed in this step, two are written down for Brett.** Without the first two
the real build would have run one step, then three, and Phone Connect 2.0 would have fallen back to its 22 steps.

## What the proof found

1. **Fixed. Every build step waited for build step 1.** The first real build: Fable designed 4 steps to start at
   once, and the build ran 1, then 3. Cause: a limit the plan states is carried into each build step under the line
   "From the plan's step 1 …, word for word", and the file pass read those words as "this step waits for step 1"
   (the rule meant for a person's plan text: "step 2", "Then …"). Now a build step of a design waits on what Fable
   said it waits on, and on a step before it that changes the same file; its words are not read for dependencies
   (`host/splitter.py`, `split`). The run was stopped, fixed and run again: 4 at once. No stand-in test had caught
   it, because none carried a line in.
2. **Fixed. The design was cut off at 420 seconds, and real plans need more.** Measured: Overlay fixes 318 s (and
   over 420 s on the first try, which fell back), Move Phone Connect 325 s, Phone Connect 2.0 656 s. The design
   writes every build step's full text, so it is far slower than naming files (113 to 124 s for the same plans).
   Under the old limit Phone Connect 2.0 would have been built as its 22 steps, one at a time for most of it: the
   very thing this build is to end. Now the design has its own limit, 780 s (`DESIGN_TIMEOUT_S`), and a pass says
   when it must be over (the `timeout 900` of its cron line), so a call gets what is left of the pass and is never
   cut off in the middle, which would have asked the same thing again on every pass without a word.
3. **Not fixed, for Brett. A plan bigger than Phone Connect 2.0 will not fit in 780 s** and will fall back, loudly
   (note, split log, alert). 780 s is what one pass can give. While a design is asked the pass holds the line:
   nothing else is collected or started for up to 13 minutes. The lasting answer is one of: ask the design apart
   from the pass (as a step run is), or let Fable write short texts and have the host put each planning step's own
   words into the build steps that cover it (it already does that for limits and quotes). Neither is built here.
4. **Not fixed, for Brett. Phone Connect 2.0's own lists point at the old console.** Its steps list files under
   `apps/console-web/plugins/phone-connect/`, so the brief Fable got listed 502 files of the old console and the
   framework and none of the Android app (`apps/phone-connect`). Two results: Fable planned work in the old console
   (18 of the 39 build steps list files under `apps/console-web/`), which rule 24 forbids; and it guessed the app's paths
   (`apps/phone-connect-droid/…/com/amberx/…`), which do not exist. Guessed paths are dropped and said in the log,
   and the steps were asked about once more: three of 39 (5, 6, 25) still have no file, so each runs alone and
   costs a round of its own (rounds 2, 3 and 8). With right paths the same design would start more at once.
   **That plan needs its lists redone for the new console before it is sent.** The splitter also does not look in
   an app's folder when the plan names the app only in words ("the Phone Connect app"); it does for plugins.

5. **Fixed. The pipeline's host test was not in CI.** See "A test in CI" below.

Two more things seen in the real build, outside the splitter:

- **A 10 minute step took 16 to 29 minutes.** Every step's brief tells it to run the CI-scope tests, also for one
  new page of words. The minutes Fable gives are for the work alone.
- **A headless run that puts its tests in the background and says "I'll wait" goes quiet.** Step 2's first run did
  that; the pipeline re-ran it (try 2 of 3, 4 min 30 s). It cost that slot 28 minutes.

## The three plans, old way and new way side by side

Made by `python3 apps/devconsole/plugins/pipeline/dry_split.py <plan.json> --compare --slots 6 --md` on copies of the
plans as they stood on Dec 29 2026 (all three: planned, no step started). "Most slots used at the same time" is the
biggest round, never more than the 6 slots: rounds run one after another. Minutes are Fable's own.

### Move Phone Connect to the new console: move it whole, match the hashes, then patch it (p-e85c5d05)

For 6 step slots.

| | Steps | Start at once | Most slots used at the same time | Rounds | Models |
| --- | --- | --- | --- | --- | --- |
| Old way (the plan's steps kept as they are) | 11 | 2 | 2 | 9: [1, 2] → [3] → [4] → [5, 10] → [6] → [7] → [8] → [9] → [11] | 2 Fable, 9 Opus |
| New way (Fable's own build steps) | 13 | 3 | 4 | 6: [1, 2, 3] → [4] → [5] → [6, 7, 8] → [9, 10, 11, 12] → [13] | 3 Fable, 10 Opus |

New way: 365 minutes of work, about 180 minutes on the clock when every round's steps run side by side.

Old way, step by step:

| Step | Round | Files | Model and why | Why it waits |
| --- | --- | --- | --- | --- |
| 1. Move the code whole and match the hashes | 1 | 40 | Opus (the splitter picked: A mechanical copy and hash compare, with no design work.) | Starts at once |
| 2. Move the data whole and match the hashes | 1 | 3 | Fable (the splitter picked: Schema and migration design: a holding section, a copy that can run again without doubling, and hash proof.) | Starts at once |
| 3. Patch: the door, so the new console takes the phone's calls | 2 | 8 | Fable (the splitter picked: Host internals and a cross-port contract: plugins get addresses for the first time and the sign-in wall changes.) | Waits for step 2: it needs that step's work |
| 4. Patch: pairing on the new console | 3 | 8 | Opus (the splitter picked: Plugin UI, commands and tests on top of the existing door.) | Waits for step 3: both change apps/devconsole/plugins/phone-connect/index.ts and 2 more |
| 5. Patch: commands to the phone | 4 | 7 | Opus (the splitter picked: Server logic and fixture tests against a contract that stays as it is.) | Waits for step 4: both change apps/devconsole/plugins/phone-connect/index.ts and 3 more |
| 6. Patch: the overlay's list, with a Clear all that works | 5 | 8 | Opus (the splitter picked: A plugin page, routes and tests.) | Waits for step 5: both change apps/devconsole/plugins/phone-connect/device.ts and 2 more |
| 7. Patch: approvals and vetoes with no console page open | 6 | 8 | Opus (the splitter picked: Server wiring to the hub, security checks and tests.) | Waits for step 6: both change apps/devconsole/plugins/phone-connect/index.ts and 2 more |
| 8. Patch: overlay settings and the recorders' state | 7 | 9 | Opus (the splitter picked: A plugin settings dialog, commands and tests.) | Waits for step 7: both change apps/devconsole/plugins/phone-connect/index.ts and 1 more |
| 9. Wiring: everything that reaches the phone goes through the new console | 8 | 8 | Opus (the splitter picked: Wiring, a deploy script and tests.) | Waits for step 8: both change apps/devconsole/plugins/phone-connect/index.ts and 1 more |
| 10. The Phone Connect app moves to the new address and can go back | 4 | 10 | Opus (the splitter picked: App wiring and tests; the phone's contract does not change.) | Waits for step 4: it needs that step's work |
| 11. Prove it: the phone works with the old console out of the way | 9 | 3 | Opus (the splitter picked: Tests and a plain-words report.) | Waits for step 9: both change apps/devconsole/plugins/phone-connect/README.md |

New way, step by step:

| Build step | Round | Minutes | Files | Model and why | Does the plan's step | Waits for |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Move the Phone Connect code whole and match the hashes | 1 | 25 | 40 | Opus (the splitter picked: Copying files, a manifest and a hash check script: plain wiring and tests.) | 1 | nothing |
| 2. Move the Phone Connect data whole into a holding section and match the hashes | 1 | 30 | 4 | Fable (the splitter picked: Schema and migration design: a holding section and a repeatable, hash-checked data move.) | 2 | nothing |
| 3. Phone Connect app: raise the version and show version and build number | 1 | 15 | 3 | Opus (the splitter picked: Small app UI and build file change.) | 10 | nothing |
| 4. Patch: the door, so the new console takes the phone's calls | 2 | 30 | 13 | Fable (the splitter picked: Changes the plugin contract and the sign-in wall: cross-port contract and engine internals.) | 3 | step 1, 2: Adds the token-guarded device addresses to the plugin contract, the server wall and the plugin (hello, next, ack, answer, rotate). Needs s1's hashed copy of the old device link to port from, and s2's holding section for the devices and their hashed tokens; starts only when both hashes match. |
| 5. Patch: one place per part, so the later patches each own their files | 3 | 30 | 16 | Fable (the splitter picked: Heavy refactor of how the plugin is put together, on top of the new device-address contract.) | 3 | step 1, 4: Breaks the plugin into parts with one file each and wires them once into commands, the door, the page and the desktop. Needs s4's door, device-link.ts and device-store.ts to hang the parts' device addresses and queue on, and s1's copy for the old plugin's full list of commands. |
| 6. Patch: pairing on the new console | 4 | 25 | 3 | Opus (the splitter picked: Plugin routes, page and tests on the framework; security-minded but ordinary work.) | 4 | step 1, 4, 5: Builds pair, revoke, forget, the list of phones and the pairing page. Needs s5's part file and seam to hang commands, addresses and the page section on, s4's door and device store for tokens, and s1's copy of the old pairing to port from. |
| 7. Patch: commands to the phone | 4 | 30 | 3 | Opus (the splitter picked: Implements an existing contract against its fixtures: server work and tests.) | 5 | step 1, 2, 4, 5: Builds the command queue's kinds, url policy and expiry. Needs s4's device link and queue (next, ack, answer), s5's part file and seam, s1's copy of the old engine to port from, and s2's holding section for the commands still waiting. |
| 8. Patch: the overlay's list, with a Clear all that works | 4 | 30 | 3 | Opus (the splitter picked: Plugin page, routes and tests on the framework.) | 6 | step 1, 2, 4, 5: Builds the overlay panel page and its addresses (list, seen, clear, dismiss, act). Needs s4's door for the token-guarded addresses, s5's part file and seam, s1's copy of the old overlay menu to port from, and s2's holding section for the notifications. |
| 9. Patch: approvals and vetoes with no console page open | 5 | 30 | 6 | Opus (the splitter picked: Server relay, security checks and tests against an existing contract.) | 7 | step 1, 2, 5, 7, 8: Makes axHub's waiting approvals reach the phone with no console page open and passes Brett's tap to the hub. Needs s8's overlay list for rows that wait for an answer and act, s7's command queue to show the pop-up card, s5's part file, s1's copy of the old approvals and popups code, and s2's holding  |
| 10. Patch: overlay settings and the recorders' state | 5 | 30 | 4 | Opus (the splitter picked: Plugin UI on the framework, settings commands and tests.) | 8 | step 1, 2, 5, 7: Builds the overlay's settings, the dialog on the new desktop and the recorders' state. Needs s7's command queue for the overlay commands and recorder status, s5's part file and dialog seam, s1's copy of the old settings code and assets, and s2's holding section for Brett's settings. |
| 11. Wiring: everything that reaches the phone goes through the new console | 5 | 30 | 10 | Opus (the splitter picked: Wiring, deploy scripts and tests.) | 9 | step 1, 5, 7: Sends the new console's notices straight to the phone, retires the old carrier behind a setting, and writes what must change in axHub. Needs s7's command queue (notify, url policy, expiry) to send through, s5's part file and the index.ts and shared.ts it left, and s1's copy for the old console's ale |
| 12. Phone Connect app: move to the new console's address and go back if it fails | 5 | 30 | 10 | Opus (the splitter picked: App link logic, screen and unit tests; the contract itself is kept.) | 10 | step 3, 6: Lets the app pair with the new console, switch after hello and the overlay page work, and go back by itself. Needs s6's pairing on the new console (its address, code rules and answers) to pair against, and s3's version line in PairView.kt, strings.xml and build.gradle.kts, which it builds on in the  |
| 13. Prove it: the phone works with the old console out of the way | 6 | 30 | 5 | Opus (the splitter picked: A drill, tests and plain-word reports.) | 11 | step 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12: Proves the whole move end to end with the old console's address refused and lists what was patched and taken out. Needs every step it proves: s1's copy to compare against, s2's data, s4 and s5's door and parts, s6 pairing, s7 commands, s8 the overlay's list, s9 approvals, s10 settings and recorder s |

Every planning step and the build steps that do its work (all covered):

| The plan's step | Build steps |
| --- | --- |
| 1. Move the code whole and match the hashes | 1 |
| 2. Move the data whole and match the hashes | 2 |
| 3. Patch: the door, so the new console takes the phone's calls | 4, 5 |
| 4. Patch: pairing on the new console | 6 |
| 5. Patch: commands to the phone | 7 |
| 6. Patch: the overlay's list, with a Clear all that works | 8 |
| 7. Patch: approvals and vetoes with no console page open | 9 |
| 8. Patch: overlay settings and the recorders' state | 10 |
| 9. Wiring: everything that reaches the phone goes through the new console | 11 |
| 10. The Phone Connect app moves to the new address and can go back | 3, 12 |
| 11. Prove it: the phone works with the old console out of the way | 13 |

### Phone Connect 2.0: flags, overlay icon, veto settings and the APK (p-ddd3c721)

For 6 step slots.

| | Steps | Start at once | Most slots used at the same time | Rounds | Models |
| --- | --- | --- | --- | --- | --- |
| Old way (the plan's steps kept as they are) | 22 | 1 | 3 | 16: [1] → [2] → [3, 5] → [4, 6, 7] → [8] → [9] → [10] → [11] → [12] → [13] → [14] → [15, 20, 21] → [16, 22] → [17] → [18] → [19] | 7 Fable, 15 Opus |
| New way (Fable's own build steps) | 39 | 4 | 6 | 13: [1, 2, 3, 4] → [5] → [6] → [7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 24] → [16, 18, 19, 21] → [20, 22] → [23] → [25] → [26, 27, 29, 30, 31, 33] → [28, 32, 34, 38] → [35, 36] → [37] → [39] | 9 Fable, 30 Opus |

New way: 1155 minutes of work, about 390 minutes on the clock when every round's steps run side by side.

Old way, step by step:

| Step | Round | Files | Model and why | Why it waits |
| --- | --- | --- | --- | --- |
| 1. Phone Connect: thin one-row flags that slide out of the side of the overlay bubb | 1 | 2 | Fable (the splitter picked: New flag engine inside the overlay that every notification type and later step builds on; it changes how the phone GUI works.) | Starts at once |
| 2. Phone Connect: open full screen only when the screen is off or locked, or when t | 2 | 0 | Opus (the splitter picked: Small, well-defined rule with unit tests.) | Waits for step 1: it needs that step's work |
| 3. Phone Connect: flag timing and stacking (slide back after the set time, add rows | 3 | 3 | Opus (the splitter picked: Queue and timing logic on an existing component, with tests.) | Waits for step 2: it needs that step's work |
| 4. Phone Connect: Approve, Deny and Shelve decide right on the flag | 4 | 2 | Opus (the splitter picked: Wiring and security checks on an existing approval road.) | Waits for step 3: both change apps/console-web/plugins/phone-connect/test_server.py |
| 5. New console database: every app and every plugin walled off in its own Postgres  | 3 | 2 | Fable (the splitter picked: Schema and migration design in the database layer's internals.) | Waits for step 2: that step lists no files, so it runs alone |
| 6. One file store on axHub for photos, videos and files, walled off per app and plu | 4 | 2 | Fable (the splitter picked: New framework contract used by every app and plugin, plus schema design.) | Waits for step 5: it needs that step's work |
| 7. One shared home in Postgres for the notification, banner, overlay and auto-mute  | 4 | 8 | Fable (the splitter picked: Schema and migration design plus a contract shared by both consoles and the phone.) | Waits for step 5: it needs that step's work |
| 8. Flag settings: time, how many at once, flag type, style, animation, colors, all  | 5 | 12 | Fable (the splitter picked: Extends the overlay-look@1 contract across console, phone, REST and MCP.) | Waits for step 7: both change apps/console-web/plugins/phone-connect/server/store.py and 1 more |
| 9. Each notification type gets its own full set of flag settings | 6 | 8 | Opus (the splitter picked: Settings UI and overrides on top of the contract s8 defines.) | Waits for step 8: both change apps/console-web/plugins/phone-connect/server/store.py and 5 more |
| 10. The overlay icon itself: fully configurable look, behavior and animations, with  | 7 | 9 | Fable (the splitter picked: Animation engine inside the overlay with exact launch timing, plus a wider overlay-look contract.) | Waits for step 9: both change apps/console-web/plugins/phone-connect/server/store.py and 5 more |
| 11. Veto section in the Overlay settings: how long a veto lasts | 8 | 7 | Opus (the splitter picked: Plugin UI and routes on an existing policy road.) | Waits for step 10: both change apps/console-web/plugins/phone-connect/test.py and 3 more |
| 12. What a veto does: the end of the timer, more time, and warnings | 9 | 5 | Opus (the splitter picked: Settings and behaviour on existing flag and policy code.) | Waits for step 11: both change apps/console-web/plugins/phone-connect/test.py and 2 more |
| 13. How the veto flag looks and moves while it counts down | 10 | 5 | Opus (the splitter picked: UI and settings on the existing flag and icon engine.) | Waits for step 12: both change apps/console-web/plugins/phone-connect/server/store.py and 2 more |
| 14. AXF Console app (apps/console-droid): no double prompts while Phone Connect's ov | 11 | 0 | Opus (the splitter picked: Small wiring change in one app.) | Waits for step 2: it needs that step's work |
| 15. AXF Console app: the console's own download banner does the whole job (thin prog | 12 | 4 | Opus (the splitter picked: Plugin UI plus app wiring and security checks.) | Waits for step 14: that step lists no files, so it runs alone |
| 16. A tiny settings gear on every console banner: colors, animation, style, size, ic | 13 | 5 | Opus (the splitter picked: Plugin UI on the framework.) | Waits for step 15: it needs that step's work |
| 17. Notifications plugin: one full settings interface where every notification is cu | 14 | 9 | Fable (the splitter picked: Heavy refactor that folds three settings surfaces into one plugin and must keep every existing default.) | Waits for step 16: both change apps/console-web/plugins/notify-control/server/core.py and 3 more |
| 18. Notifications plugin: the full catalog of things to be notified about, merge fai | 15 | 6 | Opus (the splitter picked: Catalog entries, senders and tests on an existing plugin.) | Waits for step 17: both change apps/console-web/plugins/notify-control/server/core.py and 1 more |
| 19. Notifications plugin: Brett can add his own notifications, for anything the cons | 16 | 6 | Opus (the splitter picked: Plugin UI, server rules, routes and tests.) | Waits for step 18: both change apps/console-web/plugins/notify-control/test.py |
| 20. Auto-mute, fully configurable: the mic mutes by itself while anything plays out  | 12 | 11 | Opus (the splitter picked: Feature work on the existing mic mute and settings screens.) | Waits for step 13: both change apps/console-web/plugins/phone-connect/server/store.py |
| 21. The APK reaches Brett: new version, and the Apps page picks up the build that wa | 12 | 2 | Opus (the splitter picked: Server fix, tests and a version bump.) | Waits for step 14: that step lists no files, so it runs alone |
| 22. Tests and CI green, both Android apps included, with a list of what still needs  | 13 | 4 | Opus (the splitter picked: Tests and docs.) | Waits for step 21: it needs that step's work |

New way, step by step:

| Build step | Round | Minutes | Files | Model and why | Does the plan's step | Waits for |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Database walls: a Postgres schema and role per app and plugin, enforced by Postg | 1 | 30 | 4 | Fable (the splitter picked: Schema and role design inside the database engine layer.) | 5 | nothing |
| 2. File store: the small service that keeps the bytes on its own volume | 1 | 30 | 3 | Opus (the splitter picked: A small server with security work, on a design the plan already fixes.) | 6 | nothing |
| 3. Settings specs: flags, veto, overlay icon and auto-mute (keys, limits, defaults) | 1 | 30 | 5 | Fable (the splitter picked: Cross-port contract read by Python, web, the new console and the phone.) | 8, 9, 10, 12, 13, 20 | nothing |
| 4. Phone Connect server: every notification type as a flag, and decisions taken on  | 1 | 30 | 4 | Fable (the splitter picked: Designs the server-to-phone wire contract while keeping 0.4.1 working.) | 1, 4, 9 | nothing |
| 5. Phone Connect app: the full-screen rule and the flag queue (pure logic with unit | 2 | 30 | 0 | Opus (the splitter picked: Pure app logic with unit tests.) | 2, 3 | Waits for step 4: this step lists no files, so it runs alone |
| 6. Phone Connect app: icon move timing (wind-up, launch) and veto time display (pur | 3 | 30 | 0 | Opus (the splitter picked: Pure logic in new files with unit tests.) | 10, 12, 13 | Waits for step 5: this step lists no files, so it runs alone |
| 7. Notifications catalog: merging and GitHub, and builds, each with a real sender | 4 | 30 | 5 | Opus (the splitter picked: Server-side plugin work with tests.) | 18 | Waits for step 6: that step lists no files, so it runs alone |
| 8. Notifications catalog: deploys and APKs, approvals and vetoes, phone, each with  | 4 | 30 | 7 | Opus (the splitter picked: Server-side plugin work with tests.) | 18 | Waits for step 6: that step lists no files, so it runs alone |
| 9. Notifications catalog: server, accounts and money, console, each with a real sen | 4 | 30 | 7 | Opus (the splitter picked: Server-side plugin work with tests.) | 18 | Waits for step 6: that step lists no files, so it runs alone |
| 10. AXF Console app: download handling inside the app (progress, sha256, Install) | 4 | 30 | 6 | Opus (the splitter picked: App wiring on a contract the plan already gives word for word.) | 15 | Waits for step 6: that step lists no files, so it runs alone |
| 11. Veto section for the Overlay settings: how long a veto lasts, and what happens w | 4 | 30 | 6 | Opus (the splitter picked: Plugin UI and routes on an existing policy road.) | 11, 12 | Waits for step 6: that step lists no files, so it runs alone |
| 12. The APK reaches Brett: the Apps page takes the merged build's APKs, and one phon | 4 | 25 | 2 | Opus (the splitter picked: Server logic with tests.) | 21 | Waits for step 6: that step lists no files, so it runs alone |
| 13. Database walls: move the existing data, and measure the speed | 4 | 30 | 4 | Fable (the splitter picked: Data migration design that must keep Brett's saved data identical.) | 5 | step 1: Moves the old shared tables into the owners' schemas and measures speed; needs s1's schemas, roles and role-per-transaction layer. |
| 14. Database walls: install, uninstall and restore, and real tables declared in a ma | 4 | 30 | 9 | Fable (the splitter picked: Schema and migration design plus a change to the plugin contract.) | 5 | step 1: Ties schemas and roles to install and uninstall and adds manifest tables; needs s1's functions that make and drop an owner's schema and role. |
| 15. File store: the framework API amberx-files@1 with records in the owner's schema | 4 | 30 | 2 | Opus (the splitter picked: Finishes an existing API on two contracts that are already defined.) | 6 | step 1, 2: Builds the one framework API for files; needs s1's per-owner schema for the records and s2's byte service and its HTTP contract. |
| 16. File store: space and limits, trash, backups, uninstall, and the Files section i | 5 | 30 | 5 | Opus (the splitter picked: Feature work and wiring on existing APIs.) | 6 | step 14, 15: Adds limits, trash, backup, uninstall and the settings section; needs s15's file API and s14's uninstall hooks and backup. |
| 17. Shared notification settings: the Postgres schema, its roles and the shared libr | 4 | 30 | 4 | Fable (the splitter picked: Schema and role design, and a rule library both consoles share.) | 7 | step 1: Creates the shared settings schema and rule library; needs s1's way to make a shared schema with its own role and explicit rights. |
| 18. Shared notification settings: the old console's library and API (REST, MCP, live | 5 | 30 | 5 | Opus (the splitter picked: Server library, routes and tests on a schema that is already set.) | 7 | step 3, 17: Gives the old console and Phone Connect the settings API; needs s17's schema, its role and the spec format. |
| 19. Shared notification settings: the new console's access with its own role | 5 | 25 | 2 | Opus (the splitter picked: Access layer and tests on an existing schema and library.) | 7 | step 1, 17: Adds the new console's client for the shared settings; needs s17's schema, role and rule library. |
| 20. Shared notification settings: copy the existing settings in once and switch both | 6 | 30 | 5 | Fable (the splitter picked: One-time data migration that must leave his saved choices identical.) | 7 | step 18: Copies the two existing settings files in and points both plugins at the shared place; needs s18's Python settings library. |
| 21. Shared settings pieces for both consoles (built once in the framework) | 5 | 30 | 3 | Fable (the splitter picked: Changes how settings screens are built across both consoles.) | 7 | step 17: Builds the one settings form library; needs s17's rule library and spec format. |
| 22. Console banners: the shared banner with a tiny settings gear and its settings di | 6 | 30 | 6 | Fable (the splitter picked: Changes how every banner is drawn in both consoles.) | 16, 7 | step 17, 21: Builds the banner with its gear and dialog; needs s17's rule library and settings place and s21's settings pieces for the dialog. |
| 23. Apps page: the console's own download banner does the whole job (thin bar, then  | 7 | 30 | 7 | Opus (the splitter picked: Plugin UI and wiring on existing framework pieces.) | 15 | step 10, 22: Makes the Apps page's banner drive a real download; needs s10's AxfDownloads bridge and s22's banner with the thin progress bar. |
| 24. Phone Connect app: the flag row itself, its look, and Approve, Deny and Shelve o | 4 | 30 | 2 | Opus (the splitter picked: App UI built on contracts that are already written.) | 1, 4, 8, 9 | step 3, 4: Draws one flag and decides on it; needs s3's flag spec for the setting keys and s4's wire contract for flags and decisions. |
| 25. Phone Connect app: flags slide out of the bubble, stack and slide back, in place | 8 | 30 | 0 | Opus (the splitter picked: Android UI wiring inside one app.) | 1, 2, 3, 14 | step 5, 24: Attaches the flags to the bubble and retires the full-width card; needs s5's full-screen rule and queue (and its Shows.kt change) and s24's flag row, look and actions. |
| 26. Phone Connect app: the overlay icon's look and its moves, with the wind-up befor | 9 | 30 | 1 | Opus (the splitter picked: Android UI inside one app, on logic already written.) | 10 | step 3, 6, 25: Draws the icon and plays its moves; needs s3's icon spec for the keys, s6's move maths and scheduler, and s25's FlagHost and its changes to OverlayBubble.kt and OverlayLook.kt. |
| 27. Phone Connect app: auto-mute (the mic mutes while anything plays, and comes back | 9 | 30 | 1 | Opus (the splitter picked: App feature with unit tests.) | 20 | step 3: Adds auto-mute on the mic mute that exists; needs s3's auto-mute spec for the setting keys and defaults. |
| 28. Phone Connect app: veto countdown on the flag and icon, auto-mute on the icon, a | 10 | 30 | 1 | Opus (the splitter picked: App UI wiring on pieces that already exist.) | 12, 13, 20, 21 | step 3, 6, 24, 25, 26, 27: Finishes the app: veto display, auto-mute on the overlay and the version; needs s3's veto and auto-mute specs, s6's veto display maths, s26's icon player and its changes to the bubble and flag host, and s27's auto-mute. |
| 29. AXF Console app: no double prompts while Phone Connect's overlay is showing | 9 | 25 | 3 | Opus (the splitter picked: Small app wiring with a unit test.) | 14 | step 10, 25: Quiets the console app's own approval bar; needs s25's overlay-state provider in Phone Connect, and s10's change to the console app's manifest that it adds to. |
| 30. Phone Connect server: flag, per-type, icon, veto and auto-mute settings, pushed  | 9 | 30 | 8 | Opus (the splitter picked: Plugin server routes and wiring.) | 8, 9, 10, 11, 12, 13, 20 | step 3, 4, 11, 18, 20: Serves and pushes all the new overlay settings; needs s3's specs, s4's types list and sample sender, s11's veto router to mount, s18's settings library, and s20's switched store. |
| 31. Live preview of a flag and the overlay icon, for the settings screens of both co | 9 | 30 | 3 | Opus (the splitter picked: A new UI piece that leaves existing GUIs unchanged.) | 9, 10, 13 | step 3: Builds the shared live preview; needs s3's specs for the setting keys it draws from. |
| 32. Console Overlay settings: Flags, per type, Icon, Veto and Auto-mute sections | 10 | 30 | 7 | Opus (the splitter picked: Plugin UI on the framework's shared pieces.) | 8, 9, 10, 11, 12, 13, 20 | step 3, 11, 21, 30, 31: Puts the new sections into the Overlay settings; needs s3's specs, s11's Veto section to mount, s21's settings pieces, s30's REST for the settings and samples, and s31's live preview. |
| 33. Notifications plugin: load the full catalog, start the senders, and the CI check | 9 | 30 | 4 | Opus (the splitter picked: Plugin server wiring and tests.) | 18 | step 7, 8, 9, 20: Joins the new catalog groups into the plugin and guards them in CI; needs the catalog files and senders of s7, s8 and s9, and s20's change to core.py that it adds to. |
| 34. Notifications plugin server: every notification customized on its own, with defa | 10 | 30 | 8 | Opus (the splitter picked: Plugin server work on an existing library and spec format.) | 17 | step 3, 18, 20, 22, 33: Adds per-notification settings on the server; needs s3's spec format and flag specs to point at, s18's settings library, and s33's full catalog and its changes to core.py and __init__.py. |
| 35. Notifications plugin: the full settings interface, and the banner gear in the ol | 11 | 30 | 5 | Opus (the splitter picked: Plugin UI on the framework's shared pieces.) | 17, 16 | step 21, 22, 31, 34: Builds the Notifications interface; needs s21's settings pieces, s22's banner and gear to mount, s31's live preview, and s34's server for per-notification settings. |
| 36. Notifications plugin server: Brett's own notifications (what sets them off, webh | 11 | 30 | 5 | Opus (the splitter picked: Plugin server, routes and security work.) | 19 | step 18, 33, 34: Lets Brett add his own notifications on the server; needs s18's settings place for them, s33's full catalog of events, and s34's per-notification look and its changes to __init__.py. |
| 37. Notifications plugin: the Add notification form | 12 | 30 | 4 | Opus (the splitter picked: Plugin UI on existing pieces.) | 19 | step 35, 36: Adds the form for his own notifications; needs s36's server for them and s35's interface and dialog in web/index.tsx that it adds to. |
| 38. New console: the Notifications plugin as an amberx-plugin@1 folder on the shared | 10 | 30 | 6 | Opus (the splitter picked: Plugin UI on the framework, following an existing plugin folder.) | 7, 16 | step 3, 19, 21, 22, 31: Gives the new console its Notifications plugin; needs s19's settings access, s21's settings pieces, s22's banner and gear, and s31's live preview. |
| 39. Prove it: tests and CI green, both Android apps included, and the list of what n | 13 | 30 | 4 | Opus (the splitter picked: Tests, CI and docs.) | 22 | step 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38: Proves the whole build and writes the phone checklist; needs every other step's code and tests to run them together, and their notes for the report. |

Every planning step and the build steps that do its work (all covered):

| The plan's step | Build steps |
| --- | --- |
| 1. Phone Connect: thin one-row flags that slide out of the side of the overlay bubble, in pla | 4, 24, 25 |
| 2. Phone Connect: open full screen only when the screen is off or locked, or when the overlay | 5, 25 |
| 3. Phone Connect: flag timing and stacking (slide back after the set time, add rows when more | 5, 25 |
| 4. Phone Connect: Approve, Deny and Shelve decide right on the flag | 4, 24 |
| 5. New console database: every app and every plugin walled off in its own Postgres schema, en | 1, 13, 14 |
| 6. One file store on axHub for photos, videos and files, walled off per app and plugin | 2, 15, 16 |
| 7. One shared home in Postgres for the notification, banner, overlay and auto-mute settings,  | 17, 18, 19, 20, 21, 22, 38 |
| 8. Flag settings: time, how many at once, flag type, style, animation, colors, all configurab | 3, 24, 30, 32 |
| 9. Each notification type gets its own full set of flag settings | 3, 4, 24, 30, 31, 32 |
| 10. The overlay icon itself: fully configurable look, behavior and animations, with a wind-up  | 3, 6, 26, 30, 31, 32 |
| 11. Veto section in the Overlay settings: how long a veto lasts | 11, 30, 32 |
| 12. What a veto does: the end of the timer, more time, and warnings | 3, 6, 11, 28, 30, 32 |
| 13. How the veto flag looks and moves while it counts down | 3, 6, 28, 30, 31, 32 |
| 14. AXF Console app (apps/console-droid): no double prompts while Phone Connect's overlay is s | 25, 29 |
| 15. AXF Console app: the console's own download banner does the whole job (thin progress bar,  | 10, 23 |
| 16. A tiny settings gear on every console banner: colors, animation, style, size, icons, every | 22, 35, 38 |
| 17. Notifications plugin: one full settings interface where every notification is customized o | 34, 35 |
| 18. Notifications plugin: the full catalog of things to be notified about, merge failures incl | 7, 8, 9, 33 |
| 19. Notifications plugin: Brett can add his own notifications, for anything the console can se | 36, 37 |
| 20. Auto-mute, fully configurable: the mic mutes by itself while anything plays out of the spe | 3, 27, 28, 30, 32 |
| 21. The APK reaches Brett: new version, and the Apps page picks up the build that was merged | 12, 28 |
| 22. Tests and CI green, both Android apps included, with a list of what still needs a real pho | 39 |

Build steps 5, 6 and 25 have no file (fault 4 above): each runs alone. Steps 7 to 15, 17 and 24 need no step of
rounds 2 and 3, and wait only because those two rounds are each one step that lists no file.

### Overlay fixes (p-12c1d5ff)

For 6 step slots.

| | Steps | Start at once | Most slots used at the same time | Rounds | Models |
| --- | --- | --- | --- | --- | --- |
| Old way (the plan's steps kept as they are) | 6 | 2 | 2 | 4: [1, 2] → [3, 4] → [5] → [6] | 2 Fable, 4 Opus |
| New way (Fable's own build steps) | 13 | 6 | 6 | 3: [1, 2, 3, 4, 5, 6] → [7, 8, 9, 10, 13] → [11, 12] | 3 Fable, 10 Opus |

New way: 370 minutes of work, about 90 minutes on the clock when every round's steps run side by side.

Old way, step by step:

| Step | Round | Files | Model and why | Why it waits |
| --- | --- | --- | --- | --- |
| 1. Double tap the bubble to mute or unmute everywhere, triple tap to mute or unmute | 1 | 13 | Fable (the splitter picked: New mute verb on the private road between two apps plus WebView microphone internals: a cross-port contract.) | Starts at once |
| 2. No floating Close button: an X at the end of the tab bar, by the plus, closes th | 1 | 14 | Opus (the splitter picked: Native UI and wiring inside one app, with tests and docs.) | Starts at once |
| 3. The console app's overlay can be edited just like the Phone Connect bubble | 2 | 12 | Fable (the splitter picked: Shared look contract across two Android apps and the desktop, with carry-over of current values: cross-port contract and migration.) | Waits for step 2: both change apps/console-droid/OVERLAY.md and 4 more |
| 4. Holding Record call, Background audio or Background video opens a player with th | 2 | 9 | Opus (the splitter picked: App UI, a player screen and tests inside one app.) | Waits for step 1: both change apps/phone-connect/app/src/main/java/ai/amberx/phoneconnect/overlay/OverlayBubble.kt |
| 5. Approvals come up on the overlay, or in the new dialog on the desktop, never in  | 3 | 12 | Opus (the splitter picked: Plugin UI on the new console plus routing and wiring; no new contract design.) | Waits for step 3: both change apps/devconsole/plugins/phone-connect/index.ts |
| 6. Clear all on the Phone Connect overlay really clears the list | 4 | 6 | Opus (the splitter picked: Small plugin UI fix with tests.) | Waits for step 5: both change apps/console-web/plugins/phone-connect/web/OverlayMenuView.tsx and 3 more |

New way, step by step:

| Build step | Round | Minutes | Files | Model and why | Does the plan's step | Waits for |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Console app: a microphone mute for the console alone, asked for over the private | 1 | 30 | 10 | Fable (the splitter picked: A cross-port contract between two apps (the private road) plus WebView audio internals.) | 1 | nothing |
| 2. Console app: no floating Close button, an X at the end of the tab bar closes the | 1 | 30 | 19 | Opus (the splitter picked: Android shell UI, rules and tests inside one app.) | 2 | nothing |
| 3. One shared overlay-look contract for both overlays (Phone Connect bubble and con | 1 | 30 | 3 | Fable (the splitter picked: A cross-port contract with schema and migration design that changes how the overlays work across apps.) | 3 | nothing |
| 4. New desktop: its own approval dialog, and the rule for where an approval shows | 1 | 30 | 7 | Fable (the splitter picked: Defines the cross-port contract (presence signal and routing rule) between the new desktop and the phone app.) | 5 | nothing |
| 5. Clear all on the Phone Connect overlay panel really clears the list (new console | 1 | 20 | 4 | Opus (the splitter picked: Plugin UI fix and tests on the framework.) | 6 | nothing |
| 6. Phone Connect: a player that lists and plays call, background audio and backgrou | 1 | 30 | 9 | Opus (the splitter picked: App screen, file listing and tests inside one app.) | 4 | nothing |
| 7. Phone Connect bubble: double tap mutes everywhere, triple tap mutes only the con | 2 | 30 | 10 | Opus (the splitter picked: Touch handling, settings and tests inside one app, on a contract already written.) | 1 | step 1: Adds double and triple tap, their settings, the two mute signs and the voice commands to the bubble; needs from s1 the console-only mute and its road calls (CONSOLE-MUTE.md) that the triple tap asks for. |
| 8. New desktop: one overlay settings dialog for both overlays, with live preview an | 2 | 30 | 6 | Opus (the splitter picked: Plugin UI on the framework, drawn from a contract already written.) | 3 | step 3: Adds the one overlay settings dialog to the new desktop; needs from s3 the shared overlay-look contract (fields, capability table, commands) and the delivery path it sends changes along. |
| 9. Phone Connect: approvals and vetoes reach the overlay with no console page open, | 2 | 30 | 7 | Opus (the splitter picked: App service work and tests on a contract already written.) | 5 | step 4: Makes the phone app bring approvals to the overlay by itself and stay quiet while the desktop has them; needs from s4 the where-it-shows rule and the presence signal it must follow, and how approvals are read and decided through the hub. |
| 10. Overlay panel (new console): Approve and Deny on every waiting row, and say when | 2 | 30 | 5 | Opus (the splitter picked: Plugin UI and tests on the framework.) | 5 | step 4, 5: Adds Approve and Deny to the panel's collapsed rows and the cannot-read and decided texts; needs from s4 approval-actions.ts (reading and deciding through the hub) and approval-route.ts, and from s5 the panel in screen.ts and phone-connect.test.ts as it left them, since both steps change those files |
| 11. Phone Connect: holding Record call, Background audio or Background video opens t | 3 | 20 | 4 | Opus (the splitter picked: Small wiring and tests inside one app.) | 4 | step 6, 7: Wires the hold on the three recorder rows and the voice commands to the player; needs from s6 the player and its public entry, and from s7 OverlayBubble.kt and Commands.kt as it left them, since both steps change those files. |
| 12. Phone Connect side of the shared overlay look: same contract, carries the consol | 3 | 30 | 5 | Opus (the splitter picked: App wiring and tests on a contract already written.) | 3 | step 3, 7: Brings the Phone Connect bubble onto the shared contract and makes the app carry the console app's look with no page loaded; needs from s3 the contract and the delivery path, and from s7 OverlayMenuPrefs.kt as it left it (both steps change that file) and its road client to follow. |
| 13. Console app: its overlay takes the full shared look, with current values carried | 2 | 30 | 13 | Opus (the splitter picked: Android shell work and tests inside one app, on a contract already written.) | 3 | step 1, 2, 3: Makes the console app's overlay draw from the shared look, carry his values over and offer Edit overlay; needs from s3 the contract, mapping and road messages, from s2 the overlay and tab bar files with the X and its long press menu as it left them, and from s1 the road files as it left them, since  |

Every planning step and the build steps that do its work (all covered):

| The plan's step | Build steps |
| --- | --- |
| 1. Double tap the bubble to mute or unmute everywhere, triple tap to mute or unmute only the  | 1, 7 |
| 2. No floating Close button: an X at the end of the tab bar, by the plus, closes the whole ap | 2 |
| 3. The console app's overlay can be edited just like the Phone Connect bubble | 3, 8, 12, 13 |
| 4. Holding Record call, Background audio or Background video opens a player with those record | 6, 11 |
| 5. Approvals come up on the overlay, or in the new dialog on the desktop, never in the old co | 4, 9, 10 |
| 6. Clear all on the Phone Connect overlay really clears the list | 5 |

## The real build in the test lane

**What was real:** this branch's Build Studio and Pipeline plugin (loaded by the shell's own loader), the host's
passes (`drive.one_pass`), the design asked of Fable through the Claude CLI on the VPS, git worktrees (one per step),
and every step a headless Claude run through `deploy/claude-headless.sh` on a worker login (Opus 5.5, Fable's pick).
**What was stood in:** `gh` (the repo was a scratch clone of this branch's commit with its origin in a folder, so
there is no GitHub behind it to open a PR on or run CI), and the console's store was in memory. It did not run in
the live console's test lane: the live console and its host run main, which does not have the design yet, and
nothing of this build may go there before Brett approves it in the sandbox. The driver script is beside this
report (`splitter-design-proved/real_lane.py`), with what it printed (`real-lane-run.jsonl`).

The plan (2 planning steps): "A how-to page for each of four parts of the pipeline plugin" and "Prove it: the four
pages are there and true". Sent to the test lane at 07:21:36 UTC. Fable answered inside a 67 second pass:
"5 build steps from the plan's 2, 4 start at once; split into 2 groups: [1, 2, 3, 4] then [5]", all five on Opus
("Docs written from reading one file: Opus by default."), 10 minutes each.

| Build step | Model (Fable's pick) | Started (UTC) | Ended (UTC) | Took | Try |
| --- | --- | --- | --- | --- | --- |
| 1. How-to page for dry_split.py | Opus 5.5 | 07:22:19 | 07:51:34 | 29 min 15 s | 1 of 3 |
| 2. How-to page for drive.py | Opus 5.5, then Fable 5.2 on the second try (the pipeline's own retry rule) | 07:22:27 | 07:55:06 | 32 min 39 s | 2 of 3: the first run went quiet (below); run again 07:50:36 to 07:55:06 |
| 3. How-to page for reference/verify.mjs | Opus 5.5 | 07:22:36 | 07:42:14 | 19 min 38 s | 1 of 3 |
| 4. How-to page for host/throttle.py | Opus 5.5 | 07:22:43 | 07:38:21 | 15 min 38 s | 1 of 3 |
| 5. Prove it: the four pages are there and true | Opus 5.5 | 07:55:12 | 08:08:15 | 13 min 3 s | 1 of 3 |

Times are the launcher's own start and end lines (`events.jsonl`), one headless Claude session each, each in a
worktree of its own (`…/worktrees/<build>-step-<step>`).

- **4 slots at the same time: 07:22:43 to 07:38:21, 15 minutes 37 seconds.** Build Studio's own count said "4 of 6
  step slots used" on every pass in that time (a pass every 20 seconds).
- 3 slots at the same time until 07:42:14 (19 minutes 30 seconds in all), then 2 until 07:51:34.
- Step 5 started 6 seconds after the last of the four ended: it waits for all four ("Prove it").
- 08:08:22: the five steps' work brought together on one branch and one pull request opened (stood in); the pages
  `howto/dry_split.md`, `drive.md`, `verify.md`, `throttle.md` and `README.md` are all in it, and the five steps'
  notes were added to the shared status file once. 08:08:42: CI green (stood in), **built**. A test build is over
  there: nothing landed. No alert was raised (no "could use more slots", no fallback).
- From sent to built: 47 minutes. The five runs' own times add up to 110 minutes.
- Cost of the step runs, from the launcher's own meters: $10.53 for the seven runs of both tries of the build (six
  on Opus, one on Fable). The Fable calls of the splitter (two designs here, and nine for the three plans above, two of them cut off) are
  not metered by the launcher, so their cost is not in that number.

**The first run, before fix 1** (same plan, 07:19:36): "5 build steps from the plan's 2, 1 start at once; split into
3 groups: [1] then [2, 3, 4] then [5]". Its split log said "design: … 4 can start at once" and then "step 2
(round 2): … waits for step 1's work". It was stopped after one pass; its record is `real-lane-run-1-fault.jsonl`.

Step 2's first run wrote its page, put the CI-scope tests in the background and ended its turn with "I'll wait for
the notification"; nothing came. The pipeline saw the quiet run and ran the step again at 07:50:36 (try 2 of 3),
which finished in 4 minutes 30 seconds.

## A test in CI fails if the splitter is told to keep the plan's steps as they are

`apps/devconsole/plugins/pipeline/split_proven.py`, run by the plugin's `test.py`. 33 checks.

**CI did not run that `test.py` at all.** It only ran the plugin's `pipeline.test.ts`; the host's end-to-end test
(now 316 checks, with every test the steps of this build added to it) was run by hand. So a test put there was not
"a test in CI". This step adds the CI check `devconsole-pipeline-host`
(`framework/cli/ci-checks.d/devconsole-pipeline-host.json`): `python3 apps/devconsole/plugins/pipeline/test.py`, for
any change to the pipeline plugin, Build Studio, the installer's cron line or the rules reader. It takes about a
minute. Run here the way CI runs it (`ci-scope.mjs run --job console --ids devconsole-pipeline-host`): passed. It
has not run on GitHub's own runner yet; the first PR of this build is its first run there.

It fails when:

- the design brief carries the keep instruction in any wording ("keep them as they are", "already cut into build
  steps", "do not merge or cut the steps" …), or does not say the plan's steps are planning notes to merge, cut and
  reorder, with the number of slots
- a take's first ask is not the design brief, or the real host asks anything else at a take whose design passes
  (checked on what the real host really sent, end to end with the real Build Studio)
- the prompt that keeps steps goes out for a plan's own steps and the answer is not the loud fallback (SPLITTER
  FELL BACK on the note, the alert and stderr)
- a new place in the host's code calls `split` on a plan. The three there are pinned: the file pass over Fable's
  own build steps, the loud fallback, and the files of a build still waiting in the queue (those never become the
  steps a build runs: the take designs it anew)
- words carried in from the plan make a build step wait (fault 1), the design is not given the time real plans
  took, or a model call can outlive its pass (fault 2)
- the dry run's side by side is wrong, shows a design that fell back as a design, or does not name a planning step
  that no build step covers

Tried by hand: with the keep line put back into the brief 2 checks fail; with the fallback made silent 3 fail.

## Tests

| What | Result |
| --- | --- |
| `python3 apps/devconsole/plugins/pipeline/test.py` (real Build Studio, real host code, scratch repo) | 316 passed, 0 failed (283 before this step) |
| `npx tsx apps/devconsole/plugins/pipeline/pipeline.test.ts` | 123 passed |
| `node apps/devconsole/plugins/pipeline/reference/verify.mjs` | 451 files match |
| `node framework/cli/framework-rules.mjs check` | 20 rule checks passed |
| `node framework/cli/ci-scope.mjs tests --run` | 169 of 199 passed, then 1 of 1 for the check this step adds (run after it, the way CI runs it). Every new-console check passed. The 30 red are the same 30 as in the steps before, none in this step's files, all from the build box: 14 old-console plugin tests that need Node 22 (`--experimental-strip-types`; the box has Node 20), 5 more that fail on Node 20's module resolving, 9 that call `python` (the box only has `python3`), token-control's store grant, and `init-templates` (`/tmp/sweep` held by another run) |

## Changed

- `apps/devconsole/plugins/pipeline/dry_split.py`: `--design`, `--compare`, `--slots`, `--md`, `--ask-timeout`; each
  real answer is timed and, with `--answers`, kept.
- `apps/devconsole/plugins/pipeline/split_proven.py` (new) and its hook in `test.py`.
- `apps/devconsole/plugins/pipeline/host/splitter.py`: faults 1 and 2 (`split`'s read of a designed step, `budget`,
  `DESIGN_TIMEOUT_S`, `ask(…, limit)`). `drive.py`: a pass says when it ends (`PASS_CAP_S`).
- `framework/cli/ci-checks.d/devconsole-pipeline-host.json` (new): the host test in CI.
- `apps/devconsole/plugins/pipeline/README.md`.

The step's list was `dry_split.py`. The two fixes in the splitter, the line in `drive.py` and the CI check are
outside it: they are what the proof found, and without them the proof fails or the test is not in CI.

## Not done, said plainly

- The real build was not in the live console's test lane and its PR and CI were stood in (above). After this build
  lands, the same small plan can be sent to the real test lane from Build Studio.
- No real build of one of the three plans was started: they were only split on copies.
- Faults 3 and 4 are not fixed. Phone Connect 2.0 should not be sent as it stands.
- The dry run's "most slots used at the same time" is the biggest round. A real build can use fewer when another
  build holds slots, and never more.
