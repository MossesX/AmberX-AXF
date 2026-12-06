package ai.amberx.phoneconnect.callrecord

import android.content.Context
import android.content.Intent

/**
 * Overlay menu item `call-record` (overlay-menu@1): its live state and the STATE broadcast every change sends.
 * States: off | starting | on | error | unavailable. The broadcast stays inside the app (package-scoped).
 */
object CallRecordState {
    const val ITEM = "call-record"
    const val ACTION_STATE = "ai.amberx.phoneconnect.overlay.STATE"
    const val EXTRA_ITEM = "item"
    const val EXTRA_STATE = "state"
    const val EXTRA_REASON = "reason"
    const val EXTRA_FILE = "file"
    const val EXTRA_SINCE = "since"
    const val EXTRA_MODE = "mode"

    const val OFF = "off"
    const val STARTING = "starting"
    const val ON = "on"
    const val ERROR = "error"
    const val UNAVAILABLE = "unavailable"

    @Volatile var state: String = OFF; private set
    @Volatile var reason: String = ""; private set
    @Volatile var file: String = ""; private set
    @Volatile var since: Long = System.currentTimeMillis(); private set
    @Volatile var mode: String = CallRecordPrefs.MODE_SPEAKER_MIC; private set

    val running: Boolean get() = state == ON || state == STARTING

    /** Records the new state and tells the overlay menu and the console link (OverlayStateReporter). */
    fun set(ctx: Context, newState: String, newReason: String, newFile: String = "", newMode: String = mode) {
        if (newState != state) since = System.currentTimeMillis()
        state = newState; reason = newReason; file = newFile; mode = newMode
        ctx.sendBroadcast(Intent(ACTION_STATE).setPackage(ctx.packageName)
            .putExtra(EXTRA_ITEM, ITEM).putExtra(EXTRA_STATE, newState).putExtra(EXTRA_REASON, newReason)
            .putExtra(EXTRA_FILE, newFile).putExtra(EXTRA_SINCE, since).putExtra(EXTRA_MODE, newMode))
    }
}

/** Settings key `phoneConnect.callRecord.mode`: speaker-mic (default) or open-samsung-recorder. */
object CallRecordPrefs {
    const val KEY_MODE = "phoneConnect.callRecord.mode"
    const val MODE_SPEAKER_MIC = "speaker-mic"
    const val MODE_SAMSUNG = "open-samsung-recorder"
    private val MODES = setOf(MODE_SPEAKER_MIC, MODE_SAMSUNG)

    /** An explicit `mode` extra (console or voice) wins over the saved setting; anything unknown falls back to speaker-mic. */
    fun mode(ctx: Context, override: String? = null): String {
        override?.takeIf { it in MODES }?.let { return it }
        for (name in listOf("${ctx.packageName}_preferences", "phoneConnect", "phone-connect")) {
            val v = runCatching { ctx.getSharedPreferences(name, Context.MODE_PRIVATE).getString(KEY_MODE, null) }.getOrNull()
            if (v != null && v in MODES) return v
        }
        return MODE_SPEAKER_MIC
    }
}
