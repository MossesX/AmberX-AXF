# Pipeline (the new console's own)

The pipeline that runs Build Studio's builds from the new console. A plugin on its own (amberx-plugin@1, it names no
app): its own icon and window, 13 commands, a settings page, three tables on axHub.

It is Pipeline v1's code, brought over as a copy (the splitter, step launch and finish, the jam fix, PR, CI watch, fix
runs, the lander, the driver, the test lane, stop), speaking the contract of the Build Studio plugin's `PIPELINE.md`.
Nothing here imports, asks or needs the old console.

| Part | Where | What it does |
| --- | --- | --- |
| In the console | `index.ts`, `screen.ts`, `shared.ts`, `plugin.json` | the switch, what the last pass did, what it has to tell, its page. Builds nothing: the container can start no process and write no file |
| On the VPS host | `drive.py`, `host/` | the hands: git worktrees, `gh`, headless Claude runs (`deploy/claude-headless.sh`). One pass every two minutes from `/etc/cron.d/devconsole-pipeline` (written by `deploy/install-devconsole.sh`; never for the sandbox) |
| The door between them | `host/door.py` | Build Studio's commands through the shell (`POST /api/shell/run`), asked inside the console's own container so the wall secret never leaves it |

## The contract (PIPELINE.md), as it is spoken

| Contract | Here |
| --- | --- |
| `pipeline.hello` on every pass | first thing in a pass (state `working`), and last (the state the pass found: ready, working, stuck, paused). Switched off: one hello with state `off`, so the driver can be handed back at once |
| `pipeline.next`, `.running`, `.groups`, `.slots`, `.waits` | `ShellStudio.next / running / control / parallel_groups / step_slots / step_waits`: the same methods the pieces called on the old Build Studio |
| `pipeline.report`, with the driver's epoch on every one | `ShellStudio.report`: the epoch the pass was first told goes on every report. An answer that carries another epoch ends the pass (`DriverMoved`); Build Studio refuses a report with an old one |
| `pipeline.kills` | `kill_steps`, first thing in every pass: the run's session is ended and the step reported failed with who asked and why |
| the rules handed in as `rules` | read through the rules store's one door (`node deploy/rules-brief.mjs list`) once a pass and handed in with every `next` and `running`; Build Studio writes them into each brief. The launcher's swap at the start of a run stays, so a run always starts under the list in force then, with its version |
| the driver off = nothing handed out | the pass asks first (`driver.on`); off, it takes, starts and reports nothing and says so on its page |
| `pipeline.fixes` (the Fix Library) | put into the jam fix's fix run and into a CI fix run's brief |

## It stays off until the switch, and there are never two

- **Off until switched on.** The switch is a row of the plugin's own table (`state/switch`), off until someone says
  "switch the pipeline on" (asked twice). Off, a pass does nothing at all.
- **On is refused while Build Studio's driver is off here.** The old Build Studio and its pipeline run the builds
  until the driver is switched over (`build-studio.driver.take`, which itself needs the old pipeline off).
