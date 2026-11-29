# FIXER-RUN — fixer-run@1, the live stream of an autonomous fixer run

Status: contract since Nov 29 2026 (build `autonomous-fixer-watch-page-live-console`, step s1; Brett: "a console page
to watch the autonomous VPS fixer live, no refresh"). Schema: `framework/schemas/fixer-run.json` (the root validates
one event; `$defs/state` is the folded document). Web only; the Kotlin twin is a deferred gap (PORTING.md, to be
recorded by the step that adds the reference core).

## Why

The watch page shows one run six ways at once: a raw terminal, a plain-English feed, a plan tree whose rows nest under
the decision that caused them, a timer, a cost meter and a health strip with a kill switch. All six must agree and all
six must update without a refresh. So the fixer's runner emits **one ordered stream of events per run**, and every
surface (the page, REST, MCP, the CLI) reads that stream or the document it folds into. This contract is the events,
how they nest, and how a reader stays in order and catches up after a drop.

`autofix@1` (PIPELINE-AUTOFIX.md) stays the Autofixer's own store: run state machine, task memory, activities, missing
things. `fixer-run@1` is the wire format for watching. The runner translates; the mapping is at the end.

## The envelope

Every event is one JSON object with these five fields, plus the fields of its kind:

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | `1` | contract version |
| `run` | id | the run this event belongs to |
| `seq` | integer ≥ 1 | position in the run's stream: starts at 1, goes up by exactly 1, never reused. **The only ordering key** |
| `at` | ISO time | the emitter's clock when it happened. For display and timers, never for ordering |
| `kind` | string | one of the kinds below |

Ids (`run`, node ids) match `^[a-z0-9][a-z0-9._-]{0,63}$`. A node id is unique in its run across plans, decisions and
actions. `''` means "none" wherever an id is optional.

## Event kinds

| Kind | Own fields | What the page does |
| --- | --- | --- |
| `run` | `state`, `outcome?`, `title?`, `model?`, `session?`, `startedAt?`, `endedAt?`, `cap?`, `why?` | sets the header. First event of every run (seq 1) and sent again on each change of state |
| `output` | `text`, `stream?` (`out` · `err` · `in`), `node?` | Terminal tab: writes the chunk as is |
| `say` | `text`, `tone?` (`info` · `good` · `warn` · `bad`), `node?` | Plain English tab: appends the line |
| `plan` | `id`, `parent?`, `title?`, `status?`, `detail?` | Plan tree: adds the plan, or updates the one with that id |
| `decision` | `id`, `parent`, `title?`, `status?`, `detail?` | Plan tree: adds the decision under its parent, or updates it |
| `action-start` | `id`, `parent`, `title`, `detail?` | Plan tree: adds the action, badge `running`; the action timer restarts |
| `action-detail` | `id`, `detail` | merges detail into a running action |
| `action-end` | `id`, `status` (`passed` · `failed` · `skipped`), `detail?` | the badge changes; the row stops counting |
| `cost` | `tokens`, `usd`, `total`, `node?`, `model?`, `estimated?` | cost meter and the per-plan figures |
| `timer` | `elapsedMs`, `capMs`, `leftMs?`, `action?`, `actionElapsedMs?` | re-syncs the three clocks |
| `health` | `cpuPct`, `memUsedBytes`, `memTotalBytes`, `diskFreeBytes`, `diskTotalBytes`, `load1?`, `cores?`, `mount?` | health strip |
| `kill` | `phase` (`requested` · `stopping` · `done` · `refused`), `by?`, `why?` | kill switch state |
| `snapshot` | `state` | replaces everything the page holds (see Resume) |

A reader **ignores a kind it does not know and a field it does not know**, but still counts the event's `seq`. The
schema is strict so emitters are; readers are lenient so the list can grow inside `@1`.

### run

`state`: `starting` → `running` → `stopping` → `ended`. `stopping` may be skipped. `ended` is final, and the `run`
event that carries it is **the last event of the run**: nothing follows it.

`outcome` is `''` until the run ends, then one of `passed` (the fixer finished and its final check passed), `failed`
(it gave up or crashed), `killed` (the kill switch), `capped` (a cap ran out), `stopped` (the runner ended it for any
other reason). `why` is one plain sentence.

`cap` is `{ ms, usd }`: the time cap and the spend cap. 0 or absent means no cap of that kind. A later `run` or
`timer` event may change the time cap; the newest wins.

### output

