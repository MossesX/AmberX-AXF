# Pipeline v1 build-out log

One line per round of the automatic pipeline build-out loop (spec `/root/axf-archive/pipeline-v1/brief.md`, state
`/root/axf-archive/pipeline-v1/state.md`, runner `loop.sh` in the same folder). Times UTC.

- 2026-12-12T08:33Z round 1: died at start (brief.md missing, Fable not available). Nothing built.
- 2026-12-12T08:35Z round 2 (Opus): rebuilt the missing brief.md from Brett's words + PIPELINE.md. Built the step brief
  template: `pipeline.step_brief` = rules, step, files it may touch, `Done means:` (step's own `checks` first, then
  `contract.json` → `stepBrief.doneMeans`). Why: Brett said "define the briefs"; the runner will hand this brief to
  whoever builds a step. Result: test.py all ok, PR #1179.
