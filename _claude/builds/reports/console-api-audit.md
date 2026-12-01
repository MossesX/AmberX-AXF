# Console API audit: real jobs that need a command, not a click

Build `whole-console-drivable-by-voice`, step s14 (Nov 30 2026).

## Method

1. Plugin jobs: `node framework/cli/plugin-commands.mjs check` — 63/63 plugins expose every server route, registered
   action and data folder as plugin commands (plugin-commands@1, `auto: true`). Build actions (build-orchestrator:
   85 commands, 46 routes + 39 actions), agent jobs (agent-swarm 6, agent-manager 35), build profiles (11), plugin
   manager (8) and Claude settings (5) are all covered. Nothing to add there.
2. Console UI actions (`rt.actions`): every one is a console-control `function:<id>` target (339 in the inventory),
   pressable over REST `/api/console-control/do`, MCP `console_control_do`, `axf console do press`, voice "press …".
3. Settings saves: every registered setting is a console-control `setting:<key>` target (`set` verb on all four
   channels; owner-only ones refused by design). Plugin settings: `console_control_plugin_settings` / REST
   `/plugins/{ref}/settings/set` / `axf console plugin-settings --set`.
4. Anything visible with no address: the UI driver (ui-driver@1, this build) reaches it by what it says.
5. The console's own server routes (`apps/console-web/server/main.py`), checked one by one against the MCP tools
   and control@1 targets:

| Job (core route) | Before | Now |
|---|---|---|
| Plan feature add / update (`/api/plan/feature`) | `plan_feature`, `plan_add`, `plan_update` | same |
| Plan delete (`/api/plan/delete`) | none | `plugin-commands/core-plan-delete` (confirm) |
| Plan rebuild (`/api/plan/rebuild`) | none | `plugin-commands/core-plan-rebuild` |
| Plan media (`/api/plan/media`) | none | not added: an image upload from the page (data URL), not a job |
| Pending change (`/api/pending`) | `pending_change` | same |
| Project rules save (`/api/standards/rules`) | none (read only: `project_rules`) | `plugin-commands/core-project-rules` |
| Project validate | `project_validate` | same |
| Build queue sync / order / reprocess / step / steps | `build_sync`, `build_reorder`, `build_reprocess`, `build_step`, `build_steps` | same |
| Catalog status (`/api/status`) | `catalog_set_status` | same |
| Dev servers start / stop (`/api/servers/{sid}/…`) | none | `plugin-commands/core-servers-by-sid-start` / `-stop` |
| App catalog sync | none | `plugin-commands/core-app-catalog-sync` |
| Plugin catalog install / remove | none | `plugin-commands/core-plugin-catalog-install` / `-remove` (confirm) |
| Plugin lifecycle install / check / uninstall | none | `plugin-commands/core-plugins-by-folder-install` / `-check` / `-uninstall` (confirm) |
| Plugin on / off (`/api/plugins/{folder}/enabled`) | `console_control_plugin` | same |
| Profiles, projects, project open, boilerplates save, home layout | UI state of the page (layout, the open project) or covered by build-profiles commands | not added |
| Token reset, websocket ticket | owner-only / transport | never commands (by rule) |

## How the new ones are reached

Each is a route of the Plugin commands plugin under `/api/plugins/plugin-commands/core/…` that runs the core route
in-process with the console token, so the registry derives a command for it like any other plugin route:

- REST: `POST /api/plugins/plugin-commands/core/servers/<sid>/start` (or control@1 `plugins.commands act run`)
- MCP: `control_act target=plugins.commands path=plugin-commands/core-servers-by-sid-start action=run input={sid}`
  (listed by `control_list plugins.commands`, now paged past 500 with `nextCursor`)
- CLI: `axf plugin-commands core-servers-by-sid-start --sid <id>` (`axf plugin-commands` lists them)
- Voice: through the same control@1 command (AmberX)

Deleting ones (`core-plan-delete`, `core-plugin-catalog-remove`, `core-plugins-by-folder-uninstall`) answer
`confirmation_required` with a token first.
