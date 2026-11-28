# CI skip gate (ci-skip@1)

Brett, Nov 28 2026: a gate "that decides when a build may merge without CI. Starting rules: docs-only changes, and a
build whose only CI failure is on its last step (like PR 945). If main goes red after a skip, fix forward with a Fable
session. Skips are decided case by case for now; rules can grow later."

CI stays the rule. The gate names the few cases where a build may land without it, says why, and by default asks a
person before anything lands. It never says a build is safe: a rule only says "this build qualifies".

| Part | File |
| --- | --- |
| Engine (pure, no I/O): `CI_SKIP_RULES`, `evaluateCiSkip`, `normSkipRecord` | `framework/core/ci-skip.mjs` |
| Conformance + golden fixture | `framework/spec/check-ci-skip.mjs`, `framework/spec/fixtures/ci-skip.json` |

`node framework/spec/check-ci-skip.mjs` checks the engine against the fixture and the rules below;
`node framework/spec/check-ci-skip.mjs --write` regenerates the fixture from the engine.

## The decision

`evaluateCiSkip({ build, changedFiles, stepFiles, ciRuns, rules, settings })` → `{ verdict, rule, reasons[] }`

| verdict | Means | `rule` | `reasons` |
| --- | --- | --- | --- |
| `skip` | A matching rule decides by itself (`decide: 'auto'`): the build may land without CI. | the rule | why it matched |
| `ask` | A rule matches and a person decides (`decide: 'ask'`). Nothing lands until they answer. | the rule | why it matched |
| `no` | No rule matched, the gate is off, or the input could not be judged. CI decides, as always. | `''` | why each rule did not match, as `<rule>: <reason>` |

1. The gate off (`settings.enabled: false`): `no`.
2. Every rule that is on is tried, in registry order (`checkRules` returns the row per rule:
   `{ rule, on, decide, match, reasons[] }`).
3. A matching `auto` rule wins over a matching `ask` rule; otherwise the first match in order decides.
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
| `settings` | `{ enabled?, rules?: { [ruleId]: { on?, decide? } } }`: only what the operator changed (`normSettings`). |

A CI run is read in the landing line's words (`classifyRun`, same as landing-line@1 `classifyCheckRun`): **green**
(success, neutral), **red** (failure, timed_out, action_required, startup_failure), **running**, **retry** (cancelled,
stale, no conclusion: not a result), **ignore** (a skipped job, another app's check, a run for another head).

## The rules

A rule is `{ id, title, line, decide, on, test(input) → { match, reasons[] } }` (`defineRule`). `decide` is `'ask'` or
`'auto'` and defaults to `'ask'`: skips are decided case by case for now. Both starting rules ask.

The registry is open. A rule is added by adding a row to `CI_SKIP_RULES` (or passing `rules`); `evaluateCiSkip`, the
verdicts and the record do not change. Settings turn a rule off or move it between `ask` and `auto` by id.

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
| `rule` | The rule that matched. |
| `verdict` | `skip` (landed without CI), `no` (refused), `ask` (still open). Anything else reads as `no`. |
| `decidedBy` | `rule` for an `auto` rule, else the person's name; `''` while it is open. |
| `at` | ISO time, from the host (the engine has no clock). |
| `headSha` | The head the decision is for. A record holds for one head only: `recordAllows(rec, headSha)` is true only for a `skip` on exactly that head. |
| `mainSha` | Main as it stood: where a fix-forward starts from if main goes red. |
| `reasons` | The rule's reasons, as shown when it was decided. |

`skipRecordOf(result, { build, mainSha, at, decidedBy })` makes the record of one evaluation.

## Not in this engine

The engine answers one question: may this build land without CI. The rest of the gate is the host's (later steps of
build `ci-skip-gate`) and reads this contract:

- **Main must be green.** Main has to pass CI before anything else is built or merged. After a skip, nothing new builds
  or lands until main is green again.
- **Fix forward.** If main goes red after a skip, a Fable session fixes main forward from the record's `mainSha`; the
  skip is not reverted.
- **Re-pull.** Once main is patched, every open build and branch merges main before it continues building or lands.
- Asking, storing the answer and the record, and the console view.

## Ports

Reference: `framework/core/ci-skip.mjs`. **Kotlin twin: deferred gap.** No Kotlin port exists and none is planned in
this build (no new Android or Kotlin work). When one is written it must answer `framework/spec/fixtures/ci-skip.json`
field for field: `rules`, `files`, `runs`, `settings`, `cases` (`checked` and `result`), `records`, `recordsOf`. This
gap is recorded here only; `PORTING.md` does not list it yet.
