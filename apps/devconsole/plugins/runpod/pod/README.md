# Build pod: image and step runner (runpod-step-runner@1)

The pod side of "Build steps can run on a RunPod pod". A RunPod **CPU pod** runs build steps the way the VPS runs them
(`apps/devconsole/plugins/pipeline/host/launcher.py`): headless Claude Code on the step's brief, in a clone on the
step's branch, and the finished work goes back as that branch. The pipeline side that calls it is a later step; this
file is the contract it talks to.

| File | What it is |
|---|---|
| `Dockerfile` (+ `Dockerfile.dockerignore`) | The image: Node 22, git, gh, Python 3, ripgrep, jq, tini, headless Claude Code, Chromium for Playwright (`WITH_BROWSER=0` leaves it out), six slot users. Build context = repo root; the ignore file lets in only this folder's runner files and `framework/schemas/model-policy.json`. |
| `start.sh` | What the pod runs: a quick repo fetch into the pod's mirror, then the runner. |
| `runner.mjs` | The HTTP runner. Also `node runner.mjs warm <repo url>`. |
| `step.sh` | One step: fetch → run → commit and push. The leader of the step's process group. |
| `askpass.sh` | git's `GIT_ASKPASS`: answers with the step's own token from the step's own environment; holds nothing. |
| `runner.test.mjs` | The tests (no RunPod, no Claude: a made-up step against a bare repo in a temp folder). |

```bash
docker build -f apps/devconsole/plugins/runpod/pod/Dockerfile -t axf-build-pod:latest .
node apps/devconsole/plugins/runpod/pod/runner.test.mjs      # AXF_POD_DOCKER_TEST=1 also builds the image and looks inside
```

## Making a pod

One pod for every **6 slots** (`SLOTS_PER_POD`; `podsFor(slots)` in `runner.mjs` = `ceil(slots / 6)`). The pod is
made from the image with these environment variables, and nothing else:

| Variable | What |
|---|---|
| `AXF_POD_TOKEN` | The pipeline's key to this runner (made fresh for the pod, kept by the pipeline on axHub). Without it the runner does not start. It is never handed to a step and is blacked out of every log and answer. |
| `AXF_REPO_URL` | Optional: the repo to fetch at start (https, no sign-in in it). A public repo is ready before the first step; a private one is fetched by the first step with that step's key, and every step after only fetches what changed. |
| `AXF_POD_SLOTS` | Optional, default 6. |
| `AXF_POD_PORT` | Optional, default 7300 (expose it as the pod's HTTP port; RunPod's proxy gives `https://<pod id>-7300.proxy.runpod.net`). |
| `AXF_POD_STEP_TIMEOUT_MS` | Optional: a step's time limit when its start call names none (default 4 hours, at most 12). |

Use container disk for `/work` (the default), not a network volume: a stopped pod then keeps nothing.

## Talking to it

Every call but `/health` sends `Authorization: Bearer <AXF_POD_TOKEN>`; a missing or wrong one is `401`. Answers are
JSON. Every answer about a step carries the runner's `bootId`: a new `bootId` is a pod that restarted.

### Is it up: `GET /health` (no token)

`200 {"ok": true, "$axf": "runpod-step-runner@1", "bootId": "…", "slots": 6}`

### Start a step: `POST /steps`

```json
{
  "id": "p-02640dac-s-af4453b6",
  "repo": "https://github.com/MossesX/AmberX-AXF.git",
  "branch": "claude/pv1-p-02640dac-step-s-af4453b6",
  "base": "main",
  "step": "<the step's whole brief, as the VPS launcher writes it>",
  "model": "fable",
  "secrets": { "CLAUDE_CODE_OAUTH_TOKEN": "…", "GITHUB_TOKEN": "…" },
  "timeoutMs": 14400000,
  "commitMessage": "Build pod image and runner"
}
```

- `id`: letters, digits, `.` `_` `-`, at most 80. `repo`: https, no sign-in in the URL. `branch` / `base`: plain
  branch names; a branch that exists is checked out, a new one is made off `base` (default `main`).
- `step`: the brief (also accepted as `brief`); handed to Claude Code on stdin, nothing else is.
- `model`: `opus` or `fable` (or their ids), read from `framework/schemas/model-policy.json`. Anything else is
  `400 model_refused`, never coerced.
- `secrets`: every key the step needs, by environment name. `GITHUB_TOKEN` (or `GH_TOKEN`) is also what git fetches
  and pushes with (through `askpass.sh`) and what `gh` uses; `CLAUDE_CODE_OAUTH_TOKEN` is what Claude Code signs in with
  (a worker login's token, never an API key). Names that would change how the step runs (`PATH`, `HOME`, `GIT_*`,
  `AXF_*`, `LD_*`, …) are refused.
