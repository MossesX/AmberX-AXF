# X Gallery (console plugin)

The console's page for X Gallery, Brett's photo and video gallery at `xgallery.amberxai.com` (app `apps/xgallery`,
contract `apps/xgallery/spec/XGALLERY.md`, xgallery@1). This folder is the shell: the page, the tab row, the relay to
the app's API, the settings tab and the health check. Each screen of the gallery (media, albums, posts, comments) is a
panel file that another step adds.

- Page: System → X Gallery, Apps → X Gallery (`view:xgallery`).
- Settings: Settings → Plugins → X Gallery (App URL, upload size cap, install and uninstall).
- Systems check: `xgallery.up`.

## Layout

```
plugin.json  help.json  notify.json  install.mjs  uninstall.mjs  test.py
web/page.tsx               the page: finds panels/*.panel.tsx (import.meta.glob) and shows them in one TabGroup
panels/overview.panel.tsx  status, owner or visitor, the link into the app, counts
web/index.tsx              the plugin library the console loads: view, nav, settings, menu, actions
web/api.ts                 what panels share: the API client, settings, the panel contract, the tab store
web/menu.ts  web/xgallery.css
e2e/shots.mjs              desktop and phone screenshots for UI Review, with checks
assets/toolbar/xgallery.json  the page toolbar (Refresh, Open X Gallery, Restart app)
server/__init__.py  server/routes.py   the relay, status, restart, the health check
```

## Adding a panel

One file, nothing else to edit:

```tsx
// panels/albums.panel.tsx
import { api, usePage, type XGalleryPanel } from '../web/api';

function Albums() { /* api.call('albums') … */ }

export const panel: XGalleryPanel = { id: 'albums', label: 'Albums', icon: 'folder', order: 20, render: () => <Albums /> };
```

- `id` is lower case and stable: it is the tab's value in `xgallery.console.tabs` and its console-control address.
- `order` sorts the tabs (Overview is 0); ties sort by label.
- Read `usePage().refresh` in an effect to reload when Refresh is pressed; call `page.refresh()` after a write.
- `useXGallerySettings()` gives the App URL and the upload cap; `uploadCapBytes(settings, status.uploadMaxBytes)` is
  the largest file to send.
- Tokens and framework controls only (`axp-xgallery__…` classes lay out, never restyle).

## Server routes (`/api/plugins/xgallery/…`)

Every route needs the console token, like every plugin route.

| Route | What |
|---|---|
| `GET status[?fresh=true]` | up or down, the app's own health, whether the token is taken as the owner, counts |
| `GET config` | the app address, whether the token is set, the upload limit, whether restart is set up. No secrets |
| `POST restart` `{ confirm: true }` | restart the app through Coolify |
| `GET media[/…]`, `POST media[/…]` | the app's `/api/media[/…]` |
| `GET albums[/…]`, `POST albums[/…]` | the app's `/api/albums[/…]` |
| `GET posts[/…]`, `POST posts[/…]` | the app's `/api/posts[/…]` |
| `GET comments[/…]`, `POST comments[/…]` | the app's `/api/comments[/…]` (`GET comments` = `comments/recent`) |

A passthrough keeps the query string, the body (JSON or multipart, byte for byte) and the app's status and body. The
app edits and deletes with PATCH, PUT and DELETE; send a POST with `?_method=PATCH|PUT|DELETE` and it goes on as that
method. A DELETE also needs `&confirm=true`. Answers over 8 MB (original files) are not relayed: open them in the app.
Cookies never cross the relay.

## Environment (console server only)

| Variable | What |
|---|---|
| `XGALLERY_URL` | the app's address. Default `https://xgallery.amberxai.com`. Plain http only to this machine or the `xgallery` container |
| `XGALLERY_SERVICE_TOKEN` | the owner service token, sent as `Authorization: Bearer …` |
| `XGALLERY_UPLOAD_MAX_MB` | the largest body relayed. Default and ceiling 256 |
| `XGALLERY_COOLIFY_UUID` | the app's Coolify application id, for restart. Uses the console's `COOLIFY_URL` and `COOLIFY_TOKEN` |

**Open gap: the app does not take a service token yet.** Its owner check (`apps/xgallery/server/deps.py`,
`current_owner`) only knows the `xg_session` cookie. Until it also accepts
`Authorization: Bearer <XGALLERY_SERVICE_TOKEN>` as the owner, the console reads what a visitor reads and owner
writes answer 401. The overview and the health check say so ("does not accept the console's owner service token").

## Settings

| Key | What | Default |
|---|---|---|
| `xgallery.appUrl` | the public address Open X Gallery goes to | `https://xgallery.amberxai.com` |
| `xgallery.uploadCapMb` | the largest file the console uploads, 1 to 256 MB | 256 |
| `xgallery.console.tabs` | the tab row (tab-group asset pick and overrides) | |

## Health check and alert

`xgallery.up` (axf.health@1, every 5 minutes): red when the app does not answer or runs without its data store,
signing secret or web app; amber when the console has no owner token or the app refuses it. Auto fix restarts the app
through Coolify, and the item only turns red and pushes (notify type `xgallery.down`) if that did not bring it back.

## Without the UI

- Console control: `view:xgallery`, `view:xgallery/tab:xgallery.console.tabs=<panel id>`, `setting:xgallery.appUrl`,
  `setting:xgallery.uploadCapMb`, the buttons Refresh, Open X Gallery and Restart app.
- Actions: `xgallery.open`, `xgallery.tab:<panel id>`, `xgallery.refresh`, `xgallery.open-app`, `xgallery.restart`.
- Plugin commands (REST `/api/control/xgallery/<command>`, MCP `xgallery_<command>`, CLI `axf xgallery <command>`):
  `status`, `config`, `restart`, `media-list`, `media-get`, `media-create`, `media-write`, and the same four for
  `albums`, `posts` and `comments`.

## Test

```bash
python3 apps/console-web/plugins/xgallery/test.py
```
