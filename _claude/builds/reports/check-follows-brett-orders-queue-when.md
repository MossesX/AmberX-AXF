# Check-in follows Brett's orders: it queues when Brett ordered it, never on its own (check-follows-brett-orders-queue-when)

Built Dec 3 2026 on Fable, B-3500, 5 steps on branches `claude/check-follows-brett-orders-queue-when--s1` to `--s5`,
landed together by the lander as PR #1078. Everything is in `deploy/claude-loop`. Doc: `deploy/claude-loop/README.md`
("Brett's orders").

## What Brett asked

Brett, Dec 2 2026, 10:44 PM (voice): "I am me. If I tell him to queue a build, that is me. He only cannot do it on his
own."

## The rule, before and after

**Before** (`brief.md` line 6): "You check and repair. You never put a build in the Queue, never start a build session
and never release a held build: moving a build forward is Brett's call. A stopped or held build stays stopped; say so
in the memory file instead." No exception: an order Brett left in the memory file was not carried out either.

**After:**

- On its own the check-in still never queues, starts or releases a build. Moving a build forward is still Brett's call.
- An order of Brett's in the memory file is Brett making that call ahead of time. The check-in checks the order's
  condition against live state and, when it is met (or there is none), queues the named build through Pipeline 2.
- Condition not met: nothing is queued, and the memory file says so.
- A note from Claude that is not tagged as Brett's order never authorizes a queue, however it is worded.
- A stopped or held build stays stopped unless Brett's order names that build. An order for one build never releases
  another.

## The tag

