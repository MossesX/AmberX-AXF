# axf-android: the Android Builder from the command line

A command-line client for the Android Builder server. It has no per-feature
code: it reads the server's **action registry** and runs whatever is there, so
every wizard step, shell and settings edit, editor action, AI edit and roll is
drivable the moment the server (or one of its plugins) registers it. Project
create, open, change and delete go through the projects API.

No dependencies; Node 18 or newer.

```
cli/
  axf-android.mjs   the command
  main.mjs          commands and output (main(argv, io) → exit code)
  client.mjs        HTTP client, shared with the MCP server
  args.mjs          option parsing, typed params
  format.mjs        tables and text for people
  test/             node --test, against a stub server
```

## Setup

```sh
export AXF_ANDROID_URL=http://127.0.0.1:4780     # default
export AXF_ANDROID_TOKEN=<api token>             # only when the server has sign-in (AB_TOKENS)
alias axf-android='node apps/android-builder/cli/axf-android.mjs'

axf-android status
```

| Variable | Option | Meaning |
| --- | --- | --- |
| `AXF_ANDROID_URL` | `--url`, `-u` | Server address. A trailing `/api` is accepted. |
| `AXF_ANDROID_TOKEN` | `--token` | API token, sent as `Authorization: Bearer`. Prefer the variable: options show up in the process list. |
| `AXF_ANDROID_PROJECT` | `--project`, `-P` | Project to work on, instead of the remembered one. |
| `AXF_ANDROID_TIMEOUT` | `--timeout` | Seconds to wait (default 120; 1800 for generate and build; 0 = no limit). |
| `AXF_ANDROID_HOME` | | Where the current project is remembered (default `~/.config/axf-android`). |

## Actions

```sh
axf-android actions                      # everything the builder can do
axf-android actions --category roll      # one category
axf-android actions --plugin wizard      # one plugin's actions
axf-android actions --search "nav bar"   # ids, titles, descriptions and voice phrases
axf-android actions show roll.all        # params, voice phrases, a ready-to-run example
```

```
ACTION                 TITLE               PARAMS
wizard.setBoilerplate  Pick a boilerplate  projectId=<string> boilerplate=<basic|tabbed|drawer|chat|map|media|dashboard>
roll.all               Roll everything     projectId=<string> [seed=<integer>] [locks=<array>] [wildness=<number>]
```

Action ids in this file are examples. Run `axf-android actions` to see what
your server offers.

## Running an action

```sh
axf-android run wizard.setBoilerplate --param boilerplate=tabbed
axf-android run roll.all --param seed=7 --param locks=theme.font,shell.nav
axf-android run shell.nav.set --kind rail --labels false       # --<name> is short for --param name=
axf-android run editor.writeFile -p path=app/Main.kt -p content=@Main.kt
axf-android run features.add -p feature=chat -p config.encrypted=true
axf-android run ai.edit.preview -p prompt="add a map tab" --json
axf-android run projects.delete --param projectId=old-app --yes
```

| Form | Meaning |
| --- | --- |
| `--param k=v` (`-p`) | Text, converted to the type the action declares: numbers, `true`/`false`, JSON for objects, `a,b,c` or JSON for arrays. |
| `--param k:=<json>` | Raw JSON, no conversion: `-p 'features:=[{"id":"gps-tracker"}]'`, `-p template:=null`. |
| `--param k=@file` | The value is the file's content (`k:=@file` for a JSON file, `@-` for standard input). |
| `--param a.b.c=v` | Nested value inside an object param. |
| `--params <json>` | The whole params object; also `@file` or `-` for standard input. `--param` wins over it. |
| `--<name> <value>` | Shorthand for `--param name=value`. `--theme-mode` reaches `themeMode`. A bare `--flag` is `true`. |

A value of the wrong type is refused before anything is sent. The current
project is sent with every action, so `projectId` rarely needs typing. An action
the server marks destructive runs only with `--yes`.

## Projects

```sh
axf-android projects list
axf-android projects create "Family Tracker" --boilerplate map --template aurora \
    --package com.example.family --theme-mode full-changer \
    --feature group-chat --feature 'gps-tracker:={"intervalSec":30}'
axf-android projects open family-tracker      # becomes the current project
axf-android projects show                     # the whole project document
axf-android projects patch --param shell.nav.kind=drawer --rev 3
axf-android projects duplicate --name "Family Tracker (test)"
axf-android projects generate                 # generate the Android project
axf-android projects build -p variant=release # build the APK
axf-android projects delete family-tracker --yes
axf-android projects current                  # or: projects close
```

`create` and `open` remember the project as current (per server address);
`--no-save` skips that. `patch` sends a JSON Merge Patch (`:=null` removes a
field) and `--rev` refuses the save if somebody else changed the project first.

`generate` and `build` are not built into the CLI either. They find the action
in the registry (`projects.generate`, `project.build`, `build.apk`, or any
action whose id ends in the verb) and run it with the project. If more than one
action fits, the CLI lists them and asks for `--action <id>`.

## JSON output

`--json` (`-j`) prints the result as JSON on standard output and nothing else;
`--compact` puts it on one line. Errors go to standard error as
`{ "error": { "code", "message", ... } }` with the server's own error code.

```sh
id=$(axf-android projects create "Trail Mix" --json | jq -r .project.id)
axf-android run roll.all --project "$id" --json | jq .rolled
axf-android actions --json | jq -r '.[] | select(.destructive) | .id'
```

| Exit code | Meaning |
| --- | --- |
| 0 | Done. |
| 1 | The server refused or failed (unknown action, invalid params, not found, conflict, ...). |
| 2 | Bad usage, including a destructive action without `--yes`. Nothing was sent. |
| 3 | The server could not be reached or did not answer in time. |

## A whole app from a script

```sh
set -e
axf-android projects create "Carnival" --boilerplate map
axf-android run features.add --feature group-chat
axf-android run features.add --feature gps-tracker -p config.intervalSec=30
axf-android run shell.nav.set --kind bottom-bar
axf-android run roll.all -p locks=shell.nav
axf-android projects generate
axf-android projects build
```

## Using the client from code

```js
import { createClient } from './client.mjs';

const builder = createClient({ url: 'http://127.0.0.1:4780', token: process.env.AXF_ANDROID_TOKEN });
const actions = await builder.listActions();
const { project } = await builder.projects.create({ name: 'Trail Mix', boilerplate: 'tabbed' });
await builder.runAction('roll.all', { seed: 7 }, { projectId: project.id });
```

Failures reject with a `BuilderError` carrying `code`, `status` and `details`.

## Tests

```sh
node --test apps/android-builder/cli/test/
```

`test/stub-server.mjs` is a stand-in for the server with the same contract. The
MCP tests use it too.
