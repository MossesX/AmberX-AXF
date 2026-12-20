# OVERLAY-MENU — overlay-menu@1, the drop-down menu of the phone overlay

Status: contract since Dec 6 2026 (build `overlay-drop-down-mic-mute-call-record`, step s1, the design step). Brett,
voice, Dec 5 2026: "I need a microphone mute button and a call recorder button on my overlay. When I press the overlay,
it drops down with a mute button and a call record button and some other options, like a background video recorder and
a background audio recorder that will record with the screen off." "I wanted to record the mic and the media."

Reference engine: `framework/core/overlay-menu.mjs` (pure, IO-free). Registry snapshot and JSON Schemas:
`framework/schemas/overlay-menu.json`. Fixture: `framework/spec/fixtures/overlay-menu.json`. Check:
`node framework/spec/check-overlay-menu.mjs` (`--write` regenerates the fixture and the snapshot from the engine).

This file settles the open points before any code. Every name below is fixed: the phone app, the Phone Connect
settings, the API, the console screen and voice are built in parallel and all read these names from the engine. A
changed name is a new contract version, not an edit.

## What the menu is

Pressing the phone overlay drops down a menu. Each row is an **item** from an open registry (`ITEMS`); a later option
is one more entry there. Today:

| Item id | Row | Kind | What it does |
| --- | --- | --- | --- |
| `mic-mute` | Mute mic | switch | Mutes Brett's microphone only. What the phone plays is untouched. It is the same switch as the mute button on the console overlay: one item, one state, one set of commands. |
| `call-record` | Record call | recorder | Records a phone call, within the limits below. |
| `bg-video` | Background video | recorder | Records video with sound and keeps going with the screen off. |
| `bg-audio` | Background audio | recorder | Records what the phone plays, and the microphone with it, and keeps going with the screen off. |

A **switch** is on while the thing is in force. A **recorder** is on while a recording runs and names its file.
A tap on a row sends that item's TOGGLE. `call-record` and `bg-audio` cannot both be on (they share one audio capture);
starting one while the other runs is refused with `busy`. `bg-video` may run beside either.

A phone build that has the menu reports the capability `overlay-menu@1` and its state under that key in
phone-connect@1's `capabilityState` (PHONE-CONNECT.md). Wiring that capability into phone-connect@1 belongs to the
steps that build the link.

## What call record can and cannot do (S26 Ultra)

Record call captures **both sides with no outside app** — no Cube ACR, no QBaseER, no Samsung in-call recorder. Because
Phone Connect is sideloaded (not on the Play Store), it is not held by the Play policy that limits Cube. We build our
own helper: an **AmberX call-capture helper** in the phone app (a companion accessibility/VoIP capture service) that
hears the far side and merges it with the microphone into one file, the same trick Cube's helper does, written from
scratch. No in-call tone is played to the other side. The recording is ours and lands in Media Drop. Start and stop are
in step with the overlay's Record call.

The button offers two modes (`phoneConnect.overlayMenu.callRecord.mode`), and says which is in force:

| Mode | What gets recorded | What does not |
| --- | --- | --- |
| `both-sides` (default) | Both sides: Brett's voice and the other person, captured by our own AmberX call-capture helper and merged into one file. No Cube, no Samsung, no in-call tone; the file is ours. | The helper must be turned on on the phone; until it is, the item is `unavailable` with `helper-off`. On some firmware the far side can drop out mid-call — shown as the caution `far-side-dropped` — and the recording keeps Brett's own voice. |
| `speaker-mic` | Brett's voice, and the other person **only while the call is on speakerphone**: the microphone hears the speaker. The fallback that needs no helper. | With speakerphone off (earpiece, headset, Bluetooth) the other person is not recorded. The recording runs with the caution `speaker-off`, shown on the row, and the caution clears when the speaker comes on. |

Still not tapped, and not promised: the **raw call stream** (Android reserves the call-audio sources for system apps;
our helper captures the far side through its own accessibility/VoIP capture route, never the reserved stream) and
recording a call through screen or media capture. The same words live in the engine (`CALL_RECORD`) so the phone menu
and the console settings show Brett one text.

With no call in progress the item is `unavailable` with `no-call` in either mode. Target device: the S26 Ultra
(SM-S948U1); expect it to take iteration to reliably catch the far side on that firmware (if Android silences a second
microphone user on a call, `speaker-mic` reports `error` with `busy`).

## Recording with the screen off

`bg-video`, `bg-audio` and `call-record` each run in a **foreground service with a visible notification**. Android
keeps the camera and the microphone available only while that service runs; there is no hidden recording, and the
notification carries a Stop action.

| Item | Foreground service types | Permissions |
| --- | --- | --- |
| `call-record` | microphone | RECORD_AUDIO, FOREGROUND_SERVICE_MICROPHONE, POST_NOTIFICATIONS |
| `bg-video` | camera, microphone | CAMERA, RECORD_AUDIO, FOREGROUND_SERVICE_CAMERA, FOREGROUND_SERVICE_MICROPHONE, POST_NOTIFICATIONS |
| `bg-audio` | mediaProjection, microphone | RECORD_AUDIO, FOREGROUND_SERVICE_MEDIA_PROJECTION, FOREGROUND_SERVICE_MICROPHONE, POST_NOTIFICATIONS |

