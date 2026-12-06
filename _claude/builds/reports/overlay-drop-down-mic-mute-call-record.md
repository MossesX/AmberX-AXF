# Overlay drop-down: mic mute, call record, background video and audio recorders

Build `overlay-drop-down-mic-mute-call-record` (Pipeline 2.0, 11 steps, Opus). Report written by step s11 on Dec 6 2026.
Brett asked for this by voice on Dec 5 2026: "I need a microphone mute button and a call recorder button on my overlay.
When I press the overlay, it drops down with a mute button and a call record button and some other options, like a
background video recorder and a background audio recorder that will record with the screen off." "I wanted to record
the mic and the media."

## For Brett, in short

- Tap the bubble on the phone and a menu drops down with four rows: Mute mic, Record call, Background video and
  Background audio. You can add more rows later without any migration.
- **Call recording, plainly:** on the S26 Ultra Android does not give any ordinary app the phone call's audio, and
  screen recorders leave it out too. That is why Samsung's screen recorder didn't catch your call. So the button can do
  one of two things:
  1. **Speaker + mic** (the default): it records your voice, and it records the other person **only while the call
     is on speaker**. On earpiece, headset or Bluetooth it records only you, and the row shows `speaker-off`. It
     sounds like a room recording, and the file is ours.
  2. **Open Samsung's recorder**: it brings the call screen forward so you can tap Samsung's own Record button, which
     records both sides. This only works where your firmware has that button. We can't press it for you, can't see
     whether it's recording, and the file stays in Samsung's Recordings.
- Screen-off recording works, but always with a notification showing. That is Android's rule. The notification has
  a Stop button.
- Background audio uses the Audio Output Recorder you already have, in its "Record my mic too" mode, so you get your
  mic and what the phone plays together. For the overlay this mode is on by default.
- None of the phone app has been compiled on the server, because the server has no Android toolchain. CI builds the
  APK. The known gaps below include **two crashes that will happen on the phone** (background video and background
  audio) unless the manifest names are fixed before the APK ships.

## What was built, per item

Contract (s1): `overlay-menu@1`, with the engine in `framework/core/overlay-menu.mjs`, the schema snapshot in
`framework/schemas/overlay-menu.json`, the spec in `framework/spec/OVERLAY-MENU.md` and the fixture and check in
`framework/spec/`. It fixes the item ids, the five states (`off · starting · on · error · unavailable`), the reason
words, the ten commands with their policies and intent actions, the settings keys, the voice lines and the call-record
wording that the phone and the console both show.

| # | Item | Phone (AmberX Android, `apps/phone-connect`) | Console |
| --- | --- | --- | --- |
| 1 | **Mic mute** (`mic-mute`) | s3 `micmute/`: `MicMuteController` mutes the system capture mic (`AudioManager.setMicrophoneMute`) and the app's own capture through `CaptureGate`. Playback volume is never touched. Unmute restores whatever mute the phone had before. The wanted state is re-asserted when the screen turns on or off, or when the system lifts it. Unit test: `MicMuteRulesTest`. | `overlay.mic.mute · unmute · toggle` |
| 2 | **Call record** (`call-record`) | s4 `callrecord/`: `CallRecordService`, a microphone foreground service with a Stop action. `speaker-mic` turns the speaker on and records the mic to `Call - <date>.m4a`, then hands the file to the recorder's Uploader. `open-samsung-recorder` brings up the in-call screen, or reports `unavailable`. | `overlay.call-record.start · stop`, with an optional `mode` (confirm policy) |
| 3 | **Background video** (`bg-video`) | s5 `bgvideo/`: `BackgroundVideoService`, a camera\|microphone foreground service with an elapsed-time notification and a Stop action. It uses Camera2 + MediaRecorder and writes 30-minute parts without reopening the camera. It refuses to start when the app is not in front. | `overlay.bg-video.start · stop`, with an optional `camera` and `quality` (confirm policy) |
| 4 | **Background audio** (`bg-audio`) | s6 `bgaudio/BgAudioReceiver` drives the **existing** `RecordService` and does not add a second recorder. The two-track mode was ported back (`TwoTrack.kt`: L = mic, R = playback, one timeline). The recorder got its own LOW notification channel with a Stop action and the mediaProjection\|microphone service type. When Android ends the projection, a two-track recording keeps the mic going. | `overlay.bg-audio.start · stop` (confirm policy). The command can never carry `mic`/`micToo`. |
| 5 | **Room for more** | s2 `overlaymenu/`: an open item registry. Rows are drawn from `phoneConnect.overlayMenu.items`, and each tap fires `ai.amberx.phoneconnect.overlay.<ITEM>_TOGGLE`. A new option is one registry entry, with no new intent rule. | Settings keep unknown item ids (`normSettings`) |