An order is one line in `memory.md` (outside the checkout, in the check-in's data folder) carrying one of two tags,
upper case, exactly:

| Tag | Meaning |
|---|---|
| `BRETT ORDER` | One time. Carried out once, then done: it never queues twice. |
| `BRETT STANDING ORDER` | Stays in force and is checked on every run. |

The line is written by Brett, or by Claude relaying Brett's voice or chat words. It says "queue", names the build by
its ID, and may carry a condition after `when`, `once`, `after` or `if` (or before the verb: "when …, queue …"):

```
- BRETT ORDER (voice, Dec 2 10:44 PM): queue console-polish when settings-build has landed.
- BRETT STANDING ORDER (chat, Dec 2): queue plan-next-build whenever the Queue is empty.
```

How `loop.mjs` reads a line (`parseOrders`):

- No tag: not an order. A line without "queue" and a build ID after it, or one that says not to queue, is left out.
- A condition on another build ("when `<build>` lands / has landed / is merged", "is built / done / finished") is
  checked live against the builds store. A condition in free words (the Queue is empty, credits are back) is checked
  by the check-in session, which passes how it checked it as `--met "<how>"`. Without that it counts as not met.
- An order is done when its line is ticked (`[x]`) or the memory file holds the check-in's own result line for that
  build: `ORDER RESULT <build>: queued …`. A result line is never read as an order, whatever it quotes. This also
  holds for a standing order that names one build: it queues that build once.

## The Pipeline 2 path

`node deploy/claude-loop/loop.mjs follow-order <build> [--met "<how>"]` (`queueOnOrder`); `loop.mjs orders` lists the
orders in the memory file. The guard (`queueDecision`) comes first: with no open order of Brett's naming the build and
its condition met, no command runs, nothing is written and nobody is pushed. With one:

1. `plan-studio-2/tree.mjs build <item>`: send the plan as a build. Skipped when the build is already in the store.
2. `build-orchestrator/pipeline.mjs release <build>`: only when the build is held and the order names it.
3. `pipeline.mjs split <build> --provider claude`: skipped when the build is already split.
4. Wait until the build shows as split with a model on every step (looks every 15 seconds, up to 10 minutes; a failed
   or rejected build ends the wait). The Fable step count goes into the result.
5. `pipeline.mjs queue <build>`.
6. One line in the memory file's `## Log`: `ORDER RESULT <build>: queued (n steps, m on Fable)` or `failed (<why>)`,
   with the order's line number, its words and the condition.
7. One push to Brett's phone through the console's alert hub (`POST /api/alerts`): "Queued `<build>` on your order" or
   "Could not queue `<build>` on your order", with his own words quoted.

A step that fails stops the sequence; the failure is noted and pushed the same way. Every pipeline command is
injectable (`commands`, `push`, `sleep`, `now`), which is how the tests run the path without a pipeline.

The brief gives the check-in session the same sequence as plain commands, ending in
`pipeline.mjs queue <build> --by brett-order`.

## Files

| Step | File | What |
|---|---|---|
| s1 | `deploy/claude-loop/brief.md` | Line 6: the rule above. |
| s2 | `deploy/claude-loop/loop.mjs` | `parseOrders`, `queueDecision`, `splitReady`, `pipelineCommands`, `pushBrett`, `queueOnOrder`; commands `orders` and `follow-order`. |
| s3 | `deploy/claude-loop/README.md` | Section "Brett's orders": tags, condition, sequence, stopped and held builds. |
| s4 | `deploy/claude-loop/loop.test.mjs` | Four new tests with fake pipeline commands. |
| s5 | `deploy/claude-loop/test.sh`, this report, `_claude/THREADS.md` | The self-test's never-queues check follows the new rule (below). |

## Tests

Run Dec 3 2026 on main with the four step branches (s1 to s4) merged in a scratch worktree, plus this step's `test.sh`.

| Check | Result |
|---|---|
| `node --test deploy/claude-loop/loop.test.mjs` | 13 of 13 pass (9 from before, 4 new) |
| `bash deploy/claude-loop/test.sh` | 55 checks pass |
| `shellcheck deploy/claude-loop/test.sh` | clean |
| `node framework/spec/check-json-data-writes.mjs` | pass: 209 direct JSON writes in 109 files, none new |
| `node framework/cli/tracker.mjs --check` | pass |

The new `loop.test.mjs` cases:

- A tagged order whose condition is met queues the build: tree build, split, wait for the split, queue, note, push.
- An untagged Claude note does not queue, however it is worded.
- No order does not queue: an empty or missing memory file moves nothing.
- A held build that the order does not name is not queued; one the order names is released and queued.

**`test.sh` was red with the new brief and no step owned it, so this step fixed it.** It is a CI check
(`android.yml`, "bash deploy/claude-loop/test.sh") that failed `brief.md` on any queue command, so the brief's own
order command tripped it ("FAIL: brief.md calls a queue or launch command"). It now:

- allows exactly one queue command in the brief, `pipeline.mjs queue <build> --by brett-order`, and requires it once;
- still fails any other queue, launch or release command in the brief, and the same command without the order mark;
- reads the brief one code span at a time, so prose after a command ("tick a one-time BRETT ORDER") is not taken for
  that command's verb;
- requires the brief to say the four parts of the rule (never on its own, the two tags, untagged authorizes nothing,
  stopped stays stopped unless named);
- leaves `run.sh` and `loop.mjs` with no exception. Both still pass the check unchanged.

On this step's branch alone `test.sh` fails, because the branch carries main's old brief; it passes once s1 is merged
with it, which is what the lander's PR holds.

## No UI, no API surface

Nothing visible changed: no screen, no control, no asset, so there is no UI Review item and no REST, MCP or voice
surface to add. The two new CLI commands (`loop.mjs orders`, `loop.mjs follow-order`) are for the check-in session on
the VPS. The check-in settings and their console panel are untouched.

## Open

- Not run against the live pipeline: the queue path is covered with fake commands only. The first real order is the
  first live run.
- The brief has the session run the pipeline commands itself; it does not mention `loop.mjs follow-order`, which does
  the same sequence with the guard, the result line and the push built in. Pointing the brief at `follow-order` would
  make the guard the only path. Left as is: `brief.md` belongs to s1.
- The two paths mark who queued differently: the brief's command carries `--by brett-order`, `follow-order` runs the
  pipeline commands as "brett (order, by the check-in)".
- The check-in installs from the checkout, so the new brief is live on the VPS after the landing's code refresh; no
  install step of its own.