Raw session output for the Terminal tab: bytes as the session wrote them, ANSI escapes and line ends kept, decoded as
UTF-8. One event is one chunk of at most 8000 characters, normally one line; a longer line is split across consecutive
events and the reader simply concatenates. `stream` defaults to `out`; `in` is what was typed into the session. `node`
names the action that produced the chunk, so a row can show its own output and "Show in terminal" can scroll to it.

Secrets never go on the stream: the emitter redacts tokens and keys before it assigns a `seq`.

### say

One line for the Plain English tab: what the fixer is doing or what it found, written for someone who does not read
code. No commands, no file paths, no ids, no stack traces. `tone` colours the line and defaults to `info`. `node`
links the line to a tree row.

The emitter writes a `say` at least for: every plan, every decision, every failed action, a kill and the end of the
run. It is free to write more.

### plan, decision, action: the tree

Three node types make the tree. All three share `id`, `parent`, `title`, a badge and a `detail` object.

| Type | Created by | `parent` must be | Ends |
| --- | --- | --- | --- |
| plan | `plan` | `''` (top level), a **decision** (the re-plan that decision called for) or a **plan** (a part of it) | when an explicit `status` other than `running` is sent, or with the run |
| decision | `decision` | a **plan** (a step of it), or the **action** or **decision** whose result led to it. Never `''` | never by itself: its badge is rolled up |
| action | `action-start` | the **decision** that caused it, or the **action** it is a sub-step of. Never `''`, never a plan | `action-end` |

Rules:

1. **Nest under the cause.** `parent` is the node that caused this one, not the one that happened to run before it. An
   action always hangs under a decision. When the fixer acts with no stated choice, the emitter writes the decision
   first ("Run the next step of the plan") so the rule holds and the tree reads the same everywhere.
2. **A result is its action.** There is no result node: the outcome of an action is its `action-end` (`status`, plus
   `detail.summary`, `exitCode`, `output`, `errors`). What the fixer does *about* a result is a new decision whose
   parent is that action, so a failure, the choice to retry and the retry read as one indented chain.
3. **Parents come first.** The emitter sends a node before anything that names it as `parent` or `node`. `parent`
   never changes after the node is created, and a node is never removed.
4. **Same id, same node.** A second `plan` or `decision` with a known id is an update: fields given replace the old
   ones, `detail` merges. A second `action-start` for a known id is ignored.
5. **Finished stays finished.** An action that has ended never reopens and ignores later `action-detail`. A retry is a
   new action with a new id under the decision to retry.
6. **Siblings are in `seq` order** of the event that created them.

A reader that meets a node whose parent it does not have (a bug upstream) shows it at the top level and moves it under
the parent if that parent ever arrives; it never drops the row.

### Badges

A badge is one of `running`, `passed`, `failed`, `skipped`.

- **Action**: `running` from `action-start`, then exactly the `status` of its `action-end`.
- **Plan and decision**: the explicit `status` if an event gave one; otherwise rolled up from the direct children's
  badges, first match wins:
  1. any child `running` → `running`
  2. any child `failed` → `failed`
  3. any child `passed` → `passed`
  4. any child `skipped` → `skipped`
  5. no children → `running`

  The emitter sets an explicit status to say what roll-up cannot: a plan that was abandoned (`skipped`), a plan that
  succeeded although an early attempt failed (`passed`), a plan that is done.
- **End of run.** When the `ended` event arrives, every node still `running` (explicit or rolled up from nothing)
  becomes `skipped` if the outcome is `killed`, `capped` or `stopped`, and `failed` if it is `failed`. On `passed`
  the emitter has already closed every action; a leftover is closed as `skipped`.

### detail

What a row shows when it is clicked open. All fields optional:

| Field | Used by | Meaning |
| --- | --- | --- |
| `goal` | plan | what the plan is for |
| `steps[]` | plan | the steps as the fixer wrote them, in order (text only: rows appear as the steps happen) |
| `why` | decision | the reasoning in plain English |
| `options[]` | decision | `{ label, chosen, why }`: what was considered and which one was picked |
| `tool` | action | `bash`, `edit`, `git`, `ci`, … (open list) |
| `commands[]` | action | commands run |
| `exitCode` | action | integer, or `null` when there is none |
| `output` | action | the tail of its output, ≤ 20 000 characters |
| `errors[]` | action | error lines pulled out for the reader |
| `files[]` | action | files touched |
| `links[]` | any | `{ label, url }`: PRs, CI runs, logs |
| `summary` | any | the result in one plain sentence |