Two more limits of Android that the states carry:

- A camera or microphone service has to start while the app is in front of Brett (the menu tap is). A start that
  arrives from the console, the API or voice with the phone in a pocket may be refused by Android; the item then goes
  to `error` with `needs-phone-tap` and the phone posts a notification whose tap starts it.
- Media capture needs Android's own capture prompt answered on the phone for each recording: `consent-required` until
  Brett says yes (as `recorder.start` today).

**`bg-audio` is the existing Audio Output Recorder** (`recorder@1`, `RecordService`), never a second recorder. Its
two-track mode "Record my mic too" is the mic-plus-media recording Brett asked for; the menu item turns it on by
default through `phoneConnect.overlayMenu.bgAudio.micToo`. With that setting off the recording runs with the caution
`media-only`. The mic track is Brett's setting only: no command can carry `mic` or `micToo` (phone-connect@1 already
refuses `mic` on `recorder.start`). The phone build's `RecordService` does not have the mic track yet; adding it there
is the phone step of this build, in that service.

While `mic-mute` is on, a running recorder keeps going with a silent mic track and the caution `mic-muted`.
In a phone call the call's own mute button belongs to the Phone app; `mic-mute` does not promise to mute the call.

## State

One record for the whole menu (`normState`, `validateState`; JSON Schema in the snapshot under `schemas.state`):

```json
{ "$axf": "overlay-menu@1", "at": "2026-12-06T15:00:05Z", "open": false,
  "items": [
    { "id": "mic-mute", "state": "off", "since": "2026-12-06T15:00:00Z", "file": "", "reason": "" },
    { "id": "call-record", "state": "on", "since": "2026-12-06T15:00:00Z", "file": "recordings/call-150000.m4a", "reason": "speaker-off" },
    { "id": "bg-video", "state": "unavailable", "since": "", "file": "", "reason": "no-permission" },
    { "id": "bg-audio", "state": "off", "since": "", "file": "", "reason": "" } ] }
```

| State | Meaning |
| --- | --- |
| `off` | Not running. A recorder's `file` may name the last finished recording. |
| `starting` | Asked to start; the service, the permission or the capture prompt is not through yet. |
| `on` | In force (switch) or recording (recorder; `file` is being written). |
| `error` | The last start or recording failed; `reason` says why. A new start clears it. |
| `unavailable` | Cannot be used now; `reason` says why. The row is drawn disabled. |

- `since`: when the item entered its state (ISO, or empty when unknown).
- `file`: recorders only; never on a switch, never while `starting` or `unavailable`.
- `reason`: a word. Required on `error` and `unavailable`; on `on` only a caution word; empty on `off` and `starting`.

Reason words (an open list, `REASONS`): `no-permission`, `needs-phone-tap`, `consent-required`, `no-call`,
`helper-off`, `busy`, `camera-busy`, `storage-full`, `service-killed`, `not-supported`, `failed`; the
cautions `speaker-off`, `mic-muted`, `media-only`, `far-side-dropped`.

Every registered item is always in the list, in registry order; a later item a newer phone reports is kept after them.
The state machine is `applyEvent(itemState, event, at)` with events start, started, caution, stop, stopped, fail,
unavailable, available; the fixture's `events` cases are the transitions every port follows.

## Commands

One command, the same on REST, MCP, CLI and voice. `plan(command, arguments, settings, state)` answers what the phone
does (`open-menu`, `start`, `stop`, `none` when it is already there, `refuse`). A start carries `options`: the item's
settings resolved, with any command argument overriding the one it names (the mic track is never set by a command).

| Command | Arguments | Policy | Intent action |
| --- | --- | --- | --- |
| `overlay.menu.open` | none | allow | `ai.amberx.phoneconnect.overlay.MENU_OPEN` |
| `overlay.mic.mute` | none | allow | `ai.amberx.phoneconnect.overlay.MIC_MUTE_START` |
| `overlay.mic.unmute` | none | allow | `ai.amberx.phoneconnect.overlay.MIC_MUTE_STOP` |
| `overlay.mic.toggle` | none | allow | `ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE` |
| `overlay.call-record.start` | `mode` (optional, overrides the setting) | **confirm** | `ai.amberx.phoneconnect.overlay.CALL_RECORD_START` |
| `overlay.call-record.stop` | none | allow | `ai.amberx.phoneconnect.overlay.CALL_RECORD_STOP` |
| `overlay.bg-video.start` | `camera`, `quality`, `fps`, `bitrate`, `orientation` (optional, override the settings) | **confirm** | `ai.amberx.phoneconnect.overlay.BG_VIDEO_START` |
| `overlay.bg-video.stop` | none | allow | `ai.amberx.phoneconnect.overlay.BG_VIDEO_STOP` |
| `overlay.bg-audio.start` | none | **confirm** | `ai.amberx.phoneconnect.overlay.BG_AUDIO_START` |
| `overlay.bg-audio.stop` | none | allow | `ai.amberx.phoneconnect.overlay.BG_AUDIO_STOP` |

