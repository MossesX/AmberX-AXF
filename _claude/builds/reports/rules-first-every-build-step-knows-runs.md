# Rules first: every build step knows and runs the repo's checks before it finishes: build report

Build `rules-first-every-build-step-knows-runs` (Pipeline 2.0), 15 steps. Report written by step s1 on Dec 6 2026,
from a scratch merge of all fourteen other step branches (s2 to s15) as pushed at 6:35 AM UTC. The merge is clean:
no conflicts between the steps.

Brett, Dec 5 2026: "It should go without saying that you want to know the rules before you do the build."

## What was built

X Gallery (B-0006) went red at the very end over two rule slips: the console plugin's page sat in the plugin's top
folder, where the plugin checks never read, and a generated settings default was not committed. Nothing told the
step and nothing checked it until the one CI run after all 22 steps. This build closes that gap in four parts.

1. **One rules list, made from the checks.** Every check script CI runs carries an `axf-check@1` header: its id, the
   exact CI command, the paths it applies to, its rules in plain words and the generators whose output a step
   commits. `_claude/rules/CHECK-RULES.md` is rendered from those headers, and `check-rules.mjs --check` fails in CI
   when the committed list differs from the headers.
2. **A pre-flight.** `node framework/cli/preflight.mjs run --build <id> --step <sN>` reads the step's changed files,
   picks the checks and generators by path, runs the same commands CI runs and records the result on the step
   (`preflight@1`).
3. **The dispatcher gate.** A step is ticked only on a green pre-flight recorded for its branch's current head.
   Refusals read `no green pre-flight`, `pre-flight is stale` or `pre-flight red: <check ids>`.
4. **The X Gallery test.** A sandbox step with the same slip is caught before it finishes (below).

| Step | What | Where |
|---|---|---|
| s1 | The `check-rules@1` contract and engine, its checks, the sandbox test, the rendered rules list, this report | `framework/core/check-rules.mjs`, `framework/schemas/check-rules.json`, `framework/spec/check-check-rules.mjs`, `framework/spec/check-preflight-sandbox.mjs`, `_claude/rules/CHECK-RULES.md` |
| s2, s3 | Headers on `framework/cli/check-*.mjs` | `framework/cli/` |
| s4, s5 | Headers on `framework/spec/check-*` | `framework/spec/` |
| s6 | Headers on the CI commands not named `check-*` (tracker, plugin lifecycle, shared assets, project, axf, glossary catalog, theme swap) | `framework/cli/`, `apps/console-web/` |
| s7 | The rules-list CLI: `list`, `for <path>…`, `render`, `--check` | `framework/cli/check-rules.mjs` |
| s8 | The `preflight@1` record on a step of the builds store | `framework/core/preflight-record.mjs`, builds store |
| s9 | The pre-flight runner and its plan | `framework/cli/preflight.mjs`, `framework/core/preflight.mjs` |
| s10 | build-rules@1: the generated `ci-conventions` group and the `preflight` session rule; the brief starts with the rules for the step's files | `framework/core/build-rules.mjs`, gate plugin |
| s11 | The dispatcher gate on every path that ticks a step | build orchestrator plugin |
| s12 | API routes for the rules list and the pre-flight | build orchestrator plugin, `server/` |
| s13 | Console: the pre-flight result on a step's expanded row | build orchestrator plugin, `web/` |
| s14 | Console: the CI conventions section of the Build rules screen | gate plugin, `web/` |
| s15 | CI and launcher wiring | `.github/workflows/android.yml`, `framework/cli/ci-scope.mjs`, `deploy/claude-headless.sh` |

## The contract (s1)

`framework/core/check-rules.mjs` reads files and nothing else: no writes, no spawns, no clock.

| Export | What it answers |
|---|---|
| `parseHeader(source)` | The first header of a script, or null. Throws when a header is there but wrong |
| `parseHeaders(source)` | Every header of a script with its line, and every error. Never throws |
| `ciCommands(text, exists)` | The `node <script>` and `npx -y tsx <script>` commands of a workflow file, repo-relative |
| `collect(repoRoot)` | The list: `checks`, `generators`, `missing`, `unlisted`, `problems`, `notes` |
| `selectFor(paths, list)` | The checks, generators and rules a change to those paths must pass |
| `renderRules(list, { paths })` | The rules list as markdown: all of it, or only what the paths need |
| `matches(globs, path)` | Glob match: `**`, `*`, `?`, `{a,b}`, a leading `!` to take paths out |

Decisions taken in this step:

- **The header is read as JSON, not as a comment.** A glob such as `plugins/*/web/**` holds the two characters that
  end a block comment, so the example header in the plan would have broken every script it was pasted into. The
  parser finds the end of the JSON by its braces and strings, so the steps could escape the pair inside the JSON
  (`*\/` or a unicode escape) or use a `//` line comment. All 203 headers written by s2 to s6 read without a problem.
- **A header counts only in the leading comments**, before any code. A sample header in a test string is not a header.
- **Two headers with one id both keep working.** The second is listed as `<id>.<folder>` and noted. It happened
  once: `framework/spec/check-chrome-settings.mts` is listed as `chrome-settings.spec`.
- **A broken header is a problem, never a silent gap.** `check-check-rules.mjs` fails on any problem.
- **The baseline only shrinks.** `framework/spec/check-rules-baseline.json` lists the check scripts CI runs that have
  no header yet. Any other check script in CI without a header fails `check-check-rules.mjs`.
- **A step that changed nothing has nothing to pass.** `selectFor([])` picks no checks.

The step's own text in the builds store was cut off mid-sentence in both bullets. The contract above was completed
from what the other fourteen steps import and call (`collect`, `selectFor`, `renderRules`), then checked against
their code once they pushed.