Merging (updates, `action-detail`, `action-end`): lists append and drop exact repeats, keeping the newest 200;
`output` appends and keeps its tail; every other field replaces.

### cost

`tokens` is `{ input, output, cacheRead, cacheWrite }` (whole numbers, absent = 0; the classes of `model-pricing@1`).
`usd` is dollars rounded to 6 places.

- `tokens` and `usd` on the event are the **delta** since the previous `cost` event. `node` says which row spent it;
  `''` is spend outside the tree (start-up, reading memory).
- `total` is the **run's total after the delta** and is authoritative: the meter shows `total`, so a reader that
  missed nothing and a reader that just resumed show the same number. Totals never go down.
- **Cost per row** is the sum of the deltas attributed to it. **Cost per plan** (the figure in the tree) is the
  plan's own cost plus the cost of every row under it, so a sub-plan's spend counts in its parent plan too.
- `estimated: true` means the dollars were priced from `framework/schemas/model-pricing.json`, not reported by the
  session. The meter marks an estimate as one.

The emitter sends a `cost` event at least at every `action-end` and whenever unreported spend passes $0.01.

### timer

The page shows total runtime, time on the current action, and time left in the cap. It counts by itself; `timer`
events keep it honest.

- `elapsedMs`: total runtime at `at`. `capMs`: the time cap, 0 for none. `leftMs`: `capMs - elapsedMs`, floored at 0.
- `action`: the innermost running action (`''` between actions) and `actionElapsedMs`: how long it has run.
- Sent right after the first `run` event, whenever the cap changes, and **at least every 5 seconds** while the run is
  live. It doubles as the stream's heartbeat.
- Between syncs the reader adds its own monotonic time since the event **arrived** to the event's figures. It never
  subtracts the event's `at` from its own wall clock: the two clocks are not the same clock.
- `action-start` restarts the action clock at 0 and `action-end` clears it (back to the parent action if that is
  still running) without waiting for the next `timer`.
- After `ended` all three clocks freeze on the last figures.

When `leftMs` reaches 0 the runner, not the page, ends the run: `kill` (`by: 'cap'`) then `run` `ended`, outcome
`capped`.

### health

A sample of the host: `cpuPct` (all cores, 0–100), `load1` and `cores`, memory used / total and disk free / total in
bytes for `mount` (default `/`). Sent at least every 5 seconds while the run is live. Only the newest matters; the
page may keep a short history for a sparkline. Colour thresholds belong to the page.

### kill

