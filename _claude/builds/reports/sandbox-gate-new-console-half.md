# Sandbox gate and splitter: the new console's half lands (Dec 27 2026, plan p-e56d69b0)

Rules version: d27-e5782169 (the framework's shipped defaults).

PR #1280 (`claude/pv1-p-b8e1af14`, head `b28cdb188`) went red for two reasons: it changed five files of the old
console's Pipeline v1 (rule 24, new console only), and the proof drill's stand-in for `gh` wrote approvals without a
creator, which the new pipeline no longer trusts. This build merges that branch and main and fixes both, with no
exception added to rule 24.

## Left out (rule 24)

`apps/console-web/plugins/pipeline-v1/` is exactly what main has. Left out: `drive.py`, `server/__init__.py`,
`server/driver.py`, `server/prci.py`, `test.py`. They are kept whole on:

- `origin/claude/pv1-p-b8e1af14` (PR #1280), the gate half: commits `4625ab56a`, `b28cdb188`
- `origin/claude/pv1-p-5e602cfa` (PR #1277), the splitter half: commits `b38a780d8`, `d79763227`, `f58ef62ca`,
  `ce4b3b096`, `a8a7305a5`

Neither branch nor PR is deleted or closed. That half lands in a plan of its own once Brett lets it past rule 24.

**Until then, builds the old console's Pipeline v1 runs still land on green tests, without Brett's approval**, unless
main's ruleset is on (Brett's switch / the token's Administration permission). Only the new console's pipeline waits
at the sandbox gate. The docs now say so (`deploy/sandbox-gate.mjs` header and its "main not protected" line,
`apps/devconsole/plugins/pipeline/README.md`).

## Fixed

- `deploy/devconsole-prove.drill.mjs`: the `gh` stand-in names the writer of the approval status
  (`creator.login`, `github-actions[bot]` by default, as GitHub does). New case: an approval written by
  `amberx-server-token` leaves the build parked and nothing merged; then the real one lands it. The pipeline's code
  is unchanged.
- `apps/devconsole/plugins/pipeline/test.py`: while the old Pipeline v1 has no gate code, the old-vs-new gate
  comparison prints one line naming rule 24 and is skipped; it runs again by itself once the old copy has the code.
  Every other gate check stays.

## Tests

- `node framework/core/rules-checks.mjs run rule-new-console-only`: kept
- `node framework/core/rules-checks.test.mjs`: 101 passed
- `node deploy/devconsole-prove.test.mjs`: 55 passed, 0 failed
- `python3 apps/devconsole/plugins/pipeline/test.py`: 215 passed, 0 failed
- `node deploy/sandbox-gate.test.mjs`: 142 passed, 0 failed
- `node framework/cli/framework-rules.mjs check`: 18 rule checks passed
- the devconsole / desktop / deploy plugin checks from `ci-scope.mjs tests` (see the PR)
