# The switch to the new pipeline: practised, then one press, with a way back

Build pv1 / plan `p-4143c48d`, Fable, headless, Dec 26 2026. Branch `claude/pv1-p-4143c48d`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What was asked

Rehearse the whole switch in the sandbox on a copy of the real data, with a build in progress, and the way back. Then
one action, by tap or voice: wait for a landing build, turn the old pipeline off, take a last fresh copy, check it,
hand the driver over, turn the new pipeline on. If any part fails, put the old one back in charge by itself and say
why. Brett presses it; nothing switches on its own. Handing back must not lose plans made on the new console.

## What there is now

**One press.** "Switch to the new pipeline" (asked twice), or the button **Switch to this pipeline** on the Pipeline
page. The console itself switches nothing (its container can start no process): the ask is kept as one row, and the
VPS carries it out and says every step back, so the page, "how is the switch" and the phone show how far it is.

| Step | What happens | If it fails |
| --- | --- | --- |
| Wait | waits while a build is landing; nothing is changed; "cancel the switch" takes it back | gives up after the setting's time (2 hours), nothing changed |
| Old pipeline off | Pipeline v1 switched off in the old console, seen to answer as off. From here no pass of either pipeline runs: the switch holds the lock both take | the old pipeline stays in charge |
| Last copy | both stores backed up, then the old Build Studio read whole | the old pipeline is switched on again |
| Check | every plan, step, archived row and test run compared, then counted in Postgres | the same |
| Driver | one more reading, then the driver handed to the new Build Studio | the same |
| New pipeline on | switched on; its first pass comes within two minutes | driver handed back, old pipeline on |

**Telling never breaks it.** Only the first word to the console can stop a switch (the ask was cancelled; nothing
has changed then). After that a step the console does not take is written to the log and the switch goes on; a
switch found whole by the next look is said done, never undone.

**Putting it back** goes by what is found, not by what was meant: the new pipeline off, the driver handed back, the old
pipeline on, the 5-minute copy running again. A switch cut off half way (the VPS restarted) is put back by the next
look, a minute later. If putting it back fails too, a critical alert says exactly how things stand.

**The way back**: "switch back to the old pipeline" (asked twice). It waits the same way, turns the new pipeline off,
writes every plan and build made or moved on the new console into the old Build Studio's store (one write, refused if
that store moved meanwhile; plus every row archived and every test run made there), reads each one back and compares
it whole, and only then hands the driver back and turns the old pipeline on. Nothing is removed from the new console.
If a part fails, the new pipeline stays in charge.

**It can be pressed once this build has landed**: the look on the VPS (`/etc/cron.d/devconsole-switch`, every minute)
is installed with the live console only. In the sandbox the press is refused and says where it is pressed.

## The rehearsal (Dec 26 2026, 07:12 UTC)

`node deploy/devconsole-switch.drill.mjs rehearse`, on the VPS:

- **The new side**: this branch's console on the sandbox's database (`amberx_sandbox`), on a private port, stopped
  afterwards (the sandbox container itself runs an older commit). A backup was taken first
  (`/root/hub/data/amberx-axf/backups/build-studio-copy-sandbox-…`).
- **The old side**: a copy of the real store, read from the data service (GET only): 31 plans and builds (revision
  2433), the archive, the brake. The copy stands in for the old console and its pipeline's switch, so the real old
  pipeline stayed on the whole time and the real rows were never written. That mattered: this build runs on it.
- **The build in progress** was this one ("Run every build from the new console…", building).

27 of 27 checks of the switch passed:

| | |
| --- | --- |
| Nothing on its own | a look with no ask changed nothing; the first ask only said what would happen |
| Waiting | with a build landing: waited, nothing changed; cancelled cleanly; asked again |
| The switch | every step done in 23 seconds; old pipeline off, driver here, new pipeline on; the old store only read |
| The build in progress | handed to the new pipeline with the same status and the same steps |
| On the new console | a plan made, a report taken for the build in progress |
| The way back | every step done; the plan made on the new console is in the old store, whole; the moved build is the same there; nothing else in the old store changed; nothing removed from the new console; a reading afterwards keeps the plan once |
| The old pipeline will not turn off | failed, said why, the old one stayed in charge |
| The last copy cannot be read | failed, the old pipeline switched on again by itself, the reason said |
| Cut off half way, driver already handed over | the next look handed it back and turned the old pipeline on |
| The way back fails at the old store | the new pipeline put back in charge, the plan still on the new console |
| The end | the old pipeline in charge, both plans in the old store |

One thing failed in that run, in the drill and not in the switch: its clean-up left one of its own plans in the
sandbox's rows. The clean-up was fixed, the plan taken out, and the sandbox compared with the real store again, counted
in Postgres: 31 / 31 plans, 185 / 185 steps, 2,002 / 2,002 archived rows, nothing twice, the old rows not touched.

