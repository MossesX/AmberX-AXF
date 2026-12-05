# X Gallery

Initialized by the **AmberX AXF 0.2.0** build engine (`react-ts` template).

```bash
npm install
npm run dev          # local dev server (/api is proxied to the FastAPI server on 127.0.0.1:7290; XGALLERY_API to change)
npm run build        # typecheck + production build -> dist/
npm run build:single # one self-contained index.html -> dist-single/
```

## Structure

| Path | Purpose |
| --- | --- |
| `axf.manifest.json` | App identity, framework version, default asset per slot |
| `axf.lock.json` | Hashes of baked framework files (conformance) |
| `src/axf/` | Baked framework runtime — engines, React layer, base CSS, libraries. Don't edit; re-bake instead |
| `src/axf/libs/settings` | The settings interface every app ships (`app.settings`, nav item **Settings**; opens in a floating dialog over the current screen by default, `settings.open:<tab>` for a tab, never `navigate('settings')`: `framework/spec/check-settings-open.mts` fails on it): Appearance, Account & security, Connections, **Plugins** (every installed library with its health), About. Plugins add groups/sub-tabs there, never their own settings screen |
| `src/assets/<type>/<id>.json` | Hot-swappable assets |
| `src/views/<name>.view.tsx` | Screens, one file each, found by file: see `src/views/README.md`. Nothing in `src/App.tsx` names a screen |
| `src/lib/` | `http.ts` (same-origin `/api` client, cookies sent), `router.ts` (address-bar routes), `views.ts` (the view registry), `session.ts` (owner or visitor) |
| `src/actions.ts` | Handlers for the standard action vocabulary |
| `src/dialogs.tsx` | App dialogs |

## Hot-swapping

Every JSON file under `src/assets` is registered at startup. Swap from the **Assets** view, the inspector,
menus, keyboard shortcuts (`Alt+C` / `Alt+S` / `Alt+L` / `Alt+R`), or programmatically:

```js
AXF.swap('color-theme', 'neon-tide');
AXF.swap('layout', 'next');
AXF.importAsset({ $axf: 'asset@1', type: 'button', id: 'my-button', ... });
```
