# CI skip gate (ci-skip@1)

Brett, Nov 28 2026: a gate "that decides when a build may merge without CI. Starting rules: docs-only changes, and a
build whose only CI failure is on its last step (like PR 945). If main goes red after a skip, fix forward with a Fable
session. Skips are decided case by case for now; rules can grow later."

Brett, Dec 7 2026 (Tighten Up Watchdog review, rule 17): **no automatic CI skips.** No rule ever skips by itself. A skip
exists only when Brett asks for it, for one head, with his own signed-in click in the console (Skip CI).

CI stays the rule. The gate's rules name the few cases where a build qualifies for landing without CI and say why. They
land nothing and ask nobody. A rule never says a build is safe: it only says "this build qualifies". What lands a head
without CI is a person's request for exactly that head, and nothing else.

| Part | File |
| --- | --- |
| Engine (pure, no I/O): `CI_SKIP_RULES`, `evaluateCiSkip`, `skipRequest`, `requestAllows`, `normSkipRecord` | `framework/core/ci-skip.mjs` |
| The lander's side: reads the request, lands on it, keeps the record | `deploy/lander/ci-skip.mjs` |
| The request: person-only route `POST …/gate/ci-skip/<build>`, console action `gate.ci-skip` | `server/ci_skip_route.py` in the console's gate plugin |
| Conformance + golden fixture | `framework/spec/check-ci-skip.mjs`, `framework/spec/fixtures/ci-skip.json` |
| The gate end to end (lander, dispatcher, hold, re-pull) | `framework/spec/check-ci-skip-flow.mjs` |

`node framework/spec/check-ci-skip.mjs` checks the engine against the fixture, the rules below, and that the lander and
the route keep rule 17; `node framework/spec/check-ci-skip.mjs --write` regenerates the fixture from the engine.

## No automatic skips (rule 17)

1. **No rule skips by itself.** A rule has one way to decide: `ask`. There is no `auto`. A rule row or a setting that
   says `auto` (rule sets saved before Dec 7 2026 may) reads as `ask`. `evaluateCiSkip` never answers `skip`.
2. **Nobody is asked.** The lander writes no question and no build waits for an answer. Without a request a red head
   goes the usual way (the fix rule) and a pending one waits for CI.
3. **A skip is a person's request for one head.** Brett asks with his own signed-in click (right-click a build →
   Skip CI). The request names the build and one full commit; a new head needs a new request.
4. **Only a person signs.** A record signed by a rule, the lander, the console token, a session, an agent or nobody
   allows nothing, whatever its verdict says (`NOT_A_PERSON`, `personName`).
5. **A request needs no matching rule.** The rules are what the request is shown against: the rule the build matched is
   written beside the request, or `by-request` when it matched none.
6. Everything else stands: a fix build or a build with a fix PR never skips CI; the gate off means no skip; after a
   skip main is held until it is green again (main-hold@1) and a red main is fixed forward, never reverted.

## The request

