# GATE — gate-rules@1, the `gate.*` and `lander.*` tools

Status: contract since Nov 15 2026 (build `gate-rules-plugin-in-the-console`, Fable phase; Brett: "Where is the gate and
rules plugin, open it on my screen"). Reference engine: `framework/core/gate-rules.mjs` (pure; `defaultRuleSet`,
`migrate`, `joinDefaults`, `evaluate`, `landerStateFrom`, `normCiSkip`, `postMergeSmokeFrom`, validators). Registry: `framework/schemas/gate-rules.json`; JSON Schemas:
`schemas/json/gate-rule.schema.json`, `gate-rule-set.schema.json`, `lander-state.schema.json`. Fixture:
`framework/spec/fixtures/gate-rules.json` (`spec/check-gate-rules.mjs`). Design note and the map of today's settings:
`_claude/builds/reports/gate-rules-plugin-in-the-console.md`. Kotlin twin deferred (PORTING.md).

## Who runs what

| Side | Now (console phase of this build) | Later (`move-build-orchestrator-to-axhub`, re-planned) |
| --- | --- | --- |
| **Console** (`apps/console-web/plugins/gate/`) | Runs every tool below. Rules live in the plugin's `lifecycle.dataDir` and are mirrored into the push banner's `config.json` keys the cron lander reads (`landWaitUi`, `queueMode`, `autoLander.*`), so one switch in the Rules tab is the switch the lander obeys. The lander tools call the push banner's `auto-lander@1` / land commands through capability services (never a direct merge). | Keeps the screens (Rules, Auto-lander, History tabs) and its REST, CLI, MCP and voice surface. Its two adapters (`gate-store.mjs`, `lander.mjs`) call `axf-molly` over the internal Docker network instead of the local files. Nothing else changes. | <!-- axf-plugin:gate -->
| **axf-molly** (private container, no public port) | Nothing yet. | Owns the rule set and `lander-state@1`, evaluates `gate.check_pr`, runs the lander and the merge queue, writes `gate.history`. Each rule's `owner` field says when it moved; a rule is never evaluated by both sides. |
| **axHub** | Routes: exposes the tools to Claude sessions with its veto / confirm policy and the caller's credentials, and forwards each call to the side that owns it (the console today, molly later). Never evaluates a rule, never lands anything, has no gate screen. | Same. |

