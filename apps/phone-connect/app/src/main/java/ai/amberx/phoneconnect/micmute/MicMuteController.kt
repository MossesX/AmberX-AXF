package ai.amberx.phoneconnect.micmute

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Build
import android.util.Log

/**
 * Mutes the owner's microphone only: the system uplink / capture mic ([AudioManager.setMicrophoneMute]) and the
 * app's own capture sessions ([CaptureGate]). Media and call playback volumes are never read or changed.
 *
 * The wanted state is kept in preferences, so it outlives the process; while muted the controller watches the
 * screen turning off / on and the system's mic-mute change broadcast and puts the mute back if the phone lifts it.
 * Unmute restores the mic mute the phone had before the overlay muted it.
 *
 * After every change it sends the app-local broadcast [MicMuteRules.ACTION_STATE] with
 * `item=mic-mute`, `state=on|off|error` and a plain `reason`.
 *
 * Changing the mic mute needs `android.permission.MODIFY_AUDIO_SETTINGS` (a normal, install-time permission). Without
 * it Android ignores the request silently; the controller checks for it and reports `error` / unavailable.
 */
class MicMuteController private constructor(private val ctx: Context) {
    private val audio: AudioManager? = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private var watching = false

    /** Whether the owner asked for the mic to be muted (the overlay's mute button state). */
    val desired: Boolean get() = prefs.getBoolean(KEY_DESIRED, false)

    /** The mic mute the system reports right now; null when it can't be read. */
    fun systemMuted(): Boolean? = runCatching { audio?.isMicrophoneMute }.getOrNull()

    fun toggle(): MicMuteRules.Report = set(!desired)

    fun mute(): MicMuteRules.Report = set(true)

    fun unmute(): MicMuteRules.Report = set(false)

    /** Handles an overlay action; null when [action] is not a mic mute action. */
    fun handle(action: String?): MicMuteRules.Report? =
        MicMuteRules.wanted(action, desired)?.let { set(it) }

    @Synchronized
    fun set(mute: Boolean): MicMuteRules.Report {
        if (mute && !desired) {
            // remember what unmute restores
            prefs.edit().putInt(KEY_BEFORE, if (systemMuted() == true) 1 else 0).apply()
        }
        val target = if (mute) true else MicMuteRules.restoreTo(restoreValue())
        val permitted = permitted()
        if (permitted) {
            runCatching { audio?.isMicrophoneMute = target }
                .onFailure { Log.w(TAG, "setMicrophoneMute refused", it) }
        }
        val actual = systemMuted()
        val report = if (mute) MicMuteRules.report(true, permitted, actual)
        else MicMuteRules.unmuteReport(target, permitted, actual)

        // The app's own capture sessions follow the button even when the phone refuses the system mic mute, and the
        // wanted state is the owner's press either way (the next toggle undoes it).
        CaptureGate.set(mute)
        if (mute) {
            prefs.edit().putBoolean(KEY_DESIRED, true).apply()
            startWatch()
        } else {
            prefs.edit().putBoolean(KEY_DESIRED, false).remove(KEY_BEFORE).apply()
            stopWatch()
        }
        publish(report)
        return report
    }

    /** Re-applies the wanted state after the process restarts (call from the app or the watch service start). */
    fun resume() {
        CaptureGate.set(desired)
        if (desired) {
            startWatch()
            reassert()
        }
    }

    /** Sends the current state to the overlay without changing anything. */
    fun announce(): MicMuteRules.Report {
        val actual = systemMuted()
        val report = if (desired) MicMuteRules.report(true, permitted(), actual)
        else MicMuteRules.Report(MicMuteRules.STATE_OFF, "microphone live")
        publish(report)
        return report
    }

    private fun restoreValue(): Boolean? = when (prefs.getInt(KEY_BEFORE, -1)) {
        1 -> true
        0 -> false
        else -> null
    }

    private fun permitted(): Boolean =
        audio != null &&
            ctx.checkSelfPermission(Manifest.permission.MODIFY_AUDIO_SETTINGS) == PackageManager.PERMISSION_GRANTED

    @Synchronized
    private fun reassert() {
        val actual = systemMuted()
        if (!MicMuteRules.shouldReassert(desired, actual) || !permitted()) return
        runCatching { audio?.isMicrophoneMute = true }
        val report = MicMuteRules.report(true, true, systemMuted())
        Log.i(TAG, "mic mute lifted by the system; put back: ${report.state}")
        publish(report)
    }

    private val watch = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            reassert()
        }
    }

    @Synchronized
    private fun startWatch() {
        if (watching) return
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(SYSTEM_MIC_MUTE_CHANGED)
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= 33) {
                ctx.registerReceiver(watch, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                ctx.registerReceiver(watch, filter)
            }
            watching = true
        }.onFailure { Log.w(TAG, "could not watch the mic mute", it) }
    }

    @Synchronized
    private fun stopWatch() {
        if (!watching) return
        runCatching { ctx.unregisterReceiver(watch) }
        watching = false
    }

    private fun publish(report: MicMuteRules.Report) {
        ctx.sendBroadcast(
            Intent(MicMuteRules.ACTION_STATE)
                .setPackage(ctx.packageName)
                .putExtra(MicMuteRules.EXTRA_ITEM, report.item)
                .putExtra(MicMuteRules.EXTRA_STATE, report.state)
                .putExtra(MicMuteRules.EXTRA_REASON, report.reason),
        )
    }

    companion object {
        private const val TAG = "MicMute"
        private const val PREFS = "mic-mute"
        private const val KEY_DESIRED = "desired"
        private const val KEY_BEFORE = "before"
        /** AudioManager.ACTION_MICROPHONE_MUTE_CHANGED, sent by the system to registered receivers. */
        private const val SYSTEM_MIC_MUTE_CHANGED = "android.media.action.MICROPHONE_MUTE_CHANGED"

        @Volatile
        private var instance: MicMuteController? = null

        fun get(context: Context): MicMuteController =
            instance ?: synchronized(this) {
                instance ?: MicMuteController(context.applicationContext).also { instance = it }
            }
    }
}
