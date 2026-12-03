# Android Builder MCP server

Lets an AI assistant build Android apps with the Android Builder. Each action
in the server's **action registry** becomes one MCP tool, with an input schema
generated from the action's declared params; projects are resources. Nothing is
written per feature: a builder plugin that registers an action gets a tool.

Stdio transport, no dependencies, Node 18 or newer.

```
mcp/
  axf-android-mcp.mjs   the command (stdio)
  server.mjs            protocol, tools, resources (createMcpServer, serveStdio)
  schema.mjs            action → tool definition, tool names
  test/                 node --test, against the CLI's stub server
```

## Connecting a client

Claude Code:

```sh
claude mcp add android-builder \
  --env AXF_ANDROID_URL=http://127.0.0.1:4780 \
  --env AXF_ANDROID_TOKEN=<api token> \
  -- node /path/to/apps/android-builder/mcp/axf-android-mcp.mjs
```

Any client that takes a JSON config:

```json
{
  "mcpServers": {
    "android-builder": {
      "command": "node",
      "args": ["/path/to/apps/android-builder/mcp/axf-android-mcp.mjs"],
      "env": { "AXF_ANDROID_URL": "http://127.0.0.1:4780", "AXF_ANDROID_TOKEN": "<api token>" }
    }
  }
}
```

| Variable | Option | Meaning |
| --- | --- | --- |
| `AXF_ANDROID_URL` | `--url` | Builder server address (default `http://127.0.0.1:4780`). |
| `AXF_ANDROID_TOKEN` | | API token, when the server has sign-in. Environment only. |
| `AXF_ANDROID_PROJECT` | `--project` | Project used when a tool call names none. |
| `AXF_ANDROID_MCP_NO_DESTRUCTIVE=1` | `--no-destructive` | Leave destructive actions out of the tool list; they cannot be called. |
| `AXF_ANDROID_MCP_WATCH` | `--watch` | Seconds between registry checks, to announce tool list changes (default: checked on use). |
| `AXF_ANDROID_TIMEOUT` | | Seconds per request (default 1800, because builds are slow). |

Diagnostics go to standard error; standard output carries only the protocol.

## Tools

One per action. For an action declared as

```js
host.actions.add('shell.nav.set', {
  title: 'Set navigation',
  params: { kind: { type: 'string', enum: ['bottom-bar', 'drawer', 'rail', 'tabs', 'none'], required: true }, labels: { type: 'boolean', default: true } },
  voice: ['use a {kind} for navigation'],
  run: ...
});
```

the client sees

```json
{
  "name": "shell_nav_set",
  "title": "Set navigation",
  "description": "Set navigation Also said as: \"use a {kind} for navigation\".",
  "inputSchema": {
    "type": "object",
    "properties": {
      "kind": { "type": "string", "enum": ["bottom-bar", "drawer", "rail", "tabs", "none"] },
      "labels": { "type": "boolean", "default": true },
      "projectId": { "type": "string", "description": "Project this action works on. ..." }
    },
    "additionalProperties": false,
    "required": ["kind"]
  },
  "annotations": { "title": "Set navigation", "destructiveHint": false, "openWorldHint": false },
  "_meta": { "android-builder/action": "shell.nav.set", "android-builder/category": "shell", "android-builder/plugin": "shell" }
}
```

- **Names.** Tool names allow only letters, digits, `_` and `-`, so the dots in
  an action id become underscores (`roll.all` → `roll_all`). A name that would
  collide or pass 64 characters gets a short hash of the id. `_meta` always
  carries the real action id.
- **Types.** `string`, `number`, `integer`, `boolean`, `object`, `array` map to
  the same JSON Schema type; `any` has no type. `enum`, `default` and
  `description` carry over; required params are `required`.
- **Project.** Actions that declare `projectId` take it as a normal param. The
  rest get an optional `projectId` that is sent to the server as request
  context. Either way it falls back to `AXF_ANDROID_PROJECT`.
- **Results.** The action's result as text (JSON for anything that is not
  text), and as `structuredContent` when it is an object.
- **Errors.** A refused or failed action is a tool result with `isError: true`,
  `"<code>: <message>"` as text and `{ error: { code, message, ... } }` as
  structured content, so the model can read it and correct itself. Unknown
  tools and malformed calls are protocol errors (`-32602`).
- **Destructive actions** carry `destructiveHint: true` and say so in the
  description, so the client asks the user first. Start with `--no-destructive`
  to leave them out.
- **Changes.** The registry is read again on every `tools/list`, and a call to
  a tool the server does not know yet triggers a re-read, so a newly installed
  plugin's tools work at once. When the list differs from what the client last
  saw, the server sends `notifications/tools/list_changed`.

## Resources

| URI | Content |
| --- | --- |
| `android-builder://projects` | The user's projects: `{ projects: [{ id, name, boilerplate, template, featureCount, rev, updatedAt }], unreadable }`. |
| `android-builder://projects/{projectId}` | One project: `{ project, rev, createdAt, updatedAt }`. Listed once per project and offered as a resource template. |
| `android-builder://actions` | The action catalogue as the server describes it (ids, params, voice phrases, plugin). |

All are `application/json`. An unknown URI or project answers `-32002`
(resource not found). Changing a project is done with tools.

## A session

```
→ tools/call  projects_create        { "name": "Family Tracker", "boilerplate": "map" }
← { "project": { "id": "family-tracker", ... }, "rev": 1 }
→ tools/call  features_add           { "projectId": "family-tracker", "feature": "group-chat" }
→ tools/call  shell_nav_set          { "projectId": "family-tracker", "kind": "bottom-bar" }
→ tools/call  roll_all               { "projectId": "family-tracker", "locks": ["shell.nav"] }
→ resources/read  android-builder://projects/family-tracker
→ tools/call  projects_generate      { "projectId": "family-tracker" }
→ tools/call  build_apk              { "projectId": "family-tracker" }
```

Tool names here are examples; the list comes from your server.

## Embedding

```js
import { createClient } from '../cli/client.mjs';
import { createMcpServer } from './server.mjs';

const mcp = createMcpServer({ client: createClient({ url }), notify: (message) => send(message) });
const answer = await mcp.handle(jsonRpcMessage);   // undefined for notifications
```

`handle` takes a parsed JSON-RPC message (or a batch) and resolves the
response, which makes it easy to put behind another transport.

Protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05`.

## Tests

```sh
node --test apps/android-builder/mcp/test/
```

Covers schema generation, tool naming, the protocol, a full wizard flow through
tools, error mapping, registry changes, resources and the stdio process.