Every write carries `by` and `reason: { title, description }` (axHub's rule for calls that change something) and is
appended to History (`gate.history`). The policy column is the one CONTROL.md uses: `read` runs at once; `write` is a
confirm call on axHub (Brett's one tap, or his standing pass); `confirm` means the tool refuses without a confirm token
(two-step, like a delete).

## gate.*  — the rules and the verdicts

| Tool | Policy | Input | Output |
| --- | --- | --- | --- |
| `gate.rules_list` | read | `{ kind?, enabled?, owner? }` | `gate-rule-set@1` (filtered `rules`, `rev`, `at`, `migratedFrom`) |
| `gate.rules_get` | read | `{ id }` | `gate-rule@1` + `{ default: gate-rule@1 }` (what Reset would give) |
| `gate.rules_set` | write | `{ id, enabled?, severity?, settings?, owner?, by, reason }` (partial; `kind` and `id` never change) | `{ ok, rule: gate-rule@1, before: gate-rule@1, rev }` |
| `gate.rules_toggle` | write | `{ id, enabled: boolean, by, reason }` | `{ ok, rule, rev }` (a shorthand for `rules_set` with only `enabled`) |
| `gate.rules_reset` | confirm | `{ id?, by, reason, confirm? }` — one rule, or the whole set without `id` | first call `{ confirm: token, affects: [ids] }`; second `{ ok, rules: gate-rule-set@1, rev }` |
| `gate.check_pr` | read | `{ pr }` or `{ snapshot: pr-snapshot@1 }` or `{ branch }` | `gate-verdict@1`: `pass`, `held`, `blockedBy`, `agent`, `holds`, `results[]` (`id`, `kind`, `severity`, `verdict`, `reason`), `reasons[]`, `warnings[]`, and when they apply `fixedBy`, `outcome`, `fixMergeFailure` |
| `gate.history` | read | `{ kind?: rule \| lander, since?, pr?, rule?, limit? }` | `{ items: [gate-history@1] }`, newest first |

`gate-history@1` (append-only JSONL in the plugin's `dataDir`): `{ at, by, kind: rule \| lander, action, id?, pr?,
before?, after?, reason }`. `gate.check_pr` with a PR number builds the snapshot from what the lander knows (PR checks,
UI Review hold through `ui-review@1`, conflicts, hand holds) and never changes anything; it is what the Rules tab's
"Check a PR" and the voice line "can 705 land?" call.

Rule ids are fixed by the default set (`merge-queue-only`, `ci-green`, `tests`, `theme`, `controls`, `toolbars`,
`ui-review`, `clash`, `auto-lander`, `post-merge-smoke`); `custom` rules may be added later through `rules_set` with a new id (same schema),
never through the UI alone. A saved set that predates a default rule gains it on read (`joinDefaults`), so a new server
rule reaches every store without a reset.

`auto-lander` (Nov 16 2026, Brett: "Make the server do it automatically without the console") is the server's policy,
not a gate check: severity `info`, always `pass`. Its `settings` are `auto-lander-policy@1` (`maxAttempts`, `backoff`,
`attemptTimeoutMin`, `mergeMain`, `fixSessions`, `land`, `escalateTo`) and its `enabled` is the lander's own switch; the
VPS runner reads it through `auto-lander.policyFromRules` and obeys it with or without the console. Contract:
`framework/spec/AUTO-LANDER.md`.

## ciSkip — when a build may land without CI

Build `ci-skip-gate` (Nov 28 2026, Brett: "a gate/rule that decides when a build may merge without CI"). The rule set
document (`gate-rule-set@1`) carries one `ciSkip` section next to `rules`. It is a section, not a `gate-rule@1`: it does
not judge a PR snapshot, it says when the `ci-green` rule may be waived and what holds main afterwards.

```json
"ciSkip": {
  "enabled": true,
  "rules": { "docs-only": { "decide": "ask" }, "last-step-only-failure": { "decide": "ask" } },
  "holdMainUntilGreen": true,
  "fixForwardModel": "Fable",
  "repullAfterPatch": true
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` = no build ever lands without CI, whatever the rules below say. |
| `rules.docs-only` | `{ decide: "ask" }` | The change touches documents only. |
| `rules.last-step-only-failure` | `{ decide: "ask" }` | The build's only CI failure is on its last step (the case of PR 945). |
| `rules.<id>.decide` | `ask` | `ask` = decided case by case, Brett answers; `auto` = the gate decides by itself when the rule matches. Skips are decided case by case for now, so both start on `ask`. |
| `holdMainUntilGreen` | `true` | Main has to pass CI before anything else is built or merged: after a skip nothing new builds or lands until main is green again. |
| `fixForwardModel` | `Fable` | Main red after a skip is fixed forward by a session on this model (`Fable` or `Opus`). |
| `repullAfterPatch` | `true` | Once main is patched, every open build and branch merges main before it continues building or lands. |

Rules can grow: `rules` may carry more entries (id matching `idPattern`, each with `decide`), and an entry or the section
may carry keys this engine does not know yet; normalisation keeps them. The registry lists `ciSkipDecide`,
`ciSkipModels` and `ciSkipRules`.

Migration (`joinDefaults`, run by the store on every read): a set saved before the section existed gains the defaults,
and a section saved with only some of its keys gains the rest. Nothing is lost: rules, settings, `rev`, `migratedFrom`
and every `ciSkip` value already stored stay as saved. The answer names what was added in `joinedSections: ["ciSkip"]`
(next to `joinedDefaults` for appended rule ids); both are absent when nothing was missing. A bad value normalises to the
safe side (`ask`, hold main, `Fable`, re-pull) and `ruleSetErrors` / `ciSkipErrors` name every bad field. `migrate`
(from the push banner's `config.json`) answers the default section: `config.json` never carried a CI skip setting.

This contract is the settings only. The decision (does this build match a rule) and the hold on main are their own
engines, `framework/core/ci-skip.mjs` and `framework/core/main-hold.mjs`, which read this section.

## fixed-by-pr — red CI is fixed by its own PR

Build `lander-ci-fail-fix-goes-out-own-pr` (Nov 30 2026, Brett: "a fix session makes the fix as its own small PR (its
own branch off main, only the fix), runs CI once on that, and merges it by itself. Then the original build lands on
top without another full rerun of the failing cycle."). The flow, its states (`ci-red`, `fix-pending`, `fix-open`,
`fix-landed`, `landing-on-fix`) and their transitions are in `LANDING-LINE.md`. What the gate adds:

Since Dec 2 2026 (build `lander-merge-the-original-right`, Brett: "when a build's CI fix PR merges green, merge the
original PR right away. No second CI run on it", the night PR 1064 sat waiting for a run after fix PR 1068 had
landed) the word means: **the original merges right after its green fix PR, as it stands, with no CI run on it.**

- A fifth verdict word, `fixed-by-pr`, on the `ci-green` rule (and on the check rules `tests`, `theme`, `controls`,
  `toolbars`). It counts as a pass.
- **Right after the fix** (`fixedBy.afterFix: true`): it is given when the PR snapshot carries `fixedBy: { pr, sha,
  head, afterFix, checks }`, the fix PR is merged (`sha` set) and `head` is the snapshot's head (the head the merge is
  pinned to). Nothing else is read: not the snapshot's `ci`, not its `failing` list, not `results`. The fix PR's own
  green run is the evidence, and the smoke test on main follows the merge (`post-merge-smoke` below). A head that moved
  since the fix merged is a `hold`. The lander sets `afterFix` only for a fix that merged green (never a CI skip) and
  only when nothing but the fix landed on main in between, or what did land does not clash (`merge-after-fix@1`,
  `deploy/lander/merge-after-fix.mjs`).
- **After a clash** (`afterFix` false or absent, the meaning before Dec 2): something else landed on main in between
  and it clashed, so the lander merged main (with the fix) into the original. `head` is that merged head, and every
  check named in `checks` (the ones that were red) must be green on it: one red again is a `fail` (the next fix PR is
  opened), one not reported is a `hold`. Checks outside `checks` are not read.
- Without `fixedBy`, or with a fix that is not merged, a red `ci-green` stays `fail`. There is no verdict that lets a
  red build through without a landed fix: `fixed-by-pr` is not a skip, and the `ciSkip` section above is a separate
  decision that is never taken for a build with a fix PR open.
- The rule of PR 1042 (no CI re-run on a real failure) reads the same record: a run on a red build's branch is allowed
  only on the head `fixedBy.head` names. An infra error with no test output is still re-dispatched once per head.

`lander-state@1.waiting[].state` may say `fix-pending`, `fix-open`, `fix-landed` or `landing-on-fix` (next to
`waiting`, `held`, `checking` …; `landing-on-fix` is the after-a-clash way), and `waiting[].fixPrs` carries the chain (`{ build, pr, branch, attempt, state, at
}`). `gate-verdict@1.fixedBy` names the fix PR when the verdict is `fixed-by-pr` (`{ pr, sha, checks }`, plus
`afterFix: true` when it merged right after the fix).

## post-merge-smoke — the smoke test on main after that merge, and `fix-merge-failed`

Brett, Dec 2 2026: "Right after that merge, run a quick smoke test on main on the VPS. If it fails: revert the merge on
main, give the build a new status 'fix-merge-failed', hand it to a Fable fix, and push a phone alert saying what broke
and what was done. If it passes, carry on to install as usual."

`post-merge-smoke` is a rule of the default set (`gate-rule@1`, kind `custom`, severity `block`), and the one gate step
that runs **after** a merge: it never holds a PR before it lands, it takes a merge back. It applies only to a merge
right after a fix (`fixed-by-pr` with `afterFix`). The runner is `deploy/lander/post-merge-smoke.mjs`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` (the rule's own switch) | `true` | Off = the merge right after the fix is trusted as it is: no smoke test, no revert. `gate.rules_toggle post-merge-smoke`. |
| `settings.timeoutMin` | `15` | Minutes the whole smoke test may take, every check included (a whole number, 1 to 30). Running out counts as a fail. |
| `settings.checks` | `lander`, `pipeline`, `account-switch`, `console-health` | What it runs, by name: the lander, pipeline and account-switch tests, and the console health read. |

`postMergeSmokeFrom(ruleSet)` answers `{ enabled, timeoutMin, timeoutMs, checks }` for the lander. A set without the
rule answers the defaults; a timeout outside 1 to 30 falls back to 15 and an unknown check name is dropped (none left =
all four), so a bad setting never switches the smoke test off: only the rule's switch does. A set saved before the rule
existed gains it, switched on, on read (`joinDefaults`).

Verdicts, from the snapshot's `smoke: null | { state, mergeSha, revertSha, failed, fixBuild }`:

| `smoke` | Verdict | Says |
| --- | --- | --- |
| absent | `pass` | Nothing to hold before the merge: the smoke test runs right after it. |
| `state: running` | `hold` | The smoke test is running on main. |
| `state: passed` | `pass` | The build carries on to install as usual. |
| `state: failed` | `fail`, `agent: true`, `outcome: fix-merge-failed` | Which checks failed (`failed`), that the merge is reverted on main (`revertSha`) and which Fable fix build has it (`fixBuild`). |

**The outcome `fix-merge-failed`** (registry `outcomes`): when the enabled rule fails, `gate-verdict@1` carries
`outcome: "fix-merge-failed"` and `fixMergeFailure: { mergeSha, revertSha, failed, fixBuild }`; both are absent on
every other verdict. It is the build status of the same name (`builds@1`, `fixMergeFailure` on the build) seen from the
gate. Unlike a red main after a CI skip, which is fixed forward, this merge is reverted: main goes back to what the
green fix PR left.

`lander-state@1` for it: `waiting[].state` may say `merged-after-fix`, `smoke-running` or `fix-merge-failed`, a waiting
PR in `fix-merge-failed` carries `fixMergeFailure: { at, mergeSha, revertSha, failed, fixBuild }` and names the rule
`post-merge-smoke`; a run (`auto-lander-run@1`) may end `result: reverted` with `reason: fix-merge-failed`, or wait
with `reason: smoke-running`.

## Only the lander merges — the rule's switch and Brett's one-merge override (`gate-direct-merge@1`)

Dec 7 2026, rule 7 of the watchdog rule support builds: an on/off switch for "Only the lander merges", and "an override
for one merge through the API, only on Brett's own order; no session, agent or the VPS decides on its own to merge
outside the lander."

- **The switch** is the `merge-queue-only` rule's own `enabled`, on its row in Builds → VPS Configuration → Rules (and
  `POST rules/merge-queue-only/toggle`, `axf gate rules off merge-queue-only`). It stays as set until it is set again;
  every flip is in History. Off, `evaluate` skips the rule: a direct merge is no longer refused by the gate.
- **The override** is one merge of one PR pinned to one head, outside the lander, on Brett's own order:

| Route | Policy | Input | Output |
| --- | --- | --- | --- |
| `GET direct-merge [?pr]` | read | `{}` | `{ records: [gate-direct-merge@1], rule: { id, enabled }, canOrder }`, newest first |
| `POST direct-merge` | **personOnly** | `{ pr, head (full 40-char sha), why }` | `{ ok, record, rule }`; 403 `{ personOnly: true }` for anything but Brett's own signed-in console |

  The person check is the CI skip decision's (`server/ci_skip.py` `person`): the console token, sessions, agents, MCP,
  the CLI, voice and the VPS are refused, and `by` is always the signed-in name, never the body's. There is no `axf gate`
  word and no gate op for it. `direct-merge.mjs` reads the PR on GitHub and refuses a draft, a fork, a closed or merged
  PR, another base than main and a head that moved since the order (`directMergeCheck`); then it merges through the
  lander's GitHub client with `sha` pinned to the head. The record (`ordered` → `merged` with the merge sha, or `failed`
  with GitHub's words, e.g. a branch protection refusal) is kept in the plugin's `direct-merges.json`, and History gets a
  `lander` entry with action `direct-merge`, who and why.
- **In the verdict**: a snapshot may carry `override` (gate-direct-merge@1). `merge-queue-only` passes a direct merge
  only when the override names the same PR and the same head and is not `failed` (`overrideCovers`); `check_pr` attaches
  the newest record for the PR by itself. Anything else stays "only the lander merges: a direct merge is refused."

## lander.*  — the auto-lander

| Tool | Policy | Input | Output |
| --- | --- | --- | --- |
| `lander.status` | read | `{}` | `lander-state@1` without `waiting` and `lastRuns` bodies: `status`, `enabled`, `paused`, `pause`, `mode`, `landing`, counts `{ waiting, runs }`, `landedRecently` |
| `lander.waiting` | read | `{ rule?, state? }` | `{ items: lander-state@1.waiting }` (each: `position`, `pr`, `title`, `build`, `state`, `rule`, `reason`, `since`) |
| `lander.runs` | read | `{ limit?: ≤ 200, result? }` | `{ items: [auto-lander-run@1] }`, newest first |
| `lander.land_now` | confirm | `{ pr, by, reason, confirm? }` | first call `{ confirm: token, pr, title }`; second `{ ok, pr, position: 0, via: merge-queue }` — puts the PR at the head of the line (`land.mjs queue move <pr> 0` / `lander land-now`); it still passes every rule, never a direct merge |
| `lander.pause` | write | `{ why, by, reason }` | `lander-state@1` with `paused: true`, `pause: { why, by, at }`; the entry in flight finishes, nothing new starts |
| `lander.resume` | write | `{ by, reason }` | `lander-state@1` with `paused: false` |

`lander.status` says `off` when the lander's own switch (`autoLander.enabled`, the one switch from build
`auto-lander-controls-in-the-gate-plugin`) is off; `paused` is the gate plugin's softer hold that leaves the switch alone.
Both are written to History.

## One surface, four transports (all the same calls)

| Transport | Where | Names |
| --- | --- | --- |
| Deep link | console-control addresses `view:gate`, `tab:gate.tabs=rules \| auto-lander \| history`, `row:<rule>` / `row:<pr>`, `setting:gate.<key>`; `console_show` / `console_open` take them | `console_open view:gate` |
| REST | `/api/plugins/gate/…` on the console server | `GET rules`, `GET rules/<id>`, `PUT rules/<id>`, `POST rules/<id>/toggle`, `POST rules/reset`, `GET check?pr=`, `GET history`, `GET lander`, `GET lander/waiting`, `GET lander/runs`, `POST lander/land-now`, `POST lander/pause`, `POST lander/resume` | <!-- axf-plugin:gate -->
| MCP | the console MCP server through `plugin-commands@1` (and through axHub) | `gate_rules_list`, `gate_rules_get`, `gate_rules_set`, `gate_rules_toggle`, `gate_rules_reset`, `gate_check_pr`, `gate_history`, `lander_status`, `lander_waiting`, `lander_runs`, `lander_land_now`, `lander_pause`, `lander_resume` (the dotted names above with `_`) |
| CLI | `axf gate …` (plugin.json `cli: { "gate": "gate.mjs" }`) | `axf gate rules list \| get <id> \| set <id> <field> <value> \| on <id> \| off <id> \| reset [id]`, `axf gate check <pr>`, `axf gate history [--kind …] [--since …] [--pr …]`, `axf gate lander status \| waiting \| runs \| land-now <pr> \| pause --why … \| resume` |
| Voice (AmberX) | console actions `gate.open`, `gate.rule`, `lander.land-now`, `lander.pause`, `lander.resume` | "open the gate", "turn off the UI Review rule", "can 705 land", "what's holding 705", "pause the lander", "resume the lander", "land 705 now" (confirms first) |

Every transport answers with the same record (`gate-rule-set@1`, `gate-rule@1`, `gate-verdict@1`, `lander-state@1`),
so the CLI-vs-MCP parity test (same inputs → same outputs) is the conformance check for the transports; the engine's own
conformance is `check-gate-rules.mjs`.

## Related contracts

- `auto-lander@1` (push banner, build #705): the lander's switch, mode, run record and landing line; `lander.*` here is
  the gate plugin's view on it and calls it, never a second copy of the state.
- `landing-line@1` (`framework/core/landing-line.mjs`): the one-at-a-time lander that replaces the merge queue's stacks
  and batches. `lander-state@1.source` says which one a state came from; `waiting` and `landing` keep their shape.
- `ui-review@1`: the UI Review hold the `ui-review` rule reads.

## The UI Review hold (Dec 7 2026)

Brett: an on/off switch for the UI Review rule, on its row in VPS Configuration → Rules. **On:** a PR with UI waits
for his approval in UI Review. **Off:** it lands without waiting. **Either way** every UI change reaches his phone: the
UI Review plugin raises its `ui-review.ready` alert on every submit (`notify.py`, its own switch `notify.uiReview`),
whatever this rule says.

The Pipeline 2.0 lander reads the switch (`deploy/lander/ui-hold.mjs`): after CI and the build rules pass on a head and
before the merge, it reads the `ui-review` rule from `rules.json` (no file or no rule = on, the default `holdOn`) and
asks the console's UI Review state route (`GET /state` of the plugin that provides `ui-review@1`) for the PR, its
branch and every step branch. The worst state
counts; one that cannot be read is `unknown`. A state the rule's `holdOn` names holds: the build keeps its place, is
not failed, starts no fix session, records `landing.uiHold { pr, state, why, at }` once per state, and lands on the
first pass after the approval or after the switch goes off. A fix build is never held. `AXF_LANDER_UI_HOLD=off` turns
the hold off on the lander's side.
- `control@1` (CONTROL.md): the policy words (read / write / confirm) and the console deep-link grammar used above.
