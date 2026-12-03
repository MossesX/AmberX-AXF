# Voice (Android Builder plugin)

Drive the builder by speaking or typing plain sentences. Every action in the
builder can carry voice phrases; this plugin matches what was said against the
live action registry and runs the action with `source: 'voice'`.

```
plugins/voice/
  plugin.json       manifest
  index.mjs         register(host): actions, menus, pane, service
  matcher.mjs       phrase matcher (pure)
  session.mjs       conversation: slot filling, confirmation, transcript (pure)
  help.mjs          "what can I say" list from the registry (pure)
  destructive.mjs   which actions need a spoken yes (pure)
  speech.mjs        speech input adapters (Web Speech API, or a speech-input service)
  ui.mjs, voice.css the Voice pane
  demo.html         stand-alone demo for UI Review (needs ../../mockups/tokens.css)
  test/             node --test apps/android-builder/plugins/voice/test/
```

## Giving an action voice phrases

```js
host.actions.add('features.add', {
  title: 'Add feature',
  params: { feature: { type: 'string', required: true, enum: ['gps-tracker', 'notepad'], description: 'Feature' } },
  voice: ['add {feature}', 'add the {feature} feature'],
  run: ({ feature }) => addFeature(feature),
});
```

- Case, punctuation and filler ("please", "can you", "hey builder") are ignored.
- Articles in a phrase ("the", "a", "an", "my", "this") are optional.
- Slot values are resolved against the param: enum values loosely
  ("GPS tracker" -> `gps-tracker`, "colors" -> `colours`, "fonts" -> `font`),
  numbers as digits or words ("twenty one"), booleans as yes/no/on/off.
- When several phrases match, the most literal words win.
- An action can phrase its own reply by returning `{ say: '...' }`.

## The conversation

| Said | Builder |
| --- | --- |
| "add" | "Which feature? gps tracker or notepad." (chips in the pane) |
| "GPS tracker" | runs `features.add { feature: 'gps-tracker' }` |
| "roll the bananas" | "I didn't catch "bananas" as a part. Which part? ..." |
| "delete this project" | "Delete project: are you sure? Say yes or no." (Yes / Cancel buttons) |
| "yes" / "no" / "cancel" / "never mind" | runs / drops it |

A complete new command while a question is pending replaces the question.

Destructive means any of: a menu item for the action has `danger: true`; the
action's id, title or description says delete, remove, reset, clear, discard,
restore, overwrite or "cannot be undone" (undo and redo never count); or the
action is listed in the `alwaysConfirm` setting. `neverConfirm` and
`confirmDestructive: false` turn the question off.

## Contributions

| Kind | Id | |
| --- | --- | --- |
| action | `voice.listen` | Mic on/off (`on` param, toggles without it). Flagged `toolbar`, icon `mic`, `Mod+Shift+V`. |
| action | `voice.stop` | "stop listening" |
| action | `voice.help` | "what can I say": opens the list in the pane; returns `{ groups, count }` for API, CLI, MCP. |
| action | `voice.say` | `{ text }`: run a sentence as if spoken, including answers to a pending question. The API/CLI/MCP path. Never matched by voice itself. |
| menu `app` | `voice.listen`, `voice.help` | The mic item carries `toolbar: { group: 'voice' }` so the shared toolbar shows it. |
| pane | `voice` | Mic button, typed input, live words, pending question, transcript, "what can I say" with filter. Docks bottom. |
| service | `voice` | `{ handle(text), listen(), stop(), toggle(), listening(), state(), subscribe(fn), help(filter) }` for the wizard footer mic and the AI box. |

Settings: `lang`, `continuous`, `confirmDestructive`, `alwaysConfirm`,
`neverConfirm`, `speakReplies`.

## Speech input

The framework has no web voice input (its voice library is Android only:
`framework/android/lib-voice`), so the browser path is the Web Speech API
behind `speech.mjs`. Another plugin can supply a different engine by providing
the `speech-input` service (`{ name, available, listening, start(handlers), stop() }`,
handlers `partial`, `final`, `end`, `error`); it takes precedence. Without any
engine the mic button is disabled with a reason and typed commands still work.
