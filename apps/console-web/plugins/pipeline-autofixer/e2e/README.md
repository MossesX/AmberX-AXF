# Pipeline Autofixer: full pipeline test

`full-pipeline-test.mjs` proves the build pipeline works end to end with no human in the loop. It files one real,
small, docs-only build (the canary, id `autofix-canary-<stamp>`), walks it through every stage, checks each stage
against the builds store, the host and GitHub, and cleans the canary up when it finishes.

```sh
node apps/console-web/plugins/pipeline-autofixer/e2e/full-pipeline-test.mjs            # the whole run
node apps/console-web/plugins/pipeline-autofixer/e2e/full-pipeline-test.mjs --list     # the stages and timeouts
node apps/console-web/plugins/pipeline-autofixer/e2e/full-pipeline-test.mjs --stage ci # re-run one stage
```

Exit 0 only when every stage passes. 1 means a stage failed and 2 means bad usage.

## What the canary does

The canary asks for one change: append the line `- <id>: pipeline canary` to `e2e/CANARY.md`, and nothing else. It has
no code, no UI and no tests, so it is a small build that runs on Opus. Its priority tag defaults to `high`
(`--priority` changes it) so it does not wait behind the whole Queue. The tag is also one of the things the test checks.

## Stages

Each stage has its own timeout. A status that means the build broke (`failed`, `fixing`, `blocked`, `escalated`,
`archived`) ends the wait straight away. Every stage also asks the console API for the build
(`GET …/build-orchestrator/pipeline`, `…/table`, `…/priority/<id>`) and requires the **status**, **priority tag** and
**badge** it shows to match the store. The badge must also be one the stage is allowed to show. The badge is the tab
label for a builds@1 build and the `pipelineView` label for a Pipeline 2.0 build. The console caches its reads for a few
seconds, so it is asked up to four times before a mismatch counts as a failure.

| # | stage | passes when | timeout |
|---|---|---|---|
| 1 | `created` | `pipeline.mjs request` filed the canary, its id starts with `autofix-canary-`, and it is in the store | 5 min |
| 2 | `split` | `pipeline.mjs intake` gave it steps, each one 30 min or less | 15 min |
| 3 | `pending` | it is Pending (`pending` / `split`), or the auto-queue setting has already moved it on from there | 2 min |
| 4 | `queued` | the autofixer queued it (`pipeline.mjs queue --by autofixer`) and it is in the Queue or past it | 5 min |
| 5 | `dispatched` | the dispatcher gave it an account and an agent slot (`agent-slots.mjs status` holds it) | 90 min |
| 6 | `building` | it is building and its tmux session is alive (a session that already ended counts if its recorded end is exit 0) | 15 min |
| 7 | `steps` | every step is ticked and builds-live is healthy (on, not stuck, no error) | 60 min |
| 8 | `built` | it is built and has exactly one PR (open or merged) on `claude/<id>*` or `lander/<id>*` | 60 min |
| 9 | `ci` | CI ran once: each workflow has one run on the PR branch, attempt 1, every run finished green or skipped | 60 min |
| 10 | `merged` | the PR is merged at the head CI went green on (`landing.green.head`, otherwise the green run's sha), and not merged by hand | 60 min |
| 11 | `complete` | `complete` / `landed` with `landed.ci: success`, its line is in `CANARY.md` on `origin/main`, and builds-live published it to main | 30 min |

The canary goes down whichever path the orchestrator gives a filed build. Each stage accepts the builds@1 status and
the Pipeline 2.0 status (`framework/spec/PIPELINE-2.md`) that mean the same thing.

Override a timeout with `--timeout dispatched=180`, or with `AXF_CANARY_TIMEOUT_DISPATCHED=180` in the environment.
`AXF_CANARY_POLL_SEC` (default 20) sets the time between polls.

## Output

The test prints one JSON line per stage, then a `cleanup` line and a `summary` line:

```json
{"stage":"queued","ok":true,"tookMs":8123,"evidence":{"build":"autofix-canary-20261128-201530","status":"queued","queuedBy":"autofixer","console":{"ok":true,"status":"queued","priority":"High","badge":"Queue"}}}
{"stage":"summary","ok":false,"tookMs":5400000,"evidence":{"build":"…","passed":["created","split","pending","queued"],"failed":"dispatched","notRun":["building","…"],"cleanedUp":true}}
```

A full run stops at the first stage that fails, cleans up, and exits 1.

## Autofix activities

Each stage is recorded as one activity of the current autofixer run: `autofixer.mjs activity open --kind test`, then
`activity log` with the evidence (as output on a pass, as an error on a failure, with the PR once there is one), then
`activity close --state pass|fail`. The Autofixer screen shows the test live this way. Outside an autofixer run, use
`--no-activity`. If `autofixer.mjs` refuses a call, the reason goes to stderr and the stage still runs.

## Re-running one stage

`--stage <name>` runs one stage against the newest live canary, or against the one named with `--build <id>`. It does
not clean up unless you also pass `--cleanup`. `--stage created` files a new canary. `--cleanup` on its own only
cleans up.

## What it may touch

- **Writes outside the canary:** only `pipeline.mjs intake`, the same split the dispatcher tick runs every minute.
- **Queue:** it queues only a build whose id starts with `autofix-canary-`. The canary is the one build an autofixer
  run may queue itself, and `--build` refuses any other id.
- **Clean-up** touches only the canary and what the canary made:
  - its leftover tmux sessions
  - an open canary PR, which gets closed
  - its worktrees
  - its local and remote branches `claude/<id>*` and `lander/<id>*`
  - its record, which is archived if it landed (the proof stays in the Archive) and soft-deleted otherwise
    (restorable)
- **`--keep`** leaves the canary in place after a full run, for debugging.

## Environment

- **Console access:** inside the console container, `AXF_TOKEN` (+ `AXF_CONSOLE_PORT`, default 7090) talks to the
  console directly. On the host it goes through `docker exec` into `AXF_PIPELINE_CONSOLE` (default `axf-console`).
- **`--no-console`** skips the console checks. Those checks then report `skipped`, which is never a pass.
- **GitHub token:** it comes from `framework/cli/github-token.mjs` and is sent to `api.github.com` only.