The kill switch is a **request made out of band** (a POST on the page's API, an MCP tool, the CLI); the stream reports
what became of it, so every open page sees the same thing:

`requested` (someone pulled it; `by`, `why`) → `stopping` (the runner is ending the session) → `done`, followed by
`run` `ended` with outcome `killed` (or `capped` when `by` is `cap`). `refused` ends the attempt instead: the run had
already ended, or the caller may not kill it; the run goes on.

The page disables the switch from `requested` until `done` or `refused`. Pulling it twice is one kill.

## Ordering

1. One writer per run assigns `seq`. Events are written to the run's log before they are sent, so the log is the
   stream.
2. A reader keeps a cursor: the `seq` of the last event it applied. It applies an event only when
   `seq === cursor + 1`.
3. `seq <= cursor`: a duplicate. Drop it.
4. `seq > cursor + 1`: a gap. Do not apply it; reconnect from the cursor (below).
5. `at` is never compared across events to order them. Two events may carry the same `at`.
6. Applying an event is deterministic: the same events in the same order give the same document, on any reader.

## Transport and resume

The stream is server-sent events, one per fixer event: `event:` is the kind, `id:` is the `seq`, `data:` is the event
as one line of JSON. A `: ping` comment at least every 15 seconds keeps idle connections open; it is not an event and
has no `seq`.

| The reader connects with | The server sends |
| --- | --- |
| no cursor (first load) | one `snapshot`, then every event after it, live |
| `Last-Event-ID: n` (or `?since=n`), and event `n + 1` is still in the replay window | events `n + 1 …` in order, then live |
| a cursor older than the replay window, newer than the stream, or for another run | one `snapshot`, then live |

- A **snapshot** carries `state`, the whole folded document, and its envelope `seq` equals `state.seq`: the last event
  folded in. The reader **replaces** everything it holds with `state`, sets its cursor to that `seq` and carries on.
  A snapshot is the one event exempt from ordering rule 2; it does not consume a sequence number of its own. The row
  the user has open, the collapsed branches and the scroll position are the page's, keyed by node id, and survive a
  snapshot.
- The replay window is at least the newest 2000 events and at least the last 10 minutes.
- The snapshot's `output` (newest 2000 chunks) and `says` (newest 500 lines) are tails. Older terminal output is
  fetched by `seq` range from the page's API, not from the stream.
- On a drop the reader reconnects with its cursor, backing off from 1 second to 30. It shows "reconnecting" and keeps
  the clocks counting. No event in 20 seconds on a live run (three missed timers and a missed ping) is a drop.
- After `run` `ended` the server may close the stream and the reader does not reconnect. Opening an ended run gives a
  snapshot and a close.
- A new run is a new `run` id with `seq` back at 1. A reader that sees an event for another run id discards its
  cursor and reconnects for that run.

## The folded document

`{ $axf: 'fixer-run@1', seq, run, nodes[], cost, unattributed, timer, health, kill, says[], output[] }`
(`$defs/state`):

- `seq`: the last event folded in. `run`: the newest header fields.
- `nodes`: every row `{ id, type, parent, title, status, explicit, seq, startedAt, endedAt, cost, subtreeCost,
  detail }`, ordered by `seq`, so a parent is always before its children and the tree builds in one pass. `status` is
  the badge as shown (rolled up when `explicit` is false). `startedAt` is the creating event's `at`; `endedAt` is the
  `action-end`'s, or for a plan the event that gave it a final explicit status.
- `cost`: the run's total. `unattributed`: spend with no row. `sum(node.cost) + unattributed = cost` whenever the
  emitter's totals and deltas agree; when they do not, `cost` (from `total`) is right and the difference goes to
  `unattributed`.
- `timer`, `health`, `kill`: the newest of each, with its `at`.
- Limits: 5000 nodes, 2000 output chunks, 500 plain-English lines; lists in `detail` 200. Past the node limit the
  oldest **finished top-level plan and everything under it** is folded away first; a running branch is never dropped.

## How it maps to autofix@1

| autofix@1 | fixer-run@1 |
| --- | --- |
| run `starting` / `running` / `stuck` / `waiting-missing` | `run` `starting` / `running` (stuck and waiting are a `say` with tone `warn`; the run is still live) |
| run `restarting` | `run` `running`; the restart is an action with `tool: 'restart'` |
| run `passed` | `run` `ended`, outcome `passed` |
| run `stopped` | `run` `ended`, outcome `failed`, `killed`, `capped` or `stopped` by cause |
| activity `running` / `pass` / `fail` / `skipped` | action `running` / `passed` / `failed` / `skipped` |
| activity `details` (`commands`, `output`, `errors`, `files`, `prs`, `ciRuns`) | `detail` (`commands`, `output`, `errors`, `files`; PRs and CI runs become `links`) |
| activity `costUsd`, run `costUsd` | `cost` deltas on the action's node, `total.usd` |
| terminal chunk `{ seq, stream, text, at }` | `output` (its own stream-wide `seq`; the chunk's old `seq` is not kept) |
| task memory `doing` / `next` | the top-level plan's `detail.steps` |
| missing thing | `say` with tone `bad` |

## Decisions

- **One stream, not six.** Terminal, plain English, tree, cost, clocks and health share one `seq`, so the tabs cannot
  disagree about what has happened and one cursor resumes all of them.
- **`seq` orders, `at` displays.** Clocks on the VPS and in the browser differ; a counter does not.
- **Deltas plus an authoritative total** for cost: deltas give cost per plan, the total makes the meter self-healing.
- **Actions hang under decisions, always.** A synthesized decision costs one row and keeps "why did it do that" one
  indent up from every action.
- **No pending badge.** The brief's four states are the whole set; steps not yet started are text in
  `detail.steps`, not rows.
- **Kill is a request, the stream is the receipt.** The page never assumes the kill worked; it waits for `done`.
- **Snapshots replace, never merge.** A reader that fell behind has one path back, and it cannot end up half right.

## Not in this step

The reference core (`framework/core/fixer-run.mjs`: `step`, `reduce`, roll-up, `jsonSchema()`), its fixture and
check, the `.d.mts` types, the emitter in the runner, the SSE route, the kill endpoint and the page belong to the
later steps of the build. When the core lands, `framework/schemas/fixer-run.json` becomes its generated output
(`node framework/cli/axf.mjs schemas`) and the PORTING.md row is added with it.
