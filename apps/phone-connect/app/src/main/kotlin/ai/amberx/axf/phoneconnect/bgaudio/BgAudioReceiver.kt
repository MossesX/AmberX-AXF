package ai.amberx.axf.phoneconnect.bgaudio

import ai.amberx.axf.phoneconnect.recorder.RecordService
import ai.amberx.axf.phoneconnect.recorder.RecordSession
import ai.amberx.axf.phoneconnect.recorder.RecordStartActivity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The overlay's "Background audio" item: BG_AUDIO_TOGGLE | _START | _STOP. No recorder of its own: it drives the audio
 * output recorder ([RecordService]) with "Record my mic too" on when [PREF_MIC_TOO] is (default on), and answers on
 * [ACTION_STATE] (item = bg-audio, state = idle | starting | recording | stopping | error, reason, file).
 */
class BgAudioReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        BgAudio.handle(context.applicationContext, intent)
    }
}

object BgAudio {
    const val ACTION_TOGGLE = "ai.amberx.phoneconnect.overlay.BG_AUDIO_TOGGLE"
    const val ACTION_START = "ai.amberx.phoneconnect.overlay.BG_AUDIO_START"
    const val ACTION_STOP = "ai.amberx.phoneconnect.overlay.BG_AUDIO_STOP"
    const val ACTION_STATE = "ai.amberx.phoneconnect.overlay.STATE"
    const val ITEM = "bg-audio"
    const val PREFS = "phoneConnect"
    const val PREF_MIC_TOO = "phoneConnect.bgAudio.micToo"
    /** Optional boolean extra on START / TOGGLE that overrides [PREF_MIC_TOO] for this one start (voice: "audio only"). */
    const val EXTRA_MIC_TOO = "micToo"

    @Volatile private var starting = false
    @Volatile private var stoppingNow = false
    private var receiver: BgAudioReceiver? = null
    private var app: Context? = null

    private val listener = RecordSession.Listener { event, reason, file ->
        val ctx = app ?: return@Listener
        when (event) {
            "recording", "notice", "part" -> { starting = false; broadcast(ctx, "recording", reason, file.ifEmpty { RecordSession.lastFile }) }
            "error" -> { starting = false; stoppingNow = false; broadcast(ctx, "error", reason, "") }
            "idle" -> { starting = false; stoppingNow = false; broadcast(ctx, "idle", "", file) }
        }
    }

    /**
     * Registers the receiver at runtime (the manifest is not touched) and starts following the recorder. Idempotent; the
     * overlay calls it when it comes up. Not exported: only this app's own broadcasts reach it.
     */
    @Synchronized fun register(ctx: Context) {
        val a = ctx.applicationContext
        app = a
        if (receiver != null) return
        if (listener !in RecordSession.listeners) RecordSession.listeners.add(listener)
        val r = BgAudioReceiver()
        ContextCompat.registerReceiver(a, r, IntentFilter().apply { addAction(ACTION_TOGGLE); addAction(ACTION_START); addAction(ACTION_STOP) },
            ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = r
    }

    @Synchronized fun unregister() {
        val a = app ?: return
        receiver?.let { runCatching { a.unregisterReceiver(it) } }
        receiver = null
        RecordSession.listeners.remove(listener)
    }

    fun handle(ctx: Context, intent: Intent) {
        app = app ?: ctx
        if (listener !in RecordSession.listeners) RecordSession.listeners.add(listener)
        when (intent.action) {
            ACTION_START -> start(ctx, intent)
            ACTION_STOP -> stop(ctx)
            ACTION_TOGGLE -> if (RecordSession.running || starting) stop(ctx) else start(ctx, intent)
        }
    }

    /** The current state, for an overlay that just came up. */
    fun current(ctx: Context) = broadcast(ctx, when {
        stoppingNow -> "stopping"
        RecordSession.running -> "recording"
        starting -> "starting"
        else -> "idle"
    }, "", RecordSession.lastFile)

    fun micToo(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PREF_MIC_TOO, true)

    private fun start(ctx: Context, intent: Intent) {
        if (RecordSession.running) { broadcast(ctx, "recording", "The recorder is already running.", RecordSession.lastFile); return }
        if (starting) { broadcast(ctx, "starting", "Waiting for the screen-capture consent on the phone.", ""); return }
        RecordSession.session = "Background audio - " + SimpleDateFormat("yyyy-MM-dd HH-mm", Locale.US).format(Date())
        RecordSession.group = ""
        RecordSession.note = "Started from the overlay"
        RecordSession.mic = if (intent.hasExtra(EXTRA_MIC_TOO)) intent.getBooleanExtra(EXTRA_MIC_TOO, true) else micToo(ctx)
        starting = true
        broadcast(ctx, "starting", "Allow \"record or cast\" on the phone to start.", "")
        // Android asks for the MediaProjection consent on every start; it can only be given on the phone.
        val ok = runCatching {
            ctx.startActivity(Intent(ctx, RecordStartActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }.isSuccess
        if (!ok) {
            starting = false
            RecordSession.session = ""; RecordSession.note = ""; RecordSession.mic = false
            broadcast(ctx, "error", "No MediaProjection consent: Android wouldn't show the \"record or cast\" prompt. Open Phone Connect and try again.", "")
        }
    }

    private fun stop(ctx: Context) {
        if (!RecordSession.running) {
            starting = false
            broadcast(ctx, "idle", "", RecordSession.lastFile)
            return
        }
        stoppingNow = true
        broadcast(ctx, "stopping", "", RecordSession.lastFile)
        val ok = runCatching { ctx.startService(Intent(ctx, RecordService::class.java).setAction(RecordService.ACTION_STOP)) }.isSuccess
        if (!ok) { stoppingNow = false; broadcast(ctx, "error", "Android wouldn't pass the stop to the recorder: use Stop on its notification.", RecordSession.lastFile) }
    }

    private fun broadcast(ctx: Context, state: String, reason: String, file: String) {
        ctx.sendBroadcast(Intent(ACTION_STATE).setPackage(ctx.packageName)
            .putExtra("item", ITEM).putExtra("state", state).putExtra("reason", reason).putExtra("file", file)
            .putExtra("mic", RecordSession.micLive))
    }
}
