package ai.amberx.axf.phoneconnect.bgvideo

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import ai.amberx.axf.phoneconnect.R
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The background video recorder's names and the one way in ([request]). The overlay drop-down, the voice commands and
 * the Phone Connect settings all send the same three actions; the recorder answers every change with a
 * [ACTION_STATE] broadcast (item = bg-video).
 *
 * Package note: the source sits in `src/main/java/ai/amberx/phoneconnect/bgvideo/` (the build's file scope) but is in the
 * app's namespace package, so the manifest declares the service as `.bgvideo.BackgroundVideoService`.
 */
object BgVideo {
    const val ACTION_TOGGLE = "ai.amberx.phoneconnect.overlay.BG_VIDEO_TOGGLE"
    const val ACTION_START = "ai.amberx.phoneconnect.overlay.BG_VIDEO_START"
    const val ACTION_STOP = "ai.amberx.phoneconnect.overlay.BG_VIDEO_STOP"

    /** State broadcast shared by every overlay item: extras [EXTRA_ITEM], [EXTRA_STATE], [EXTRA_REASON], [EXTRA_FILE]. */
    const val ACTION_STATE = "ai.amberx.phoneconnect.overlay.STATE"
    const val EXTRA_ITEM = "item"
    const val EXTRA_STATE = "state"
    const val EXTRA_REASON = "reason"
    const val EXTRA_FILE = "file"
    const val ITEM = "bg-video"

    const val EXTRA_WORD = "word"

    /** The contract's states (overlay-menu@1): the menu and the console drop any other word. */
    const val STATE_RECORDING = "on"
    const val STATE_STOPPED = "off"
    const val STATE_ERROR = "error"

    /**
     * Settings, in the app's default SharedPreferences file under the keys the console sends
     * (`phoneConnect.overlayMenu.bgVideo.<name>`): camera back|front, quality 720p|1080p|4k, fps 24|30|60, bitrate
     * auto|low|high, orientation auto|portrait|landscape, recordMic, maxLength off|5m|15m|30m|1h (the length of a part).
     * A command's own argument (an intent extra of the same name) wins for that one recording.
     */
    const val PREF = "phoneConnect.overlayMenu.bgVideo."
    /** The keys the first build read; the console never wrote them. Read as a fallback only. */
    private const val PREF_OLD = "phoneConnect.bgVideo."
    const val PREF_CAMERA = PREF + "camera"
    const val PREF_QUALITY = PREF + "quality"

    /** One setting: the command's extra, else the console's key, else the old key, else [fallback]. */
    fun setting(ctx: Context, name: String, fallback: String, intent: Intent? = null): String {
        intent?.getStringExtra(name)?.takeIf { it.isNotBlank() }?.let { return it }
        val p = prefs(ctx)
        for (key in listOf(PREF + name, PREF_OLD + name)) {
            val v = runCatching { p.all[key] }.getOrNull() ?: continue
            return v.toString()
        }
        return fallback
    }

    fun fps(ctx: Context, intent: Intent? = null): Int = setting(ctx, "fps", "30", intent).toIntOrNull()?.takeIf { it in listOf(24, 30, 60) } ?: 30

    /** The bit rate for [q]: `low` halves it, `high` adds half again, `auto` keeps the quality's own. */
    fun bitRate(ctx: Context, q: Quality, intent: Intent? = null): Int = when (setting(ctx, "bitrate", "auto", intent)) {
        "low" -> q.bitRate / 2
        "high" -> q.bitRate * 3 / 2
        else -> q.bitRate
    }

    fun recordMic(ctx: Context): Boolean = setting(ctx, "recordMic", "true") != "false"

    /** How long one part runs: the max length / split setting, 30 minutes when it is off. */
    fun partMs(ctx: Context): Long = when (setting(ctx, "maxLength", "off")) {
        "5m" -> 5L * 60 * 1000
        "15m" -> 15L * 60 * 1000
        "1h" -> 60L * 60 * 1000
        else -> PART_MS
    }

    /** portrait | landscape | auto (auto follows how the camera sits in the phone, which is portrait). */
    fun orientation(ctx: Context, intent: Intent? = null): String = setting(ctx, "orientation", "auto", intent)

    /** The AXF Console app hosts the floating overlay; it hears the state broadcast too. */
    private const val CONSOLE_PACKAGE = "ai.amberx.consoleapp"

    const val PART_MS = 30L * 60 * 1000

    @Volatile var running: Boolean = false
        internal set
    /** The service has begun and not finished: true from the start request until the stop, camera open or not. */
    @Volatile var active: Boolean = false
        internal set
    @Volatile var since: Long = 0L
        internal set
    @Volatile var file: String = ""
        internal set

    fun prefs(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences("${ctx.packageName}_preferences", Context.MODE_PRIVATE)

    fun front(ctx: Context, intent: Intent? = null): Boolean = setting(ctx, "camera", "back", intent).equals("front", ignoreCase = true)

    /** Target short side in pixels and video bit rate for the quality pref; unknown values fall back to high (1080p). */
    data class Quality(val shortSide: Int, val bitRate: Int)

    fun quality(ctx: Context, intent: Intent? = null): Quality = quality(setting(ctx, "quality", "1080p", intent))

    fun quality(name: String?): Quality = when (name?.lowercase(Locale.US)) {
        "low", "sd", "480p" -> Quality(480, 2_500_000)
        "medium", "hd", "720p" -> Quality(720, 6_000_000)
        "max", "uhd", "4k", "2160p" -> Quality(2160, 40_000_000)
        else -> Quality(1080, 12_000_000)
    }

    /** The app's recordings folder: app-specific external storage when mounted, else internal files. */
    fun recordingsDir(ctx: Context): File =
        File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, "recordings").apply { mkdirs() }

    /** `Video - 2026-12-06 14-05 - part1.mp4`: every part of one recording carries the recording's start time. */
    fun fileName(startedAt: Long, part: Int): String =
        "Video - ${SimpleDateFormat("yyyy-MM-dd HH-mm", Locale.US).format(Date(startedAt))} - part$part.mp4"

    /**
     * Start, stop or toggle the recorder. A start is refused up front (with the reason in the state broadcast) when
     * Android would refuse it anyway: the camera permission is off, or the app is not in the foreground. Android lets a
     * camera/microphone foreground service start only while the app or its overlay is on screen; once running it
     * keeps recording with the screen off.
     */
    fun request(ctx: Context, action: String) {
        val app = ctx.applicationContext
        val start = when (action) {
            ACTION_START -> true
            ACTION_STOP -> false
            ACTION_TOGGLE -> !active
            else -> return
        }
        if (!start) {
            if (active) runCatching { app.startService(Intent(app, BackgroundVideoService::class.java).setAction(ACTION_STOP)) }
            else broadcast(app, STATE_STOPPED, "", "")
            return
        }
        if (active) { if (running) broadcast(app, STATE_RECORDING, "", file); return }
        refusal(app)?.let { broadcast(app, STATE_ERROR, it, "", if (granted(app, Manifest.permission.CAMERA)) "needs-phone-tap" else "no-permission"); return }
        val i = Intent(app, BackgroundVideoService::class.java).setAction(ACTION_START)
        try {
            ContextCompat.startForegroundService(app, i)
        } catch (e: IllegalStateException) { // ForegroundServiceStartNotAllowedException (Android 12+) is one
            broadcast(app, STATE_ERROR, app.getString(R.string.bgvideo_refused_foreground), "", "needs-phone-tap")
        } catch (e: SecurityException) {
            broadcast(app, STATE_ERROR, app.getString(R.string.bgvideo_refused_foreground), "", "needs-phone-tap")
        }
    }

    /** Why a start would be refused now, or null when it may go ahead. */
    fun refusal(ctx: Context): String? {
        if (!granted(ctx, Manifest.permission.CAMERA)) return ctx.getString(R.string.bgvideo_refused_camera)
        if (!foreground()) return ctx.getString(R.string.bgvideo_refused_foreground)
        return null
    }

    fun granted(ctx: Context, permission: String): Boolean =
        ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

    /**
     * The app counts as in the foreground when a screen of it is visible or one of its overlay windows is showing
     * (importance perceptible or better). A taps-through PendingIntent from the overlay also arrives as foreground.
     */
    fun foreground(): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_PERCEPTIBLE
    }

    /** item = bg-video state to this app and to the console app that hosts the overlay; [word] is the contract's reason word. */
    fun broadcast(ctx: Context, state: String, reason: String, file: String, word: String = "") {
        for (pkg in listOf(ctx.packageName, CONSOLE_PACKAGE)) {
            val i = Intent(ACTION_STATE).setPackage(pkg)
                .putExtra(EXTRA_ITEM, ITEM).putExtra(EXTRA_STATE, state)
                .putExtra(EXTRA_REASON, reason).putExtra(EXTRA_FILE, file).putExtra(EXTRA_WORD, word)
            runCatching { ctx.sendBroadcast(i) }
        }
    }
}
