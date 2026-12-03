# Feature catalog: Family safety

Six features the wizard offers under **Family safety**. Each `<id>.json` is one catalog entry; its Kotlin/Compose
sources live in `gen/templates/features/safety/<id>/`.

| id | What it adds | Needs |
|---|---|---|
| `parent-link` | Links a parent phone and a child phone with a one-time code; the private safety channel between them | `push-relay` |
| `family-consent` | The setup consent screen and the consent record every monitoring feature checks | – |
| `monitoring-indicator` | The notice (status bar, lock screen, in-app banner) shown whenever location, speed or the microphone is monitored | `family-consent` |
| `mic-listen-in` | Live microphone to a linked parent, as a foreground service of type `microphone` | `family-consent`, `monitoring-indicator`, `parent-link`, `e2e-encryption` |
| `remote-alarm` | A parent sounds a loud alarm on the child's phone (and connected car or speaker) | `parent-link`, `family-consent` |
| `emergency-contacts` | Alert emergency contacts by text or pre-recorded voice call with location and reason | `parent-link`, `family-consent` |

## The safety rules the templates enforce

These are in code, not only in the catalog, so a generated app keeps them whatever the wizard project says.

1. **Consent first.** `ConsentStore.allows(capability)` is false until both the person using the phone and their
   parent have agreed on that phone, for the current consent version, to that exact capability. Nothing is pre-ticked.
   A capability the wizard does not ask about can never be allowed.
2. **No monitoring without the notice.** Monitoring starts only through `Monitoring.begin(context, kind, watcher)`.
   It refuses without consent, and refuses when the notice cannot be seen (notifications off). The notice is ongoing,
   public on the lock screen, has no close button and is re-posted if swiped away.
3. **The microphone needs everything.** `ListenRules.refusal` must return null: linked parent, consent, visible
   notice, microphone permission, end-to-end encryption, no other session. The service's foreground notification *is*
   the monitoring notice. All of it is re-checked every second; any failure ends the session and tells the parent why.
4. **Only linked people are heard.** `SafetyChannel` drops every message whose sender is not on this phone's link
   list, and parent-only commands check `SafetyChannel.fromParent`. Commands older than two minutes are dropped, so an
   alarm or listen request never fires late.
5. **Withdrawal is immediate.** Withdrawing consent, removing the link or turning notifications off stops monitoring.

Location and speed features (category Location) show the same notice by calling
`Monitoring.begin(context, MonitoringKind.LOCATION | SPEED, parentName)` when a linked parent starts watching and
`Monitoring.end` when they stop; add `family-consent` and `monitoring-indicator` to their `requires` when they are
used for parent monitoring.

## Entry fields

The entries use the same fields as the other categories (`id`, `label`, `category`, `icon`, `summary`,
`description`, `tags`, `voice.phrases`, `libraries`, `gradleDeps`, `permissions`, `manifest`, `requires`, `suggests`,
`conflicts`, `config`, `provides`, `screens`, `dataSources`, `shell`, `templateDir`, `template.files`), plus:

| Field | Meaning |
|---|---|
| `consent` | `required` (needs a current consent record), `capability` (`location`, `speed`, `microphone`, `alarm`, `emergency`, or null), `summary`, `whoActs`, `withdraw`, and where relevant `indicator`, `enforces`, `record`, `thirdParties`. The review step shows it. |
| `policy` | Google Play and legal notes for the review step: what to declare in Play Console and what to have checked. |
| `entry` | How the generated app wires the feature: `start` call(s) after sign-in, `after` (features to start first), and optional `gate`, `wrap` and `overlay` composables for the app host. |
| `manifest.metaData` | Application meta-data. `monitoring-indicator` declares `isMonitoringTool`, which Google Play requires for apps that monitor a child. |

## App host wiring

```kotlin
// after sign-in, once the relay is running
ParentLink.start(context); ListenIn.start(context); RemoteAlarm.start(context)
EmergencyContacts.load(context); ChildLocator.start(context)

// around the app content
WithMonitoringBanner {
    ConsentGate(required = LinkStore.state.value.role == FamilyRole.CHILD) { AppContent() }
}
AlarmOverlay()
```

## Template placeholders

`{{package}}`, `{{packagePath}}` and `{{config.<id>}}` (a Kotlin literal: strings quoted, numbers and booleans bare),
as in the other categories. Sources go to `app/src/main/kotlin/{{packagePath}}/features/safety/<area>/`, unit tests
(`*Test.kt`, pure JVM, JUnit 4) to `app/src/test/kotlin/…`. `AndroidManifest.fragment.xml` in a template folder is
merged into the app manifest.

## Limits worth knowing

- **Voice calls** go through a voice gateway you run (`voiceGatewayUrl`): Android apps cannot play audio into a phone
  call. The gateway receives a multipart POST with `to`, `text`, `reason`, `lat`, `lon` and the optional `audio` file.
  Without a gateway, alerts go out as texts.
- **Direct SMS** needs `SEND_SMS`, which Google Play restricts. The default opens the messaging app with the alert ready.
- **Listen in from a closed app** always asks with a notification: Android 14 and later refuse a microphone service
  started in the background without a tap.
- **Pairing** is confirmed by the parent on screen. With End-to-end encryption picked, compare safety numbers after
  linking to rule out a tampered relay.