Policy is for a command that arrives from somewhere else: a recorder start from the console, the API or voice turns on
the camera or the microphone, so the phone asks first (as `recorder.start`). A stop, the mic switch and the menu never
ask. A tap on the phone's own menu is Brett and is never asked again.

**Intent actions** are `ai.amberx.phoneconnect.overlay.<ITEM>_<START|STOP|TOGGLE>`, the item id in upper case with
underscores (`intentAction`, `parseIntentAction`); every item has all three, so a later item needs no new rule. The
menu's row tap uses TOGGLE: `ai.amberx.phoneconnect.overlay.CALL_RECORD_TOGGLE`,
`ai.amberx.phoneconnect.overlay.BG_VIDEO_TOGGLE`, `ai.amberx.phoneconnect.overlay.BG_AUDIO_TOGGLE`. `MENU_OPEN` is the
one action that is not an item verb. These are action names, fixed here; the app's package stays
`ai.amberx.axf.phoneconnect`.

**Voice** (`VOICE`, `matchVoice`): each command has its spoken lines ("mute my mic", "record this call", "start
background video", "stop background audio", "open the overlay menu"). The match is the exact line after tidying; a
bare "record" or "stop" starts and stops nothing.

## Settings (Phone Connect)

Every value a recorder has is one row in the engine's `SETTINGS` catalog, so the menu's settings, the stored shape, the
validator and the per-recording command overrides are all read from one place — adding a row is the only change needed
to add a setting.

| Key | Values | Default |
| --- | --- | --- |
| `phoneConnect.overlayMenu.items` | a list of `{ id, shown }`: the order of the rows and which show | the four items, all shown |
| `phoneConnect.overlayMenu.callRecord.mode` | `both-sides` · `speaker-mic` | `both-sides` |
| `phoneConnect.overlayMenu.bgVideo.camera` | back · front | back |
| `phoneConnect.overlayMenu.bgVideo.quality` | `720p` · `1080p` · `4k` (resolution) | `1080p` |
| `phoneConnect.overlayMenu.bgVideo.fps` | 24 · 30 · 60 | 30 |
| `phoneConnect.overlayMenu.bgVideo.bitrate` | auto · low · high (quality) | auto |
| `phoneConnect.overlayMenu.bgVideo.orientation` | auto · portrait · landscape | auto |
| `phoneConnect.overlayMenu.bgVideo.recordMic` | true · false (record the mic with the video) | true |
| `phoneConnect.overlayMenu.bgVideo.saveLocation` | `media-drop` | `media-drop` |
| `phoneConnect.overlayMenu.bgVideo.maxLength` | off · 5m · 15m · 30m · 1h (split long recordings) | off |
| `phoneConnect.overlayMenu.bgAudio.micToo` | true · false ("Record my mic too") | true |
| `phoneConnect.overlayMenu.bgAudio.quality` | low · high (bitrate) | high |
| `phoneConnect.overlayMenu.bgAudio.format` | `m4a` · `wav` · `opus` | `m4a` |
| `phoneConnect.overlayMenu.bgAudio.saveLocation` | `media-drop` | `media-drop` |
| `phoneConnect.overlayMenu.bgAudio.maxLength` | off · 15m · 30m · 1h (split long recordings) | off |

`saveLocation` is `media-drop` on both recorders today (every recording lands in Media Drop); the value list stays open
for later destinations. `normSettings` fills the defaults, keeps the stored order, appends any registered item the list
lacks (so a new option shows up without a migration) and keeps a row for an id it does not know. It reads the nested
object or the flat keys. `menuRows(settings, state)` is the list the menu draws.

## Decisions made here

- `both-sides` is the default call-record mode: our own helper captures both sides with no outside app, which is what
  Brett asked for; `speaker-mic` stays as the no-helper fallback.
- Background video and background audio each carry their own settings (camera, resolution, fps, bitrate, orientation,
  mic, save location, max length / split for video; quality, format, save location, max length / split, plus the mic
  track for audio), every one a `SETTINGS` row read generically.
- Remote recorder starts are `confirm`; stops are `allow`.
- `call-record` and `bg-audio` exclude each other; `bg-video` does not.
- `bgAudio.micToo` defaults on for the menu item only. The Audio Output Recorder's own switch stays opt-in for a
  recording started any other way.
- `MENU_OPEN` was added as an intent action so `overlay.menu.open` has one.

## Ports

- Android twin of the validator: deferred. The gap line for PORTING.md (to be added there by the build's lander, not
  by this step): "overlay-menu@1: Kotlin twin of `framework/core/overlay-menu.mjs` (normState, validateState, plan,
  applyEvent, intentAction) deferred; the phone app reads `framework/schemas/overlay-menu.json` and replays
  `framework/spec/fixtures/overlay-menu.json` until it lands."
- Python (the console plugin's server) reads the snapshot for the names and replays the fixture.
