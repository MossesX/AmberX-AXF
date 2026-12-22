package ai.amberx.phoneconnect.callrecord

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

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
    /** The contract's reason word for the console (no-call, helper-off, speaker-off, …); the reason stays the sentence. */
    const val EXTRA_WORD = "word"

    const val OFF = "off"
    const val STARTING = "starting"
    const val ON = "on"
    const val ERROR = "error"
    const val UNAVAILABLE = "unavailable"

    @Volatile var state: String = OFF; private set
    @Volatile var reason: String = ""; private set
    @Volatile var file: String = ""; private set
    @Volatile var since: Long = System.currentTimeMillis(); private set
    @Volatile var mode: String = CallRecordPrefs.MODE_BOTH_SIDES; private set

    @Volatile var word: String = ""; private set

    val running: Boolean get() = state == ON || state == STARTING

    private val main = Handler(Looper.getMainLooper())

    /**
     * "Not now" is not "never": a press with no call up, or with the helper off, answers `unavailable` with its reason,
     * and a little later the item is `off` again. The console greys out an unavailable item, so without this one early
     * press would leave Record call greyed out there until the app restarted.
     */
    fun unavailableForNow(ctx: Context, reason: String, mode: String, word: String) {
        val app = ctx.applicationContext
        set(app, UNAVAILABLE, reason, newMode = mode, word = word)
        main.removeCallbacksAndMessages(null)
        main.postDelayed({ if (state == UNAVAILABLE && this.word == word) set(app, OFF, "") }, SHOWN_MS)
    }

    private const val SHOWN_MS = 20_000L

    /** The helper was switched on or off: an item that was waiting on it (`helper-off`) is ready again. */
    fun helperChanged(ctx: Context) {
        if (state == UNAVAILABLE && word == "helper-off" && CallCaptureHelper.enabled(ctx)) set(ctx, OFF, "")
    }

    /** Records the new state and tells the overlay menu and the console link (OverlayStateReporter). */
    fun set(ctx: Context, newState: String, newReason: String, newFile: String = "", newMode: String = mode, word: String = "") {
        if (newState != state) since = System.currentTimeMillis()
        state = newState; reason = newReason; file = newFile; mode = newMode; this.word = word
        ctx.sendBroadcast(Intent(ACTION_STATE).setPackage(ctx.packageName)
            .putExtra(EXTRA_ITEM, ITEM).putExtra(EXTRA_STATE, newState).putExtra(EXTRA_REASON, newReason)
            .putExtra(EXTRA_FILE, newFile).putExtra(EXTRA_SINCE, since).putExtra(EXTRA_MODE, newMode).putExtra(EXTRA_WORD, word))
    }
}

/**
 * How Record call records (overlay-menu@1 `callRecord.mode`, the console's setting `phoneConnect.overlayMenu.callRecord.mode`):
 * `both-sides` (default: our own call-capture helper, [CallCaptureHelper]) or `speaker-mic` (the fallback that needs no
 * helper). `open-samsung-recorder` is still understood from an older saved setting.
 */
object CallRecordPrefs {
    const val KEY_MODE = "phoneConnect.overlayMenu.callRecord.mode"
    /** The key the first build of this item read; the console never wrote it. Read as a fallback only. */
    private const val KEY_MODE_OLD = "phoneConnect.callRecord.mode"
    const val MODE_BOTH_SIDES = "both-sides"
    const val MODE_SPEAKER_MIC = "speaker-mic"
    const val MODE_SAMSUNG = "open-samsung-recorder"
    private val MODES = setOf(MODE_BOTH_SIDES, MODE_SPEAKER_MIC, MODE_SAMSUNG)

    /** An explicit `mode` extra (console or voice) wins over the saved setting; anything unknown falls back to both-sides. */
    fun mode(ctx: Context, override: String? = null): String {
        override?.takeIf { it in MODES }?.let { return it }
        for (key in listOf(KEY_MODE, KEY_MODE_OLD)) for (name in listOf("${ctx.packageName}_preferences", "phoneConnect", "phone-connect")) {
            val v = runCatching { ctx.getSharedPreferences(name, Context.MODE_PRIVATE).getString(key, null) }.getOrNull()
            if (v != null && v in MODES) return v
        }
        return MODE_BOTH_SIDES
    }
}