## Checks run

All on the scratch merge of the fifteen step branches.

| Check | Result |
|---|---|
| `node framework/spec/check-check-rules.mjs` | pass, 349 of 349. 203 checks with a header, 51 generators, 2 check scripts without a header (both in the baseline) |
| `node framework/cli/check-rules.mjs --check` | pass: `_claude/rules/CHECK-RULES.md` matches the headers |
| `node framework/spec/check-preflight.mjs` | pass, 21 checks |
| `node framework/spec/check-preflight-sandbox.mjs --strict` | pass, 24 of 24 (below) |
| `check-ci-scope`, `check-build-rules`, `check-builds-store`, `check-gate-rules`, `check-headless-context`, `check-json-data-writes`, `check-tracking-files` | pass |
| `npx -y tsx framework/spec/check-settings-open.mts` | fails in the scratch clone only: it reads `apps/console-web/src/control/inventory.json`, which is not in a fresh clone. Not touched by this build |

Not run: the console build, the type-check and the component tests of s13 and s14, and Playwright. They need
`npm ci` and a heavy slot; the CI run on the lander's branch covers them.

## The X Gallery test

`node framework/spec/check-preflight-sandbox.mjs` makes a throwaway copy of the repo in a temp dir, with its own git
and a scratch builds store. Nothing in the real checkout or the real store is written.

1. A sandbox build with one building step adds a console plugin made from the template, with the slip planted: the
   page in `apps/console-web/plugins/preflight-sandbox/page.tsx` instead of `web/`, and no
   `assets/settings/default-preflight-sandbox.json`.
2. The rules picked for those paths already say a plugin page lives under `web/`, and name the generator.
3. Before any pre-flight the orchestrator refuses `act step preflight-sandbox s1 done`.
4. The pre-flight exits non-zero. It names `plugin-pages` with the plugin ("adds a page but no page head anywhere in
   web/", DESIGN-LANGUAGE §12) and the settings default with its generator. The record is red, for the branch's head.
5. The orchestrator refuses the tick again; the step stays building.
6. The page moves to `web/page.tsx`, `node framework/cli/settings-iface.mjs defaults --write` runs, both are
   committed. The old red record does not carry over. The pre-flight is green and recorded for the new head.
7. One more commit makes the record stale and the tick is refused. The pre-flight runs again, green, and the step is
   ticked.

Two things differ from the plan's wording, both because of what the real code does:

- **"The design-language check" is `plugin-pages`.** It is the DESIGN-LANGUAGE §12 check for plugin pages. The id
  `design-language` belongs to the theme and asset limits check, which a plugin change does not pick. The second
  check that was red on X Gallery was `page-toolbars`; it is not planted here because it needs `tsx` from the
  network and a toolbar asset wired through the console.
- **The missing default shows as generator output left uncommitted**, not as a failed `settings-iface` check. The
  runner runs generators first, so the default exists by the time the check runs. The record names the file under
  `generators[].dirty`, and the test accepts either form.

In the copy only three checks keep their header: `plugin-pages`, `settings-iface` and `plugin-settings`. The other
plugin checks need Playwright, a console build or the network (`console-reach`, `theme-swap` and `plugin-lifecycle`
were red in a bare clone for those reasons), and the test has to answer the same on any machine. Everything else is
the real thing: the real headers, the real commands, the real generator, the real store code and orchestrator.

While the pre-flight parts are not in the tree the test says so and exits 0; `--strict` makes that a failure.

## Known gaps

1. **Two check scripts have no header**: `framework/spec/check-builds-store.mjs` (left to s8, which did not add one)
   and `framework/cli/check-rules.mjs` (the rules-list CLI, which s15 put in CI). Both are in the baseline so CI is
   green. Without the baseline entry for the CLI, `check-check-rules.mjs` was red on the merge; that was found and
   fixed in this step. Add the two headers, then run `node framework/spec/check-check-rules.mjs --write`.
2. **The sandbox test is not in the CI workflow.** s15 wires `check-check-rules.mjs`, `check-preflight.mjs` and
   `check-rules.mjs --check`. The sandbox test carries a header, so the pre-flight picks it when the runner, the
   record, the engine or the two checks change. It takes about 10 seconds. Add it to the sweep job if it should run
   on every build.
3. **`CHECK-RULES.md` is rendered from the fifteen branches as pushed.** If a header changes before the lander
   merges, `check-rules.mjs --check` goes red until `node framework/cli/check-rules.mjs render` is run and committed.
4. **A red pre-flight leaves the generator's output in the working tree.** That is the fix half done, and the
   message says to commit it, but a step should look at what was written before it commits.
5. **17 headers are on scripts CI does not run** (the sandbox test, and 16 others, for example `check-pipeline-status.mjs`, `check-land-resolve.mjs`,
   `check-navstyle.mts`). The pre-flight runs them when their paths change, so a step can now go red on a check CI
   never ran. `collect()` marks them `inCi: false`. Either add them to CI or drop their headers.
6. **86 other scripts CI runs have no header** (plugin and deploy tests, builders). They are listed as `unlisted`
   and not held to the contract: a step is not told about them and the pre-flight does not run them.
7. **One id clash is settled by renaming**: `chrome-settings` is used by `framework/cli/chrome-settings.mjs` and by
   `framework/spec/check-chrome-settings.mts`. The second is listed as `chrome-settings.spec`. Give it its own id.
8. **`check-rules.mjs` is build tooling and has no Kotlin twin.** It is not listed in `framework/spec/PORTING.md`,
   which is outside this step's files.
9. **The gate was not live while this build ran.** These fifteen steps finished under the old rule. The first build
   dispatched after this lands is the first one held to its pre-flight.
