# Prove it: small real builds go from a plan to main on the new console's pipeline

Build pv1 / plan `p-4143c48d`, step `s-145e4946`, Fable, headless, Dec 26 2026. Branch `claude/pv1-p-4143c48d`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What was asked

In the sandbox, with the old console stopped: a small plan by a tap and another by voice, sent, split, built, checked
and finished. One broken on purpose and fixed. The pipeline killed in the middle of a step, carrying on. Tests in CI
for the screen, the pipeline, the copy and the switch. After Brett presses the switch on the live console, the same
check there with one tiny real build, and the result told to him. Until that passes, the port is not called done.

## Where it stands

| | |
| --- | --- |
| The practice, on the VPS | **passed, 34 of 34**, with real headless Claude runs and real taps in a phone-size browser (Dec 26 2026, 08:14 to 08:17 UTC; the record is `devconsole-prove/practice-real-claude.txt`) |
| The same practice in CI | `node deploy/devconsole-prove.test.mjs`: 54 passed (the look 20, the practice 34), with a stand-in for the Claude runs |
| The live proof | **not run yet, and it cannot be until Brett presses the switch.** It then starts by itself. Until it has passed, the console says "The port is not done yet" on the Pipeline page, in "is the port proven" and in "how is the switch" |

**The port is not called done.** It is called done only by the console itself, when the live proof build has its
line on main.

## The practice: what ran, and what was stood in for

`node deploy/devconsole-prove.mjs sandbox --claude real --shots <dir>` on the VPS.

Real:

- **The new console**: this branch's own host (`apps/devconsole/server/main.ts`) as its own process, the shell, Build
  Studio, the Pipeline plugin and Phone Connect loaded the way the container loads them, behind the sign-in wall
  (every call signed the way axHub's wall signs), on a real Postgres 16 with the database walls.
- **The pipeline**: every pass its own process (`python3 …/pipeline/drive.py pass`), as its cron line runs it.
- **The runs**: real headless Claude runs through the host launcher (`deploy/claude-headless.sh`) on this host's
  logins: the two steps, the fix run and the proof build's step. Four runs, $1.33 together (Fable for the two steps the splitter gave it, Opus for the voice step and the fix run).
- **The taps**: Chromium at a phone's size with touch, pressing Build Studio's own controls (the New plan field, Add
  plan, the New step field, Add step, To the queue). Each button measured at least 44 px.
- **Voice**: the phone's road (`/api/shell/voice`): "new plan Proof by voice", "add step … to proof by voice",
  "queue plan proof by voice", and later "run the proof build", said twice.
- **git**: a repo with an origin, the builds' worktrees, branches, pushes and merges.
- **The checks**: the stand-in for CI really runs the repo's own check on the pushed commit; a red run's log is that
  check's own output, and that is what the fix run is handed.

Stood in for, and why:

- **GitHub** (`gh`): pull requests, CI runs and merges are answered on this machine against the scratch origin. A real
  pull request would have to be merged into the real main, and only Brett approves that. The live proof does it for
  real.
- **Brett's answer at the sandbox gate**: the drill writes the status his approval writes, for the exact commit.
- **The database**: a throwaway Postgres of its own (docker, removed afterwards), not the sandbox's `amberx_sandbox`.
  That one holds copies of the real builds in progress (this build among them), and a second pipeline must never be
  handed them. So "in the sandbox" here means: a test copy on the VPS that reaches nothing live.
- **"The old console stopped"**: the real old console was **not** stopped. This build runs on its pipeline, and no
  build may stop it. For the practice its address is a dead port: the pipeline asked it "is the old pipeline on" 14
  times, never got an answer, and carried on; nothing else was ever sent there.

## The road, and what each part showed

| | |
| --- | --- |
| Start | the new Build Studio does not drive and its pipeline is off; a pass does nothing. With the old pipeline off, the driver is taken, the pipeline switched on, and the first pass says hello |
| By a tap | the plan is made and sent by real taps on a phone-size page; nothing breaks on the page |
| By voice | the second plan is made, given its step and sent by voice |
| Split and built | the first is taken and split (the splitter found its file in the step's words); its brief carries the rules; the second waits its turn |
| **Killed in the middle** | a pass is killed half way (SIGKILL, its whole process group), then the console itself is killed and started again. The build, its running step, the switch and the driver are all still there; the run went on and ended; the next passes collected it, opened the pull request, and the check passed |
| Brett's approval | built, it is parked (not stuck) and nothing merges, however many passes are made; approved, that exact commit is merged and the build is landed |
| **Broken on purpose** | a bad line is put into the second build's work before it is collected. The check goes red on its pull request, the build goes to Fix PR, the pipeline starts a fix run with the failing log in its brief, the fix goes out as its own pull request on the build's branch, the check goes green, and the build lands. Main holds the line said by voice and not the bad line |
| The proof build | asked by voice (twice); the VPS's look makes its plan once, follows it, says all seven checks, and passes when its line is on main. A second look makes no second plan |
| The end | main passes its own check; Phone Connect holds a notice for each landing and for the proof's result; nothing is stuck, queued or left running |

## What the practice found in the code

Nothing in the pipeline, Build Studio or the switch had to be changed to pass. Two things it showed that are worth
knowing:

- **A plan made by voice has no steps and cannot be queued** until "add step … to …" is said. Build Studio says so
  ("has no steps: add at least one before queueing it"). Voice also drops punctuation, so a file path cannot be said
  in a title; the step said by voice points at the repo's readme instead.
- **The default lets two builds run at once.** The practice sets builds at once to one, so the build that is killed
  and the one that is broken are told apart.

## After the switch: the live proof

Nothing has to be started by hand.

1. Brett presses the switch ("switch to the new pipeline", twice). When the VPS says it is done, the Pipeline plugin
   asks for the proof build by itself (`proof.ts`, one row: `proof/now`).
2. The VPS's look (`deploy/devconsole-prove.mjs tick`, every minute, in `/etc/cron.d/devconsole-switch`) makes the
   plan through Build Studio's own commands: one step, one line in `_claude/builds/proof/devconsole-pipeline.md`.
3. The new pipeline takes it like any build: split, a real Claude run, a real pull request, real CI, the sandbox,
   **his approval**, main. The look only reads; it never moves, fixes, approves or merges anything.
4. When the line is on origin's main the proof passes, the page says **Proven**, and his phone is told ("The proof
   build landed: the new pipeline is proven"). If the build fails, is removed, or has not landed in 48 hours (a
   setting), the proof fails with the reason, his phone is told, and "run the proof build" tries again.

```bash
node deploy/devconsole-prove.mjs status      # on the VPS: proven or not, and every check (exit 0 = proven)
tail -f /var/log/devconsole-switch.log
```

## The screens

The proof on the Pipeline page: proven (phone, light and dark), on its way (phone; laptop, dark), failed (phone, laptop).

![proven](devconsole-prove/phone-light-05-proven.png) ![proven, dark](devconsole-prove/phone-dark-05-proven.png)

![on its way](devconsole-prove/state-proof-building-phone-light.png) ![failed](devconsole-prove/state-proof-failed-phone-light.png)

![on its way, dark](devconsole-prove/state-proof-building-laptop-dark.png)
![failed](devconsole-prove/state-proof-failed-laptop-light.png)

The practice as the console showed it: two plans sent (phone), the first building, built and waiting for Brett, all landed (phone).

![sent](devconsole-prove/phone-light-01-two-plans-sent.png) ![landed](devconsole-prove/phone-light-04-all-landed.png)

![building](devconsole-prove/desktop-light-02-first-building.png)
![waiting](devconsole-prove/desktop-light-03-built-waiting-for-brett.png)

## Where it is

| | |
| --- | --- |
| `apps/devconsole/plugins/pipeline/proof.ts` | the ask, the run's one row, the plan it is made of, the words, the page's section |
| `apps/devconsole/plugins/pipeline/index.ts`, `screen.ts`, `plugin.json` | 4 commands (`proof`, `proof.status`, `proof.cancel`, `proof.step`), the table, the event, the setting "The proof build may take at most"; a finished switch asks for the proof; version 1.2.0 |
| `deploy/devconsole-prove.mjs` | the VPS's part: `tick`, `status`, `sandbox` |
| `deploy/devconsole-prove.drill.mjs` | the practice: the stage (Postgres, the host, the signed door, the repo, the stand-ins) and the road |
| `deploy/devconsole-prove.test.mjs` | the look against the real plugins (20 checks), then the practice (34) |
| `deploy/devconsole-switch.mjs` | the cron file gets the look of the proof build |
| `deploy/install-devconsole.sh`, `deploy/dryrun/devconsole.sh` | the comment; the dry run checks the new cron line (33 checks) |
| `framework/cli/ci-checks.mjs` | CI check `deploy-devconsole-prove-test` |

## Tests in CI for the screen, the pipeline, the copy and the switch

| | Check in CI | |
| --- | --- | --- |
| The screen | `devconsole-build-studio-screen` (`screen.test.ts`), `devconsole-pipeline-plugin` (the Pipeline page, 122 checks, was 98) | there before; the proof's 24 checks are new |
| The pipeline | `amberx-db-walls` runs the installer's dry run, which runs the host's end-to-end test (`pipeline/test.py`, 80 checks) | there before |
| The copy | `deploy-build-studio-copy-test`, `devconsole-build-studio-store` | there before |
| The switch | `deploy-devconsole-switch-test` (41 checks) | there before |
| The proof | `deploy-devconsole-prove-test` (54 checks) | new |

## Things to know

- **Phone Connect's app was not changed.** The new commands are read from the shell live, and the result goes
  through its `tell` command, as the switch's does.
- **No pictures were sent to UI Review.** It lives in the old console, which no build may touch now; the pictures
  are in this report, and the branch goes to the sandbox for his approval like every build.
- **The proof file does not exist yet** (`_claude/builds/proof/devconsole-pipeline.md`). The proof build's step
  creates it with its heading; that is part of what it proves.
- **The live proof waits its turn.** After the switch the builds in progress carry on first; the proof build is a
  plain queued build, not an emergency one.
- **Cost of the live proof**: one small Claude run (about $0.45 in the practice) and one CI run.
