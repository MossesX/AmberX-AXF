# Desktop widgets (asset type `desktop-widget`)

The AmberX desktop's own widgets: one `asset@1` file each, `<id>.json`, type `desktop-widget` (desktop-widget@1).
A widget is data: whose it is, its icon, what it shows (or the command that answers it), its sizes, its settings, who
it is for and how often it is read again. The desktop draws it; it has no code and no look of its own.

- Contract and rules: `framework/core/engines/desktop-widget-rules.mjs`
- The running half (each person's widgets, places and settings on axHub; the commands): `framework/core/desktop-widgets.ts`
- A widget an app or a plugin ships is not a file here: it is listed in its manifest (`widgets`).
- This type is the AmberX shell's alone (it is listed in `framework/schemas/asset-types.amberx.json`, not in the shared `asset-types.json`):
  nothing here is baked into the other apps.
