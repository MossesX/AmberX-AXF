# Android Builder server

The standalone server for the Android Builder module: its own port, its own HTTP server, configuration
from the environment, and no imports from outside `apps/android-builder`. It serves the IDE as static
files and the API under `/api`.

```
node apps/android-builder/server/index.mjs        # http://127.0.0.1:4780
node --test apps/android-builder/server/test/
```

## API

| Route | What it does |
| --- | --- |
| `GET /api/health` | Up check (public) |
| `GET /api/me` | Signed-in user |
| `GET /api/routes`, `GET /api/plugins` | Route table; plugins and whether their server side loaded |
| `GET /api/projects` | `{ projects: [summary], unreadable: [] }` |
| `POST /api/projects` | `{ name, boilerplate?, template?, packageName?, themeMode?, features?, id? }` or `{ doc }` → 201 `{ project, rev }` |
| `GET /api/projects/:id` | `{ project, rev, createdAt, updatedAt }`, `ETag: "<rev>"` |
| `PATCH /api/projects/:id` | JSON Merge Patch, or `{ patch, rev }` |
| `PUT /api/projects/:id` | Whole document, or `{ project, rev }` |
| `DELETE /api/projects/:id` | Moves the project to the user's trash |
| `POST /api/projects/:id/duplicate` | `{ name?, id?, packageName? }` → 201 |
| `GET /api/actions` | `[{ id, title, description, category, params, voice, destructive, plugin }]` |
| `POST /api/actions/:id` | `{ params?, projectId? }` → `{ ok: true, id, result }` |

Errors are always `{ error: { code, message, ... } }`. Send `If-Match: "<rev>"` or `rev` on PATCH/PUT to
get a 409 `conflict` instead of overwriting a newer save. `/api/android-builder/...` is accepted as an
alias of `/api/...`.

## Adding routes and actions

Core route files live in `server/routes/*.mjs` and export `register(serverHost)`. A plugin adds
`plugins/<id>/server.mjs` exporting `registerServer(serverHost)`; its routes are mounted under
`/api/plugins/<id>` and a plugin that throws while loading is rolled back and reported at
`GET /api/plugins` without affecting anything else.

```js
export function registerServer(host) {
  host.routes.add('GET', '/exports/:id', ({ params, user, projects }) => projects.get(params.id));
  host.actions.add('exporter.run', {
    title: 'Export project',
    params: [{ name: 'projectId', type: 'string', required: true }],
    voice: ['export this project'],
    run: (params, ctx) => ctx.projects.get(params.projectId),
  });
}
```

A handler receives `{ method, path, params, query, headers, body, user, projects, store, host, request,
response }` and returns a value (200 JSON), `{ status, headers, body }`, or nothing (204). `projects` is
the store bound to the signed-in user. An action's `run(params, ctx)` gets validated params and
`{ user, projects, projectId, source, host }`. The host also offers `settings.get/set` (per plugin, on
disk), `events.on/emit` and `log`.

## Storage

`<dataDir>/users/<user>/projects/<id>.json`, one envelope per project: `{ format, rev, owner, createdAt,
updatedAt, doc }`. Documents are created, migrated and validated by `core/project-doc` when it is
present (a minimal built-in check otherwise). Writes go to a temp file, are fsynced and renamed into
place; changes to one project run one at a time; creation never overwrites an existing file.

## Security

- Sign-in: `AB_TOKENS=token:user,...` (Bearer header or `ab_token` cookie), or `AB_TRUST_USER_HEADER=1`
  behind an authenticating proxy that sets `x-ab-user`, or a custom `authenticate(req)` passed to
  `createApp`. With none of these the server is single-user and refuses to listen beyond loopback
  unless `AB_ALLOW_OPEN=1`.
- Every response carries a strict Content-Security-Policy, `nosniff`, frame, referrer, opener and
  permissions headers. Cross-site writes are refused by Origin; CORS only for `AB_ALLOWED_ORIGINS`.
- Rate limits per minute: `AB_RATE_LIMIT` (API, per address), `AB_RATE_LIMIT_WRITES` (per user),
  `AB_RATE_LIMIT_STATIC`. Bodies are JSON only, capped by `AB_MAX_BODY_BYTES`.
- Static files come only from the shell, plugins, core, engine and framework UI folders. Traversal,
  dotfiles, symlinks that leave a mount, `server.mjs`, `server/`, tests and `node_modules` are 404.

All environment variables are listed at the top of `index.mjs`.