**What the drill found in the code**, fixed here: after a way back, a second switch failed its check, because a row
archived on the new console and carried to the old archive was counted as "made here" and not as the copy it had
become. A reading now takes such a row as a copy (`relay.ts`), so the check and the Postgres count agree.

**The timer's own command** was run too (`devconsole-switch.mjs tick`, with a pass holding the pipelines' lock): it
waited for the pass to end, then switched; `status` said who was in charge before and after.

**Not practised for real, and why**: switching the real Pipeline v1 off and on, and writing the real old store. Both
would have stopped or changed the pipeline this build runs on. The stand-in answers those two the way the old console
and the data service are documented to (`POST /api/plugins/pipeline-v1/enabled`, `PUT` with `If-Match`). On the live
host, `devconsole-switch.mjs check` found every side (the new console, the data service, the old console, the relay,
the lock) and said the live console is from before this build.

## The screens

Phone, waiting for a landing build, then half way:

![waiting](devconsole-switch/phone-light-02-waiting.png) ![running](devconsole-switch/phone-light-03-running.png)

Failed and put back (laptop), done (phone), half way in dark (laptop), ready to press (phone):

![failed](devconsole-switch/desktop-light-04-failed.png)
![done](devconsole-switch/phone-light-05-done.png)
![dark](devconsole-switch/desktop-dark-03-running.png)
![ready](devconsole-switch/phone-light-01-ready.png)

## Where it is

| | |
| --- | --- |
| `apps/devconsole/plugins/pipeline/switchover.ts` | the ask, the run's one row, the words, the page's section |
| `apps/devconsole/plugins/pipeline/index.ts`, `screen.ts`, `plugin.json` | 5 commands (`switchover`, `switchback`, `switchover.status`, `switchover.cancel`, `switchover.step`), the table, the event, the setting "The switch waits for a landing build at most" |
| `deploy/devconsole-switch.mjs` | the VPS's part: `tick`, `status`, `check`, `install`, `uninstall` |
| `deploy/devconsole-switch.drill.mjs`, `.test.mjs` | the stand-in for the old side, the drill, the rehearsal on real data, the test (41 checks) |
| `apps/devconsole/plugins/build-studio/index.ts` | `driver.export`: what a hand-back carries (read only) |
| `apps/devconsole/plugins/build-studio/relay.ts` | a carried-back archived row is read as a copy |
| `deploy/build-studio-copy.mjs` | its sides and relay shared with the switch; loopback stand-ins for a rehearsal |
| `deploy/install-devconsole.sh`, `deploy/dryrun/devconsole.sh` | the look's cron line, live only; its dry-run check |
| `deploy/axhub/devconsole.downstream.json` | axHub's tool list: the switch and the way back are approved one by one |
| `apps/devconsole/clickthrough.test.mjs` | step 17: "how is the switch" by voice, reading only |

By voice and for Claude: every one is a command with words to say; through axHub the switch and the way back are
`confirm` tools, so no session can switch by itself. Phone Connect is told how a switch ended through its own `tell`
command; its app reads the shell's commands live and was not changed.

## Tests

- `node deploy/devconsole-switch.test.mjs`: 41 passed. The real Pipeline and Build Studio plugins, the real relay, a
  stand-in old side: everything in the rehearsal's table, plus a plan archived on the new console carried back, a
  switch that was whole and only lost its last word (found done, not undone), and a console that stops taking the
  steps half way (the switch still goes all the way and is never reverted).
- `npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts`: 98 passed (was 71).
- Build Studio: contract 455, driver 48, build-studio 102; `hub-service.test.ts` 70; `build-studio-copy.test.mjs` 18.
- `bash deploy/dryrun/devconsole.sh`: 32 checks, then the pipeline's plugin and host tests (80).

## Things to know

- **The old console is acted on in two places, both only when Brett presses.** The switch flips Pipeline v1's own
  on/off switch in the old console (the step asks for exactly that). The way back writes the old Build Studio's rows
  through the data service, after a backup: there is no other way for it to lose nothing. No code, container or
  setting of the old console was changed by this build.
- **A row archived on the new console** is in the old archive's table after a way back, but the old console keeps its
  archive list in memory, so it shows there after the old console's next archive change or restart.
- **A plan removed on the new console** (it is in the undo list there) is not removed from the old store by a way
  back: nothing is ever taken away there.
- **While the new console drives, the old Build Studio still opens** and shows its last state. A plan changed there
  in that time is kept by a way back unless the same plan was also changed on the new console, which wins.
- **Runs in flight** are not stopped by the switch: they go on in their sessions on the VPS and are collected by
  whichever pipeline is in charge afterwards.