`POST …/gate/ci-skip/<build>` (under the console's plugin API) with `{ head, pr?, why? }` (console action id `gate.ci-skip`, `personOnly`).

| | |
| --- | --- |
| Who | Brett's signed-in admin session on the console's own origin. The console token, sessions, agents, MCP, the CLI and voice get `403` with `personOnly: true`, `requires: "person"`, and nothing is read or written. |
| `head` | The full commit (40 hex) the skip is for. A branch, a short sha or no head is `400`. |
| `pr` | Optional. When the build is landing through a PR, another number is `409`. |
| `why` | Optional: his own words, kept as the first reason. |
| Refused | `404` a build the builds store does not have; `409` a closed build, a fix build, a head that already landed, the gate switched off. |
| Writes | The skip record of that build and head (`ci-skip/skips/ci-skip-<build>-<first 12 of head>.json`): verdict `skip`, `decidedBy` his name, `rule: by-request`, `state: ci-skip-requested`, plus `decision` and `request` (who, when, why). Asking twice for the same head changes nothing (`already: true`). |

`skipRequest({ build, headSha, pr, by, at, mainSha, why, result })` is the same record in the engine, for hosts and
ports: `null` without a person, a build or a full head; with `result` (what `evaluateCiSkip` answered) the matched rule
and its reasons go on it. `requestAllows(rec, headSha)` is true only for a `skip` a person signed, for exactly that
head. `recordAllows` is the same function under its first name.

The lander (`makeCiSkip().decide`) reads the record of the head it is about to merge. A person's request for that head
(or an approval a person gave through `ci-skip/decide`): it lands, pinned to the head, without waiting for CI; the
record gets the rule the build matched, the CI state and main as it stood, and is closed (`state: landed`, the merge
commit) after the merge. Anything else: CI decides.

## The evaluation

`evaluateCiSkip({ build, changedFiles, stepFiles, ciRuns, rules, settings })` → `{ verdict, rule, reasons[] }`

| verdict | Means | `rule` | `reasons` |
| --- | --- | --- | --- |
| `ask` | A rule matches: the build qualifies. Nothing lands on this answer; only a person's request does. | the rule | why it matched |
| `no` | No rule matched, the gate is off, or the input could not be judged. CI decides, as always. | `''` | why each rule did not match, as `<rule>: <reason>` |

The answer is never `skip`: that word belongs to a record a person signed.

1. The gate off (`settings.enabled: false`): `no`.
2. Every rule that is on is tried, in registry order (`checkRules` returns the row per rule:
   `{ rule, on, decide, match, reasons[] }`, `decide` always `ask`).
3. The first match in order is the rule named.
4. Whatever cannot be read counts against the skip: no files, no runs, an untraceable failure, a rule that throws.

### Inputs

The host gathers them; the engine only reads them.

| Input | Shape |
| --- | --- |
| `build` | `{ id, pr?, headSha?, steps: [id \| { id, files? }] }`, steps in build order. With `headSha`, runs for another head do not count. |
| `changedFiles` | Every path the build changes against main (both sides of a rename). |
| `stepFiles` | `{ [stepId]: [path] }`: what each step changed. A folder covers the files in it. Falls back to `build.steps[].files`. |
| `ciRuns` | `[{ name, step?, headSha?, status?, conclusion?, failures?: [{ check?, file }] }]`. `step` names the step a run checked (`''` = the whole build). `failures` name the files a red run failed on. The latest run of each (step, name) counts. |
| `rules` | The registry to use; defaults to `CI_SKIP_RULES`. |
| `settings` | `{ enabled?, rules?: { [ruleId]: { on? } } }`: only what the operator changed (`normSettings`). A `decide` is not a setting and is dropped. |

A CI run is read in the landing line's words (`classifyRun`, same as landing-line@1 `classifyCheckRun`): **green**
(success, neutral), **red** (failure, timed_out, action_required, startup_failure), **running**, **retry** (cancelled,
stale, no conclusion: not a result), **ignore** (a skipped job, another app's check, a run for another head).

## The rules

A rule is `{ id, title, line, decide, on, test(input) → { match, reasons[] } }` (`defineRule`). `decide` is always
`'ask'`: a person decides. Both starting rules are on.

The registry is open. A rule is added by adding a row to `CI_SKIP_RULES` (or passing `rules`); `evaluateCiSkip`, the
verdicts and the record do not change. Settings turn a rule off by id; nothing turns a rule into a decision.

### `docs-only`

Every changed file is docs. One file of any other kind ends it. `classifyFile(path)` says what a file is:

| Kind | Paths |
| --- | --- |
| `docs` | `*.md` (also `.mdx`, `.markdown`, `.txt`, `.rst`, `.adoc`) outside `.github/`; anything else under `_claude/` or a `docs/` folder that is not code or a schema (screenshots, reports, notes, the JSON beside them) |
| `workflow` | `.github/**` |
| `code` | A source, style, script or build-config file by extension or name (`package.json`, lockfiles, `Dockerfile` …), wherever it sits, also inside `_claude/` and `docs/` |
| `schema` | `*.schema.json`, a `schemas/` folder, the golden fixtures (`framework/spec/fixtures/`) |
| `asset` | `framework/assets/**` and any `assets/` folder outside the docs folders |
| `other` | Everything else. Not known to be docs, so it never skips. |

No changed files given: no match.

### `last-step-only-failure`

The build's only CI failures come from files changed by its last step, and every earlier step's checks passed. This is
PR 945: the steps before the last were green and the one red check failed on the last step's own files. All of these
must hold:

1. The build has at least two steps (a one-step build has no "last step" apart from the whole build).
2. CI has finished for this head: no run is running, cancelled or without a result.
3. At least one run is red (all green needs no skip).
4. Every earlier step has a passed check of its own, and none of its runs is red.
5. Every red run is the last step's or the whole build's, and every one of its failures names a file.
6. Every failing file is one the last step changed and no earlier step changed.

## The skip record

`normSkipRecord(rec)` → `{ id, build, pr, rule, verdict, decidedBy, at, headSha, mainSha, reasons }` (ci-skip-record@1).

| Field | |
| --- | --- |
| `id` | Given, else `ci-skip-<build>-<first 12 of headSha>`. |
| `build`, `pr` | The build id; the PR number or `null`. |
| `rule` | The rule the build matched, or `by-request` when it matched none and was asked for anyway. |
| `verdict` | `skip` (a person asked for it: the head lands without CI), `no` (refused), `ask` (qualifies, nobody asked). Anything else reads as `no`, and so does a `skip` no person signed. |
| `decidedBy` | The person who asked for (or refused) the skip; `''` while nobody has. Never a rule: `rule`, `lander`, `console-token` and the like read as `''`. |
| `at` | ISO time, from the host (the engine has no clock). |
| `headSha` | The head the request is for. A record holds for one head only: `requestAllows(rec, headSha)` is true only for a signed `skip` on exactly that full head. |
| `mainSha` | Main as it stood: where a fix-forward starts from if main goes red. |
| `reasons` | The person's own words, who asked, and what the rules said. |

A stored record may carry more than these ten fields (`state`, `decision`, `request`, `ci`, `branch`, `mergeSha`,
`landedAt`): the hosts' own, kept as written. Records from before Dec 7 2026 that a rule decided (`decidedBy: rule`) stay
in the store as history and allow nothing.

`skipRecordOf(result, { build, mainSha, at, decidedBy })` makes the record of one evaluation: `ask` or `no`, never a skip.

## Not in this engine

The engine answers two questions: does this build qualify, and does this record let this head land. The rest of the
gate is the host's and reads this contract:

- **Main must be green.** Main has to pass CI before anything else is built or merged. After a skip, nothing new builds
  or lands until main is green again.
- **Fix forward.** If main goes red after a skip, a Fable session fixes main forward from the record's `mainSha`; the
  skip is not reverted.
- **Re-pull.** Once main is patched, every open build and branch merges main before it continues building or lands.
- Taking the request (the gate plugin's route above), storing the record, and the console view.

## Ports

Reference: `framework/core/ci-skip.mjs`. **Kotlin twin: deferred gap.** No Kotlin port exists and none is planned in
this build (no new Android or Kotlin work). When one is written it must answer `framework/spec/fixtures/ci-skip.json`
field for field: `rules`, `files`, `runs`, `settings`, `cases` (`checked` and `result`), `records`, `recordsOf`,
`requests` (`record`, `allows`, `allowsAnotherHead`), `notAPerson`. This
gap is recorded here only; `PORTING.md` does not list it yet.