The drop-down itself (s2): `overlay/OverlayBubble` is a draggable bubble that is shown while the Phone Connect link
is up. A press drops the menu down, showing each row's live state. `overlaymenu/sync/OverlayCommandReceiver` adds the
`overlay.*` commands to the watch's existing command registry, so commands arrive over the same Phone Connect link
with no new transport. `OverlayStateReporter` posts the whole menu state to
`POST /api/plugins/phone-connect/overlay-menu/state` using the device token and the AXPP header, then applies the
settings the console sends back. The manifest registers every item's component and adds CAMERA,
FOREGROUND_SERVICE_CAMERA/MICROPHONE, WAKE_LOCK and MODIFY_AUDIO_SETTINGS.

Console (s7–s10 had not pushed when this report was written, so the lines below follow their briefs. Check them
against the merged branch.):

- **API (s7):** `server/overlay_menu.py` is mounted from the plugin's server entry under
  `/api/plugins/phone-connect/overlay-menu`. Its routes are:
  - `GET` returns the items with live state.
  - `GET` and `PUT` `settings`.
  - `POST state` comes from the phone and needs paired-phone auth.
  - `POST command` queues on the existing Phone Connect channel. When there is no phone it returns a plain
    "phone offline" error.
  - `GET capabilities` returns the call-record statement.

  State and settings are axf-data rows (data-store@1).
- **Console screen (s8):** `web/OverlayMenuView.tsx` and `overlay-menu.css` show the four items with live state,
  start/stop or mute/unmute buttons, the last file and since, the phone's online state and the call-record note. It
  uses framework controls and tokens only. The action row is `role="toolbar"`. Each button and row is a console-control
  target. The view went to UI Review with three look options (`assets/overlay-menu.choices.json`).
- **Settings (s9):** Settings → Plugins → Phone Connect → **Overlay menu** covers row order and visibility (unknown
  ids are kept), the call-record mode with its plain line, the background-video camera and quality, and "Record my mic
  too" (on by default). Every setting has a level and a console-control address.
- **Voice, MCP and CLI (s10):** `plugin.json` declares the ten commands plus `overlay.menu.status`, with voice phrases
  ("mute my mic", "record this call", "start the background video recorder", "record audio in the background"). They
  become console actions and MCP tools named `phone-connect_overlay_*`. The CLI is
  `apps/console-web/plugins/phone-connect/overlay-menu.mjs` (`status | mute | unmute | call-record start|stop |
  bg-video start|stop | bg-audio start|stop`).
- **Tests (s11):** see the next section.

### "Mute button on the console overlay" is this button

The plan item **"Mute button on the console overlay"** was built here as the **same button**. There is one item
(`mic-mute`), one state and one set of commands (`overlay.mic.mute · unmute · toggle`). It is the same whether it is
pressed in the phone's drop-down, on the console screen, by voice, through MCP or from the CLI. Nothing else needs to
be built for that item, and it can be closed against this build.

## What call record can and cannot record (S26 Ultra)

> Apps cannot get the call stream on the S26 Ultra. Android keeps both sides of a phone call for system apps, and
> screen or media capture leaves call audio out, which is why Samsung's screen recorder missed your call. The Record
> call button records **your voice, plus the other side only while the call is on speaker**. If your firmware has
> Samsung's in-call recorder, the button can instead **open Samsung's recorder** for you to tap. That records both
> sides, but the file stays in Samsung's Recordings and we can't see or start it.

What is not offered: tapping the call stream directly, recording a call through screen or media capture, and an
accessibility-service route. These are recorded in the contract (`CALL_RECORD`), the strings in
`strings_callrecord.xml`, the console's `GET …/capabilities` and the settings line, all with the same wording.

Still to check on the device: whether this firmware shows Samsung's Record button during a call, and whether Android
keeps the mic open to our service during a speakerphone call. If it silences the mic, `speaker-mic` reports
`error · busy`.

## Recording with the screen off

