# Model triage settings (`model-triage-settings`)

Rule 36: the model triage gate's automatic / manual setting and its config screen. Builds → Model triage
(`view:model-triage-settings`); Settings → Plugins → Model triage (layout, install & uninstall).

- **Automatic** (the default): the gate (`framework/cli/model-triage.mjs`, model-triage@1) decides every step's model.
  Picks are kept, not in force.
- **Manual**: Brett's pick per step stands. Each pick is written to the step as a pin (the gate's explicit override,
  `pinBy: model-triage-settings:<who>`), so every lane that asks the gate gets it. A step without a pick is still
  decided by the gate. Switching back to automatic takes back only this plugin's pins.
- Opus or Fable only. The mode and the picks are Brett's own signed-in click; the console token reads them and may
  edit rules (the gate checks and logs every rule edit).

The config screen: a tree (open builds → their steps, and the gate's rules in groups) beside a grid (a build's steps
with Brett's pick, the gate's model and rule, what each runs on; or a group's rules with their switch and model).
Layouts: `split`, `picker`, `grouped` (UI Review choice set `model-triage-settings-layout`).

| Reach | Read | Change |
| --- | --- | --- |
| REST `/api/plugins/model-triage-settings` | `GET settings`, `GET tree`, `GET build/<id>` | `POST settings {mode}`, `POST pick {build, step, model}`, `POST rule {id, enabled?, model?}` |
| MCP | `model_triage_settings_mode`, `…_tree`, `…_build` | `…_set_mode`, `…_pick`, `…_rule` |
| CLI | `node apps/console-web/plugins/model-triage-settings/triage.mjs status \| tree \| build <id>` | `mode automatic\|manual`, `pick <b> <s> opus\|fable\|auto`, `rule <id> --enabled on\|off --model m`, `apply` |
| console-control@1 | `setting:model-triage-settings.mode`, `panel:model-triage-settings.tree`, `setting:model-triage-settings.pick.<build>.<step>`, `setting:model-triage-settings.rule.<id>.enabled \| model` | the same, `set` |

Data: `.axf-console/plugins/model-triage-settings/` (`settings.json`, `history.jsonl`; `AXF_MODEL_TRIAGE_SETTINGS_DIR`
moves it). The pins live on the steps in the builds store; uninstalling switches to automatic first, so they come off.

Tests: `node apps/console-web/plugins/model-triage-settings/test.mjs`,
`python3 apps/console-web/plugins/model-triage-settings/server/test_routes.py`.
Screenshots for UI Review: `node apps/console-web/plugins/model-triage-settings/shots.mjs <out-dir>` (after a build).

Follow-up (framework, not this plugin): the gate engine itself does not read the mode; manual mode reaches it through
the pins. A `mode` field on model-triage@1 would let the gate refuse to decide over a manual pick on its own.