- **The host holds back while the old pipeline is still on.** `drive.py` looks at the old pipeline's own cron file and
  switch (read only, with the old console's own token from its env file on the host). On: this pipeline does not
  start, its page says "Held back", and Brett is told once. No answer (the old console is down or gone): nothing is
  held, the driver lock in Build Studio is what counts.
- **Never a pass of each at once.** A pass takes the very lock file the old pipeline's cron line takes
  (`/run/axf-pipeline-v1.lock`).
- **Handing back.** "Switch the pipeline off", wait for the next pass (two minutes), then `driver.release` in Build
  Studio.

### Going live (after this is merged and Brett says so)

```bash
# 1. the old pipeline off: old console → Settings → Plugins → Pipeline v1 → off
# 2. hand the driver to the new Build Studio (one more reading of the old one, then the switch)
npx -y tsx apps/devconsole/plugins/build-studio/relay.ts take --from https://console.amberxai.com --to https://devconsole.amberxai.com --yes
# 3. in the new console: "switch the pipeline on" (twice). Its first pass comes within two minutes
python3 apps/devconsole/plugins/pipeline/drive.py status        # on the VPS: the switch, who drives, what is running
tail -f /var/log/devconsole-pipeline.log
```

Builds in progress carry on: the worktrees and briefs are where Pipeline v1 kept them (`/root/axf-builds/pv1`), run
names, branches and markers are the same. Roll back: "switch the pipeline off", then
`relay.ts release --to https://devconsole.amberxai.com --yes`, then switch Pipeline v1 on again in the old console.

## It survives a restart in the middle of a step

Nothing is kept in the driver's process or in a file of its own. A run is a tmux session of the host launcher, its
start a git ref, its end a line of the launcher's own log, every status a row of Build Studio. So a pass that is cut
off (the console restarts, the host reboots) is simply made again: an ended run is collected; a run that died with the
host is seen as silent, stopped and re-run; a step reported running whose launch never happened goes back to start. A
console that does not answer ends the pass quietly.

## What was kept, and where it is tested

Claude account picking and the limit retry (a dead login or a usage limit uses no try: another account, or the build
waits), the VPS load limit (the throttle: every run slowed evenly, nothing stopped), the step slots and same-files
waits (Build Studio's brake, read before every start), the time cap and the loop check (Build Studio's clock asks; the
pipeline now really stops the run), the emergency lane, the fix cap, the test lane, GitHub trouble that never fails a
build, CI that never starts, stop with nothing left behind.

**The sandbox gate.** Pipeline v1 did not know it: a built build's merge was refused every pass and showed as stuck.
Now `land` reads the gate's commit status on the PR's own head: waiting for Brett or approved = parked (no alert,
nothing merged by the pipeline; the gate merges the commit he approved, and the next pass reports it landed). Denied =
the build holds the line with his note. With `GATE_MERGE=off` the pipeline merges the approved commit itself.

## Three faults of Pipeline v1 that are not copied

1. **The jam of Dec 25 2026 (build p-c13103b7).** Retry markers (`refs/pv1-jam/<step>/t2 … t4`) are refs of the
   shared repo: removing a build's worktree left them. Sent again, the step was read as being on `t3`, the pipeline
   waited for a run that was never started, and with no brief and no log that run was "quiet for 0 seconds", so it was
   never seen as hung either. Fixed three ways: stopping a build and landing one clear its markers
   (`jam.clear_build`); a step's first try clears that step's own (`jam.clear_step`); and a marker whose run has no
   brief, no log and no session is taken back and the stage before it is read, while a step whose own run is not there
   at all is read as a failed run and takes the ladder (`jam.missing`). The test does exactly it: retried twice,
   stopped, sent again, and the finished run is picked up.
2. **A step's file list is a hard fence, and a merge is not the step's doing.** A step that merged main failed for the
   files the merge brought. Now only the step's own changes are held to its list (`launcher.own_changes`): what is
   uncommitted or untracked, and what the commits made here changed; a commit another branch already holds came in by
   a merge or a fast-forward. Every run is told so at the end of its brief (`launcher.FENCE`).
3. **A fix run's start commit was one ref for every build** (`refs/pv1/fix<n>`), so two builds each on their fix 1
   read each other's. It is per build now (`refs/pv1/<build>/fix<n>`); one Pipeline v1 started is still found.

## Commands

| Say | Command | What it does |
| --- | --- | --- |
| "pipeline" | `pipeline.open` | how it is, as data |
| "how is the pipeline" | `pipeline.status` | off, starting, working, stuck, paused, held back, not answering; the last pass of each lane |
| "switch the pipeline on" / "off" | `pipeline.on` / `pipeline.off` | the switch, asked twice |
| "is the pipeline on" | `pipeline.switch` | the switch and the settings (what the host reads every pass) |
| "give up on …" | `pipeline.give-up` | reports a build in the pipeline failed through Build Studio (with the epoch); asked twice |
| "pipeline alerts" | `pipeline.alerts` | what it has to tell |
| "clear the pipeline alerts" | `pipeline.alerts.clear` | clears them; one that is still true comes back |
| "pipeline help" | `pipeline.help` | what it is |
| (the host) | `pipeline.pass`, `pipeline.alert`, `pipeline.alert.resolve` | what a pass did, and its alerts |
| (the shell) | `pipeline.screen` | its page (page@1) |

Settings (its settings page is made by the framework): tell me when a build is stuck for (15 min), run the test lane,
stop a run that has written nothing for (15 min), slow the runs under heavy load.

## Alerts

One per build and reason, kept in the plugin's own table and shown on its page; quiet at first, loud once the reason
is as old as the setting says. A loud one and a build given up on go to the phone through the Phone Connect plugin,
which hears them. Loud ones, a build given up on and an account that needs a sign-in also go out through
the axHub tool named on the host, when one is set (`AXF_PIPELINE_ALERT_TOOL`, `AXF_PIPELINE_ALERT_ARGS`, `AXHUB_TOKEN` in
`/etc/devconsole/pipeline.env`, root only), once each.

## Tests

```bash
npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts     # the plugin, with the real Build Studio beside it (71 checks)
python3 apps/devconsole/plugins/pipeline/test.py                 # the real host code against that Build Studio (80 checks)
bash deploy/dryrun/devconsole.sh                                 # the installer's dry run: the cron line, then both of the above
node deploy/rules-brief.test.mjs                                 # the rules door's reader, `list` included
PLAYWRIGHT_PKG=<…/package.json> npx -y tsx apps/devconsole/plugins/pipeline/pipeline.test.ts shots /tmp/pipeline-shots
```

## Not done here, and why

- **The step editor does not say the file list is a hard fence.** It is `apps/devconsole/plugins/build-studio/screen.ts`
  (the hint of the field "Files it may touch"), which this step's own file list does not include. The run is told
  (the last lines of its brief); the editor is not. The wording to put there: "One path on a line. This list is a hard
  fence: a step that changes any other file fails. Files that come in with a merged branch are not counted. Steps
  that touch the same files never run side by side."
- **`framework/cli/ci-checks.mjs` does not list the two tests.** Outside this step's list too. CI reaches them through
  the installer's dry run (`deploy/dryrun/devconsole.sh`), which it already runs.
- **The push to the phone is the Phone Connect plugin's** (`../phone-connect/`): it hears a loud `pipeline.alert` and
  `pipeline.gave-up` and sends them to the phone. The axHub tool above is a second road, used only when one is set.
- **A build Brett denies is not rebuilt by itself.** It holds the line with his note; he re-plans it or gives up.
- **The old markers on the VPS** (329 `refs/pv1-jam/*` and `refs/pv1/*` in the checkout) are left: they can no longer
  jam anything, since a first try clears its own.
- **It is not switched on.** That is Brett's: the three steps above.