`call-record`, `bg-video` and `bg-audio` each run as a **foreground service with a visible notification** that has a
Stop action. Android keeps the camera and microphone available only while that service runs, and there is no hidden
recording. The service types are: microphone for call record, camera\|microphone for background video and
mediaProjection\|microphone for background audio. A recorder started remotely (console, API, voice) while the phone
is in a pocket may be refused by Android. In that case the item goes to `error · needs-phone-tap`, and the phone posts
a notification whose tap starts the recording. Background audio also needs Android's own capture prompt answered on
the phone for each recording (`consent-required`).

## Background audio reuses the Audio Output Recorder

Background audio is the existing Audio Output Recorder (`recorder@1`, `RecordService`) in its two-track
**"Record my mic too"** mode. That gives the mic and the media together on one timeline. No second recorder was
built. The overlay item turns the mode on by default (`phoneConnect.overlayMenu.bgAudio.micToo`, default true). The
recorder's own switch stays opt-in for recordings started any other way. The mic track is Brett's setting only: no
command can carry `mic` or `micToo`. With the setting off, the recording runs media-only with the caution `media-only`.

## Android: what CI must compile

There is no Gradle or Android SDK on the VPS, so none of the Kotlin from s2–s6 has been compiled. CI's Android job
runs `gradle :app:testDebugUnitTest :app:assembleDebug` in `apps/phone-connect` (step "Build Phone Connect") and must
compile:

- `src/main/java/ai/amberx/phoneconnect/{overlay,overlaymenu,overlaymenu/sync,connect}/*` (s2)
- `src/main/java/ai/amberx/phoneconnect/micmute/*`, plus the unit test `src/test/.../micmute/MicMuteRulesTest.kt` (s3)
- `src/main/java/ai/amberx/phoneconnect/callrecord/*` and `res/values/strings_callrecord.xml` (s4)
- `src/main/java/ai/amberx/phoneconnect/bgvideo/*` and `res/values/strings_bgvideo.xml` (s5)
- `src/main/kotlin/ai/amberx/axf/phoneconnect/{bgaudio,recorder}/*` (s6)
- the merged `AndroidManifest.xml` (s2)

The APK is the CI artifact `phone-connect-debug.apk`. If the Android job is red, the phone side has not shipped,
whatever the console shows.

## Ports

**Kotlin validator twin: a deferred PORTING gap.** Under this build's rules there is no new Kotlin port. The line for
`framework/spec/PORTING.md` is:

> overlay-menu@1: Kotlin twin of `framework/core/overlay-menu.mjs` (normState, validateState, plan, applyEvent,
> intentAction) deferred; the phone app reads `framework/schemas/overlay-menu.json` and replays
> `framework/spec/fixtures/overlay-menu.json` until it lands.

The lander adds this line to PORTING.md, because no step of this build owns that file. The console's Python side
reads the snapshot for its names.

## Checks to run

```sh
node framework/spec/check-overlay-menu.mjs                      # engine vs fixture, snapshot current
node framework/cli/check-theme.mjs                              # tokens only, no literals, no var() fallbacks
node framework/cli/check-controls.mjs                           # framework controls only
node framework/cli/check-toolbars.mjs                           # role="toolbar" + aria-label on the action row
node framework/cli/check-console-control.mjs                    # every button/row/setting registers its target
node framework/spec/check-json-data-writes.mjs                  # state/settings go through data-store@1, no JSON files
node framework/cli/plugin-lifecycle.mjs check phone-connect     # removable plugin: install/uninstall, nothing outside its folder
python apps/console-web/plugins/phone-connect/test_overlay_menu.py   # API routes (s11)
node apps/console-web/plugins/phone-connect/overlay-menu.test.mjs    # CLI mapping vs a mocked console (s11)
python apps/console-web/plugins/phone-connect/test.py                # the plugin's existing self-test still green
```

### The s11 tests

- `test_overlay_menu.py` drives the real plugin routers in a throwaway data dir and pairs a test phone the same way
  `test_server.py` does. It covers:
  - `GET` items in registry order
  - `GET` capabilities (speaker, cannot, voice, Samsung, notification)
  - the plain "phone offline" error before pairing and after revoke
  - the settings defaults and a `PUT`/`GET` round trip that keeps an unknown id (`flashlight`) in place, appends the
    registered items the list lacked and refuses a bad mode
  - `POST state`, which the console token and a wrong device token are refused and the paired phone succeeds, and
    which keeps a phone-reported unknown item and refuses a state word outside the contract
  - every one of the ten commands, each queued and handed to the phone once as its own tool. Confirm-policy starts
    are retried with an `approvalId` if the server asks.
  - `mode` passed through, plus refusals of an unknown command, `micToo` and a bad mode

  Names come from `framework/schemas/overlay-menu.json`.