- Answers `202` with the step (below), `400 bad_request`, `409 exists` (that id is on the pod), `429 full` (every slot
  busy: nothing is queued on the pod, the pipeline picks another pod or waits), `503 draining` (shutting down).

What it runs, in the step's own folder: the mirror is fetched (one lock per mirror), a clone of the step's own is
made from it, then `claude -p --model <id> --permission-mode acceptEdits --allowedTools Bash Edit Write MultiEdit Read
Grep Glob --settings {"disableAllHooks":true} --output-format stream-json --verbose < brief` (the VPS launcher's own
arguments), then anything left uncommitted is committed with `commitMessage` and the branch is pushed.

### Its state: `GET /steps/<id>` (and `GET /steps` for all)

```json
{ "$axf": "runpod-step-runner@1", "id": "…", "state": "running", "ended": false, "why": "", "exitCode": null,
  "branch": "…", "base": "main", "model": "fable", "modelId": "claude-fable-5-2", "slot": 1,
  "branchWas": "new", "startCommit": "<sha>", "commit": "", "pushed": false,
  "startedAt": "…", "endedAt": "", "logLines": 120, "left": 0, "bootId": "…" }
```

`state`: `starting` (fetching) → `running` → `pushing` → one of `done`, `failed`, `stopped`, `timeout`
(`ended: true`). `done` means the branch is on GitHub at `commit` (`pushed: false` only when the branch was already
there and nothing changed). `failed` says why in `why` (`exitCode` is the run's own code). `left` is how many of the
step's processes could not be ended (always 0 unless something is badly wrong). An unknown id is
`404 {"error": "unknown", "bootId": …}`: with a `bootId` other than the one the step was started under, the pod
died in the middle and the step is lost (run it again, on this pod or another).

### Its log: `GET /steps/<id>/log?from=<n>&max=<n>`

`{ "from": n, "next": m, "dropped": d, "lines": ["…"], "ended": bool, "state": "…" }`. Read on with `from = next`.
Lines starting `::axf-` are the runner's markers (`phase`, `branch`, `start`, `exit`, `pushed`, `commit`, `error`);
the rest is the run's own output (Claude Code's stream-json). Every key of the step, as written, URL-encoded and in
base64, the pod token, and anything shaped like a token (GitHub, Anthropic, Slack, RunPod, `Authorization:` headers,
`scheme://user:pass@`) is `[hidden]` before a line is kept. The last 20 000 lines are kept (`dropped` = how many
before them are gone); the log lives in the runner's memory and stays until the step is forgotten.

### Stop it: `POST /steps/<id>/stop`

Ends the step now and answers when it is over: `200` with the step, `state: "stopped"`. Stopping an ended step
answers it as it is.

### Forget it: `DELETE /steps/<id>`

Drops an ended step and its log (`409 running` while it runs). The runner also keeps only the last 50 ended steps.

### Is the pod idle: `GET /idle`

```json
{ "$axf": "runpod-step-runner@1", "idle": true, "running": 0, "slots": 6, "free": 6,
  "idleSince": "…", "idleForMs": 612000, "stopAfterMs": 600000, "stopNow": true, "draining": false, "bootId": "…" }
```

`stopNow` is true after 10 minutes with nothing running (`IDLE_STOP_MS`); the pipeline then stops the pod. The clock
starts when the pod starts and again whenever its last step ends.

## Keys: for that step only

- They come in the start call and live only in the runner's memory and the step's environment: never a file, never a
  command line, never git's config (git asks `askpass.sh`, which reads the environment).
- With the image's slot users (`axf-slot1`…`axf-slot6`, group `axf-steps`) the runner, as root, starts each step as
  its slot's user, with a folder (`/work/steps/<id>`: clone, home, temp, brief) that only that user can read, so no
  other step can read its environment or its files. Only the shared repo mirror is in the group.
- When the step ends (done, failed, stopped, timeout), its keys are dropped from memory and its folder is removed.
- The image declares no key, and its build context cannot carry one (`Dockerfile.dockerignore`).

## No process left behind

`step.sh` is started as the leader of a process group of its own, and every process of the step carries
`AXF_POD_STEP=<id>` in its environment. When the step ends, fails, is stopped or times out the runner sends `SIGTERM`
to the group and to every process carrying the marker (the ones that left the group with `setsid`, `nohup` or as
daemons), waits 5 s, then `SIGKILL`s what is left, until none is. The runner ends every step the same way when the
pod is told to stop (`SIGTERM`). `tini` reaps what is orphaned.
