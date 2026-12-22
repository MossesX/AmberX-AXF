package ai.amberx.phoneconnect.callrecord

import android.accessibilityservice.AccessibilityService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import org.json.JSONObject

/**
 * The AmberX call-capture helper (overlay-menu@1 `callRecord.modes.both-sides`): the piece Record call needs to record
 * a call without the speakerphone and without another app.
 *
 * Why an accessibility service: during a phone call Android silences the microphone for ordinary apps, so a plain
 * recorder gets nothing but zeros. Android keeps the microphone open for an app that runs an enabled accessibility
 * service, so with this helper switched on [CallRecordService] keeps hearing the call: Brett's voice directly and the
 * other person as the phone itself plays them. It is the same route the call-recorder apps on the Play Store use; the
 * raw call stream stays reserved for system apps and is never touched.
 *
 * What it does not do: it asks for no window content and no events (see res/xml/call_capture_helper.xml), reads
 * nothing on screen and performs no gestures. It only has to be switched on. Brett switches it on himself in Android
 * settings → Accessibility → Installed apps → "Phone Connect call capture"; no app can switch it on for him.
 *
 * How well the far side comes through depends on the phone's firmware; when the recording goes silent during a call
 * the item reports the caution `far-side-dropped` and says so on the phone.
 */
class CallCaptureHelper : AccessibilityService() {
    override fun onServiceConnected() {
        super.onServiceConnected()
        connected = true
        CallRecordState.helperChanged(this)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        connected = false
        CallRecordState.helperChanged(this)
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        connected = false
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit // no events are asked for
    override fun onInterrupt() = Unit

    companion object {
        /** Android bound the helper in this process (it is on and running). */
        @Volatile var connected: Boolean = false
            private set

        /** Brett switched the helper on in Android's accessibility settings (it may still be starting). */
        fun enabled(ctx: Context): Boolean {
            if (connected) return true
            val me = ComponentName(ctx.packageName, CallCaptureHelper::class.java.name)
            val on = runCatching { Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) }.getOrNull() ?: return false
            return on.split(':').any { ComponentName.unflattenFromString(it) == me }
        }

        /** Opens Android's accessibility settings, where the helper is switched on; false when the screen could not open. */
        fun openSettings(ctx: Context): Boolean = runCatching {
            ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
        }.getOrDefault(false)

        /** What the console is told about the helper (capabilityState `call-capture@1`). */
        fun state(ctx: Context): JSONObject = JSONObject().put("helper", enabled(ctx)).put("connected", connected)
            .put("mode", CallRecordPrefs.mode(ctx))
    }
}