- `overlay-menu.test.mjs` runs the real CLI as a child process against a local mock server. It checks:
  - `status` maps to `GET /overlay-menu`, and each action line to `POST /overlay-menu/command` with its command
  - the Bearer token comes from the environment
  - command names equal `COMMAND_NAMES` from `framework/core/overlay-menu.mjs`
  - `mic`/`micToo` are never sent
  - bad lines exit non-zero and send nothing
  - an offline answer (409, or `ok:false` in a 200) exits non-zero and says "offline"
- Both tests print `SKIPPED` and exit 0 on a branch where their subject file (`server/overlay_menu.py` or
  `overlay-menu.mjs`) has not landed yet. They only do real checks once the lander has merged s7 and s10.
- Smoke-run while writing them. The CLI test passed 74 checks against a stub CLI built from the s10 brief. The route
  test's harness (load the entry, pair, hello) ran clean, and its route checks failed against an empty
  `overlay_menu.py` stub, as they should. Neither test has been run against the real s7 and s10 code, which was not
  pushed when s11 ran. They must pass on the merged branch.

## Known gaps

The first three were found while reading the pushed s2–s6 branches. Each needs a fix before the APK is called done.

1. **Two manifest names do not match their classes, so the phone will crash.** The manifest (s2) declares
   `ai.amberx.phoneconnect.bgvideo.BackgroundVideoService` and `ai.amberx.phoneconnect.bgaudio.BgAudioReceiver`. The
   classes are actually `ai.amberx.axf.phoneconnect.bgvideo.BackgroundVideoService` (s5, which also sits under
   `java/ai/amberx/phoneconnect/`) and `ai.amberx.axf.phoneconnect.bgaudio.BgAudioReceiver` (s6). `assembleDebug`
   does not run lint, so CI may pass while the phone throws ClassNotFound on the first Background video or Background
   audio tap. The fix is to make the manifest and the packages agree. One package for the overlay code is best: s2–s4
   use `ai.amberx.phoneconnect.*`, while the app namespace and s5/s6 use `ai.amberx.axf.phoneconnect.*`.
2. **The phone code uses settings keys and state words that differ from the contract.**
   - s5 reads `phoneConnect.bgVideo.camera`/`.quality` with `low|medium|high|max`, but the contract has
     `phoneConnect.overlayMenu.bgVideo.*` with `720p|1080p|4k`.
   - s6 reads `phoneConnect.bgAudio.micToo`, but the contract has `phoneConnect.overlayMenu.bgAudio.micToo`.
   - s6 broadcasts `idle|starting|recording|stopping|error`, and `OverlayMenuState.set` (s2) drops unknown words. So
     the Background audio row would never show `on` unless those words are mapped to `off|starting|on|error`.

   As a result, settings saved in the console would not reach these two recorders, and the bg-audio state would not
   reach the console.
3. **`overlay-menu@1` is not in phone-connect@1's closed capability list.** A phone hello that lists it fails
   validation. The phone app (s2) does not list it today, so nothing breaks now, but the contract's "the phone reports
   the capability `overlay-menu@1`" cannot happen yet. The fix belongs in `framework/core/phone-connect.mjs` with its
   fixture. The s11 test pairs without that capability for this reason.
4. **Mic mute during a call:** `mic-mute` does not promise to mute the call itself, because that is the Phone app's
   mute button. `setMicrophoneMute` needs MODIFY_AUDIO_SETTINGS, which s2 added to the manifest. Without it, the row
   shows `unavailable`.
5. **Remote recorder starts** may be refused by Android when the phone is not in front (`needs-phone-tap`). Background
   audio needs the capture prompt answered on the phone each time. This is Android's rule and is not fixable in code.
6. **Not compiled locally:** see "Android: what CI must compile".
7. **Kotlin validator twin:** deferred (see Ports). The PORTING.md line is left to the lander.
8. **Device checks still open:** whether Samsung's in-call Record button is present on this firmware, and whether the
   mic stays open to the app during a speakerphone call.
