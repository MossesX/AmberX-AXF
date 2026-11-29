# Do Not Build list

Things that were removed on purpose and must not be built again. One JSON file per entry, named after the entry's id,
so removal steps that land together never edit the same file.

Check this folder before splitting or starting a build: a build that would bring back an entry here stops and goes to
Brett instead.

Each file:

| Field | Meaning |
|---|---|
| `id` | The removed thing's id (for a plugin: its folder name under `apps/console-web/plugins/`). |
| `kind` | `plugin` for now. |
| `name` | Its display name. |
| `removedAt` | Date of the removal (ISO, day only). |
| `removedBy` | The build and step that removed it. |
| `reason` | Why it went, in one or two lines. |
| `source` | The report or decision behind the removal. |
| `doNotRebuild` | What exactly must not come back (screens, menu items, routes, data). |
| `stillKept` | What stays and is not covered by the entry. |
| `backup` | Where the removed code and data were copied on the VPS, if anywhere. |

To lift an entry: Brett says so, then delete the file in the build that brings the feature back.
