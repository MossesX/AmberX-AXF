package ai.amberx.phoneconnect.callrecord

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import ai.amberx.axf.phoneconnect.R
import ai.amberx.axf.phoneconnect.recorder.RecordService
import ai.amberx.axf.phoneconnect.recorder.Uploader
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Call record button (overlay menu item `call-record`). Android gives ordinary apps neither side of the call stream, and
 * screen/media capture leaves call audio out, so this records the microphone in one of the contract's two modes
 * (setting `phoneConnect.overlayMenu.callRecord.mode`, or the command's `mode` for one press):
 *
 *  - `both-sides` (default): needs our own call-capture helper ([CallCaptureHelper], an accessibility service Brett
 *    switches on once). With it Android keeps the microphone open during the call, so the recording carries his voice
 *    and the other person without the speakerphone. Helper off: `unavailable` (`helper-off`), and a tap on the phone's
 *    own menu opens the accessibility settings where it is switched on.
 *  - `speaker-mic`: the fallback without the helper. Turns the speaker on and records the microphone: Brett's voice
 *    always, the other side only as heard through the speaker (`speaker-off` when the speaker did not come on).
 *
 * Both write `Call - <yyyy-MM-dd HH-mm>.m4a` (VOICE_RECOGNITION, then MIC); the finished file joins the Audio Output
 * Recorder's folder and goes to axHub through its [Uploader]. With no call up the item answers `unavailable`
 * (`no-call`). A recording that goes silent during the call is flagged `far-side-dropped`.
 * `open-samsung-recorder` (an older saved setting) still brings up the in-call screen with Samsung's own button.
 *
 * Foreground service, type microphone, with a visible notification and a Stop action, so it keeps recording with the
 * screen off. Actions: ai.amberx.phoneconnect.overlay.CALL_RECORD_TOGGLE | _START | _STOP. Every change sends
 * ai.amberx.phoneconnect.overlay.STATE (item=call-record, state, reason, file, word = the contract's reason word).
 */
class CallRecordService : Service() {
    private var recorder: MediaRecorder? = null
    private var working: File? = null
    private var startedAt = 0L
    private var name = ""
    private var audio: CallAudio? = null
    private var speakerReason = ""
    private var speakerWord = ""
    private var bothSides = false
    private var silentSeconds = 0
    private val main = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Every start through startForegroundService must reach startForeground(), even a Stop with nothing running.
        if (!goForeground(if (recorder != null) CallRecordState.reason else getString(R.string.callrecord_note_text))) return START_NOT_STICKY
        val override = intent?.getStringExtra(CallRecordState.EXTRA_MODE)
        val fromMenu = intent?.getStringExtra("source") != "console"
        when (intent?.action) {
            ACTION_START -> start(override, fromMenu)
            ACTION_STOP -> stop()
            ACTION_TOGGLE -> if (recorder != null) stop() else start(override, fromMenu)
            else -> if (recorder == null) quit()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (recorder != null) finishRecording()
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun start(override: String?, fromMenu: Boolean) {
        if (recorder != null) { CallRecordState.set(this, CallRecordState.ON, CallRecordState.reason, CallRecordState.file, word = CallRecordState.word); return }
        val mode = CallRecordPrefs.mode(this, override)
        if (mode == CallRecordPrefs.MODE_SAMSUNG) { openSamsung(); quit(); return }
        if (!CallAudio(this).callActive()) {
            CallRecordState.set(this, CallRecordState.UNAVAILABLE, getString(R.string.callrecord_reason_no_call), newMode = mode, word = "no-call"); quit(); return
        }
        if (mode == CallRecordPrefs.MODE_BOTH_SIDES && !CallCaptureHelper.enabled(this)) {
            // only Brett can switch an accessibility service on: his own tap on the menu takes him to the switch
            val opened = fromMenu && CallCaptureHelper.openSettings(this)
            CallRecordState.set(this, CallRecordState.UNAVAILABLE,
                getString(if (opened) R.string.callrecord_reason_helper_off_opened else R.string.callrecord_reason_helper_off), newMode = mode, word = "helper-off")
            quit(); return
        }
        recordMic(mode)
    }

    private fun openSamsung() {
        val mode = CallRecordPrefs.MODE_SAMSUNG
        val a = CallAudio(this)
        when {
            !a.callActive() -> CallRecordState.set(this, CallRecordState.UNAVAILABLE, getString(R.string.callrecord_reason_samsung_no_call), newMode = mode)
            a.openInCallScreen() -> CallRecordState.set(this, CallRecordState.OFF, getString(R.string.callrecord_reason_samsung_opened), newMode = mode)
            else -> CallRecordState.set(this, CallRecordState.UNAVAILABLE, getString(R.string.callrecord_reason_samsung_unavailable), newMode = mode)
        }
    }

    private fun recordMic(mode: String) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            CallRecordState.set(this, CallRecordState.ERROR, getString(R.string.callrecord_reason_no_mic_permission), newMode = mode, word = "no-permission"); quit(); return
        }
        CallRecordState.set(this, CallRecordState.STARTING, "", newMode = mode)
        val a = CallAudio(this).also { audio = it }
        bothSides = mode == CallRecordPrefs.MODE_BOTH_SIDES
        speakerWord = ""
        speakerReason = when {
            bothSides -> getString(R.string.callrecord_reason_on_both_sides) // the helper keeps the mic open: no speaker needed
            a.speakerOn() -> getString(R.string.callrecord_reason_on_call)
            else -> { speakerWord = "speaker-off"; getString(R.string.callrecord_reason_speaker_refused) }
        }
        startedAt = System.currentTimeMillis()
        name = "Call - " + SimpleDateFormat("yyyy-MM-dd HH-mm", Locale.US).format(Date(startedAt))
        // Recorded outside the uploader's folder so a half-written file is never picked up; moved there on stop.
        val file = File(File(filesDir, "callrecord").apply { mkdirs() }, "$name.m4a")
        val rec = SOURCES.firstNotNullOfOrNull { open(it, file) }
        if (rec == null) {
            a.restoreSpeaker(); audio = null; file.delete()
            CallRecordState.set(this, CallRecordState.ERROR, getString(R.string.callrecord_reason_mic_busy), newMode = mode, word = "busy"); quit(); return
        }
        recorder = rec; working = file; silentSeconds = 0
        notifyText(speakerReason)
        CallRecordState.set(this, CallRecordState.ON, speakerReason, file.name, mode, speakerWord)
        main.postDelayed(watch, 1000)
    }

    /** A prepared and started MediaRecorder on [source], or null when the device refuses that source. */
    @Suppress("DEPRECATION")
    private fun open(source: Int, file: File): MediaRecorder? {
        val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder()
        return runCatching {
            r.setAudioSource(source)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(44_100)
            r.setAudioEncodingBitRate(64_000)
            r.setOutputFile(file.absolutePath)
            r.prepare()
            r.start()
            r
        }.getOrElse { runCatching { r.reset() }; r.release(); file.delete(); null }
    }

    /** Once a second: if the mic hands back only silence while a call is up, say so plainly (Android may mute app capture in calls). */
    private val watch = object : Runnable {
        override fun run() {
            val r = recorder ?: return
            val amp = runCatching { r.maxAmplitude }.getOrDefault(0)
            if (amp == 0 && audio?.callActive() == true) silentSeconds++ else silentSeconds = 0
            val f = working?.name ?: ""
            val silent = getString(if (bothSides) R.string.callrecord_reason_silent_helper else R.string.callrecord_reason_silent)
            if (silentSeconds == SILENT_LIMIT) {
                notifyText(silent); CallRecordState.set(this@CallRecordService, CallRecordState.ON, silent, f, word = "far-side-dropped")
            } else if (silentSeconds == 0 && CallRecordState.reason == silent) {
                notifyText(speakerReason); CallRecordState.set(this@CallRecordService, CallRecordState.ON, speakerReason, f, word = speakerWord)
            }
            main.postDelayed(this, 1000)
        }
    }

    private fun stop() {
        if (recorder == null) {
            if (CallRecordState.running) CallRecordState.set(this, CallRecordState.OFF, getString(R.string.callrecord_reason_stopped))
            quit(); return
        }
        finishRecording()
        quit()
    }

    /** Stops the recorder, restores the speaker, hands the file to the uploader and reports where it went. */
    private fun finishRecording() {
        main.removeCallbacks(watch)
        val r = recorder ?: return
        recorder = null
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        audio?.restoreSpeaker(); audio = null
        val f = working; working = null
        val endedAt = System.currentTimeMillis()
        if (!ok || f == null || !f.exists() || f.length() == 0L) {
            f?.delete()
            CallRecordState.set(this, CallRecordState.OFF, getString(R.string.callrecord_reason_empty)); return
        }
        val saved = handToUploader(f, endedAt) ?: f
        CallRecordState.set(this, CallRecordState.OFF, getString(R.string.callrecord_reason_saved_upload, saved.name), saved.name)
    }

    /**
     * Moves the finished file into the Audio Output Recorder's folder with its meta (the format its [Uploader] reads)
     * and kicks the upload. Returns the moved file, or null when it could not be moved (the file then stays local).
     */
    private fun handToUploader(f: File, endedAt: Long): File? = runCatching {
        val dir = File(filesDir, "recorder").apply { mkdirs() }
        var dest = File(dir, f.name)
        var n = 2
        while (dest.exists()) dest = File(dir, "${f.nameWithoutExtension} ($n).m4a").also { n++ }
        if (!f.renameTo(dest)) { f.copyTo(dest); f.delete() }
        val meta = JSONObject().put("file", dest.name).put("part", 1)
            .put("startedAt", RecordService.iso(startedAt)).put("endedAt", RecordService.iso(endedAt)).put("durationMs", endedAt - startedAt)
            .put("session", dest.nameWithoutExtension).put("group", "Calls")
            .put("note", getString(if (bothSides) R.string.callrecord_note_both_sides else R.string.callrecord_limits))
        File(dir, "${dest.name}.json").writeText(meta.toString())
        Uploader.kick(this)
        dest
    }.getOrNull()

    private fun goForeground(text: String): Boolean {
        channel()
        val type = if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        return runCatching { ServiceCompat.startForeground(this, NOTE, note(text), type); true }.getOrElse {
            // Android 14+ refuses a microphone service started from the background ("while-in-use" rule).
            CallRecordState.set(this, CallRecordState.ERROR, getString(R.string.callrecord_reason_background), word = "needs-phone-tap")
            stopSelf(); false
        }
    }

    private fun notifyText(text: String) {
        getSystemService(NotificationManager::class.java)?.notify(NOTE, note(text))
    }

    private fun note(text: String) = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setContentTitle(getString(R.string.callrecord_note_title))
        .setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
        .setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setUsesChronometer(recorder != null).setWhen(if (recorder != null) startedAt else System.currentTimeMillis())
        .addAction(android.R.drawable.ic_media_pause, getString(R.string.callrecord_note_stop), stopIntent())
        .build()

    private fun stopIntent(): PendingIntent = PendingIntent.getService(this, 1,
        Intent(this, CallRecordService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun channel() {
        if (Build.VERSION.SDK_INT < 26) return
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.callrecord_channel), NotificationManager.IMPORTANCE_LOW))
    }

    private fun quit() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    companion object {
        const val ACTION_TOGGLE = "ai.amberx.phoneconnect.overlay.CALL_RECORD_TOGGLE"
        const val ACTION_START = "ai.amberx.phoneconnect.overlay.CALL_RECORD_START"
        const val ACTION_STOP = "ai.amberx.phoneconnect.overlay.CALL_RECORD_STOP"
        private const val CHANNEL = "phone-connect.callrecord"
        private const val NOTE = 7321
        private const val SILENT_LIMIT = 8
        private val SOURCES = listOf(MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)

        /** Starts the service with [action] (one of the ACTION_* constants); [mode] overrides the saved setting for this press. */
        fun send(ctx: Context, action: String, mode: String? = null) {
            val i = Intent(ctx, CallRecordService::class.java).setAction(action)
            if (mode != null) i.putExtra(CallRecordState.EXTRA_MODE, mode)
            ContextCompat.startForegroundService(ctx, i)
        }
    }
}
