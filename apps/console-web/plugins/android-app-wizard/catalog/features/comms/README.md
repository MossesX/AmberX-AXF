# Feature catalog: Communication

Six features the wizard offers under **Communication**. Each `<id>.json` is one catalog entry; its Kotlin/Compose
sources live in `gen/templates/features/comms/<id>/`.

| id | What it adds | Needs |
|---|---|---|
| `push-relay` | `RelayClient` interface, OkHttp WebSocket client (backoff, offline outbox), `EnvelopeCodec` seam, `Comms` entry point | – |
| `text-messaging` | Chat list + conversation screens, delivery ticks, read receipts, typing, history on the phone | `push-relay` |
| `group-chat` | Group list, group thread with sender names, members sheet (add, leave) | `text-messaging`, `push-relay` |
| `voice-recorder` | Recorder screen (record, level meter, list, play, delete), "Microphone on" bar; a chat voice-note button when Text messaging is picked | – |
| `group-video-conference` | WebRTC mesh call screen: tiles, mute, camera, switch, leave, "camera and microphone on" bar | `push-relay` |
| `e2e-encryption` | Tink sign-then-encrypt codec, key directory (trust on first use, pinned), safety-number screen | `push-relay` |

Configuration asked for by the build: **relay URL**, **group size** and **retention** are `push-relay` options
(`relayUrl`, `maxGroupSize`, `retentionDays`). Group chat and calls read the group size from the relay.

## How the pieces fit

Every feature reaches the network through `Comms.relay` and seals every body with `Comms.codec`:

- Without End-to-end encryption, `push-relay` writes a `CodecBinding.kt` that returns `PlainCodec` (transport
  security only, wss:// required in release builds).
- With it, `e2e-encryption` writes its own `CodecBinding.kt` at the same path that returns `TinkEnvelopeCodec`.
  No screen changes; the conversation header shows a lock when `codec.endToEnd` is true.

The generated `Application` calls `Comms.start(context, selfId, BuildConfig.DEBUG)` after sign-in and
`ChatRepository.get(context).attach()` when messaging is picked.

## Entry fields

Same shape as the other categories (see `catalog/features/location/README.md`). Extras used here:

| Field | Meaning |
|---|---|
| `summary` | One line for the catalog card; `description` is the detail panel. |
| `gradlePlugins` | Gradle plugins the feature needs (kotlinx-serialization). |
| `screens[].composable` | The Composable the generator wires to `route`. |
| `template.files[].when` | `has('<feature-id>')` or `!has('<feature-id>')`: write the file only when that feature is (not) picked. |
| `shell.toolbarActions[].when` | Same condition for a toolbar action (the call button only exists with Group chat). |

Config kinds are the shell settings kinds only (`toggle`, `choice`, `text`, `slider`, `link`). A URL is
`text` with `format: "url"` and a `pattern`. Choice values that become Kotlin `Int` constants are JSON numbers.

## Template placeholders

`{{package}}`, `{{packagePath}}`, `{{appName}}` and `{{config.<id>}}` (rendered as a Kotlin literal). The test
fails on any other placeholder or on a `{{config.x}}` that is not an option of that feature.

## Known limits

- Keys are trust-on-first-use. A message sent before a member's key has arrived is not delivered to that member;
  members should compare safety numbers for full protection.
- A sealed body is bound to its sender and recipient, not to an envelope id: a relay cannot read or forge a message
  but could deliver one twice. The chat store drops a message id it already holds.
- Calls are a peer-to-peer mesh, capped at 8. Larger calls need an SFU client behind the same `ConferenceSession` API.
- TURN credentials are never baked into the app: set `ConferenceSession.turnCredentials` from your backend before a call.

## Tests

`node --test apps/console-web/plugins/android-app-wizard/catalog/features/comms/` checks entry shape, config
defaults, shell references, template file lists, package lines, placeholders and that exactly one
`CodecBinding.kt` is written for any pick.
