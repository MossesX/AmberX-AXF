package ai.amberx.axf.phoneconnect.recorder

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import ai.amberx.axf.phoneconnect.watch.Notifier
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Audio output recorder (port of AmberX's OutputRecordService, recorder@1): what the phone plays, through
 * AudioPlaybackCapture (MediaProjection, Android 10+). 48 kHz capture → AAC-LC → one MediaMuxer per 30-minute part; each
 * closed part is queued for axHub ([Uploader]). Calls and apps that opt out of capture are silent.
 *
 * "Record my mic too" ([RecordSession.mic]): a second AudioRecord on the mic (VOICE_RECOGNITION, so it never takes the
 * mic away from a call or a voice assistant) and two tracks per part, stereo L = mic, R = playback ([TwoTrack]).
 *
 * Screen off: the service stays in the foreground with a visible, silent notification (its own LOW channel, a Stop
 * button). The foreground type is mediaProjection, plus microphone when the mic is recording and the manifest declares
 * that type (Android silences a background mic otherwise). When Android ends the projection (some versions do on screen
 * lock), a two-track recording carries on with the mic alone instead of stopping.
 */
class RecordService : Service() {
    @Volatile private var stopping = false
    @Volatile private var playbackLost = false
    @Volatile private var micTypeOk = false
    private var pump: Thread? = null
    private var projection: MediaProjection? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> start(intent)
            ACTION_STOP -> { stopping = true; if (pump == null) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf() } }
            else -> if (!RecordSession.running) stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopping = true
        super.onDestroy()
    }

    private fun start(intent: Intent) {
        if (pump != null) return // already recording: a second start is ignored, never a second capture
        channel()
        val wantMic = RecordSession.mic && granted(Manifest.permission.RECORD_AUDIO)
        val micType = wantMic && micTypeDeclared()
        val title = if (wantMic) "Recording the phone's sound and your mic" else "Recording the phone's sound"
        val base = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
        val type = if (micType && Build.VERSION.SDK_INT >= 30) base or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else base
        val ok = runCatching { ServiceCompat.startForeground(this, NOTE, note(title), type) }.isSuccess ||
            runCatching { ServiceCompat.startForeground(this, NOTE, note(title), base) }.isSuccess
        if (!ok) { RecordSession.refused("Android wouldn't let the recorder run in the foreground."); stopSelf(); return }
        if (Build.VERSION.SDK_INT < 29) { RecordSession.refused("Recording the phone's sound needs Android 10 or later."); finishUp(); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val code = intent.getIntExtra(EXTRA_CODE, 0)
        @Suppress("DEPRECATION") val data: Intent? = intent.getParcelableExtra(EXTRA_DATA)
        val p = if (mpm != null && data != null) runCatching { mpm.getMediaProjection(code, data) }.getOrNull() else null
        if (p == null) { RecordSession.refused("No MediaProjection consent: allow \"record or cast\" on the phone when it asks."); finishUp(); return }
        projection = p
        stopping = false
        playbackLost = false
        p.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                playbackLost = true
                if (!RecordSession.micLive) stopping = true
                else RecordSession.notice("Android ended the playback capture (screen lock or the cast chip); the mic keeps recording.")
            }
        }, Handler(Looper.getMainLooper()))
        micTypeOk = micType
        pump = Thread({ record(p) }, "phone-recorder").also { it.start() }
    }

    @Suppress("MissingPermission") // RECORD_AUDIO is checked before the mic opens; playback capture needs it too
    private fun record(p: MediaProjection) {
        val play = openPlayback(p)
        if (play == null) { RecordSession.refused("Android refused the playback capture (the mic permission is needed for it)."); finishUp(); return }
        val mic = if (RecordSession.mic) openMic() else null
        RecordSession.micLive = mic != null
        RecordSession.started(iso(System.currentTimeMillis()))
        if (RecordSession.micLive) updateNote("Recording the phone's sound and your mic")
        if (RecordSession.micLive && !micTypeOk) RecordSession.notice("This build doesn't declare the microphone service type: Android may silence the mic while the screen is off.")
        try {
            if (mic == null) mono(play) else twoTrack(play, mic)
        } finally {
            runCatching { play.stop() }; play.release()
            if (mic != null) { runCatching { mic.stop() }; mic.release() }
            finishUp()
        }
    }

    @Suppress("MissingPermission")
    private fun openPlayback(p: MediaProjection): AudioRecord? {
        if (Build.VERSION.SDK_INT < 29) return null
        val cfg = AudioPlaybackCaptureConfiguration.Builder(p)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build()
        val rec = runCatching { AudioRecord.Builder().setAudioFormat(monoFormat()).setBufferSizeInBytes(minBuf() * 4).setAudioPlaybackCaptureConfig(cfg).build() }.getOrNull()
        if (rec != null && rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); return null }
        return rec?.also { it.startRecording() }
    }

    @Suppress("MissingPermission")
    private fun openMic(): AudioRecord? {
        if (!granted(Manifest.permission.RECORD_AUDIO)) return null
        val rec = runCatching { AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION).setAudioFormat(monoFormat()).setBufferSizeInBytes(minBuf() * 4).build() }.getOrNull() ?: return null
        if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); return null }
        if (AcousticEchoCanceler.isAvailable()) runCatching { AcousticEchoCanceler.create(rec.audioSessionId)?.enabled = true }
        if (NoiseSuppressor.isAvailable()) runCatching { NoiseSuppressor.create(rec.audioSessionId)?.enabled = true }
        val ok = runCatching { rec.startRecording() }.isSuccess && rec.recordingState == AudioRecord.RECORDSTATE_RECORDING
        if (!ok) { rec.release(); return null }
        return rec
    }

    /** Playback only: one mono track. Ends on stop, or when Android ends the capture. */
    private fun mono(play: AudioRecord) {
        val buf = ByteArray(minBuf())
        var part: Part? = null
        var errors = 0
        try {
            while (!stopping && !playbackLost) {
                val cur = part?.takeUnless { it.full() } ?: run { part?.close(this); RecordSession.parts++; Part.open(this, RecordSession.parts, 1).also { part = it } }
                val n = play.read(buf, 0, buf.size)
                if (n > 0) { cur.write(buf, n); errors = 0 } else if (n < 0 && ++errors > 50) break
            }
        } finally { part?.close(this) }
    }

    /** "Record my mic too": two reader threads into rings, one stereo stream, L = mic, R = playback. */
    private fun twoTrack(play: AudioRecord, mic: AudioRecord) {
        val micRing = TwoTrack.Ring(TwoTrack.RING_FRAMES)
        val playRing = TwoTrack.Ring(TwoTrack.RING_FRAMES)
        val micAlive = AtomicBoolean(true)
        val playAlive = AtomicBoolean(true)
        val readers = listOf(reader(mic, micRing, micAlive, "recorder-mic"), reader(play, playRing, playAlive, "recorder-playback"))
        val micBuf = ShortArray(TwoTrack.BLOCK)
        val playBuf = ShortArray(TwoTrack.BLOCK)
        val out = ByteArray(TwoTrack.BLOCK * 4)
        var part: Part? = null
        var playNoted = false
        try {
            while (!stopping) {
                if (!micAlive.get() && !playAlive.get()) break
                if ((playbackLost || !playAlive.get()) && !playNoted) {
                    playNoted = true
                    updateNote("Recording your mic (the phone's sound was cut off)")
                }
                val micClock = micAlive.get()
                if (!(if (micClock) micRing else playRing).await(TwoTrack.BLOCK, 500)) continue
                val cur = part?.takeUnless { it.full() } ?: run { part?.close(this); RecordSession.parts++; Part.open(this, RecordSession.parts, 2).also { part = it } }
                val n = TwoTrack.mixBlock(micRing, playRing, micClock, TwoTrack.BLOCK, micBuf, playBuf, out)
                cur.write(out, n)
            }
        } finally {
            stopping = true
            runCatching { mic.stop() }; runCatching { play.stop() }
            readers.forEach { runCatching { it.join(1000) } }
            part?.close(this)
        }
    }

    private fun reader(rec: AudioRecord, ring: TwoTrack.Ring, alive: AtomicBoolean, name: String): Thread = Thread({
        val buf = ShortArray(TwoTrack.BLOCK)
        var errors = 0
        while (!stopping) {
            val n = rec.read(buf, 0, buf.size)
            if (n > 0) { ring.write(buf, n); errors = 0 } else if (n < 0 && ++errors > 50) break
        }
        alive.set(false)
    }, name).also { it.start() }

    private fun finishUp() {
        runCatching { projection?.stop() }
        projection = null
        pump = null
        RecordSession.stopped()
        Uploader.kick(this)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun granted(perm: String) = checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED

    /** The manifest gives this service the microphone type and the app holds what Android 14+ asks for it. */
    private fun micTypeDeclared(): Boolean {
        if (Build.VERSION.SDK_INT < 30) return true
        val declared = runCatching { packageManager.getServiceInfo(ComponentName(this, RecordService::class.java), 0).foregroundServiceType }.getOrDefault(0)
        if (declared and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE == 0) return false
        return Build.VERSION.SDK_INT < 34 || granted("android.permission.FOREGROUND_SERVICE_MICROPHONE")
    }

    private fun channel() {
        Notifier.channels(this)
        val nm = getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CH_RECORDER, "Recorder", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
    }

    private fun updateNote(text: String) {
        runCatching { getSystemService(NotificationManager::class.java)?.notify(NOTE, note(text)) }
    }

    private fun note(text: String) = NotificationCompat.Builder(this, CH_RECORDER)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle(RecordSession.session.ifBlank { "Phone audio" })
        .setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
        .setCategory(NotificationCompat.CATEGORY_SERVICE).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .addAction(android.R.drawable.ic_media_pause, "Stop", PendingIntent.getService(this, NOTE,
            Intent(this, RecordService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        .setContentIntent(Notifier.appIntent(this)).build()

    /** One 30-minute part: AAC encoder → MP4 muxer ([channels] 1 = playback, 2 = mic + playback), timestamps from the frames written. */
    private class Part(val file: File, val n: Int, val startedAt: Long, val channels: Int) {
        private val codec: MediaCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
        private val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        private var track = -1
        private var samples = 0L
        private val info = MediaCodec.BufferInfo()

        init {
            val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, channels)
            f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            f.setInteger(MediaFormat.KEY_BIT_RATE, KBPS * channels * 1000)
            f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
        }

        fun full(): Boolean = samples >= RATE.toLong() * PART_SECONDS

        fun write(pcm: ByteArray, len: Int, eos: Boolean = false) {
            var off = 0
            while (off < len || eos) {
                val i = codec.dequeueInputBuffer(10_000)
                if (i >= 0) {
                    val inb = codec.getInputBuffer(i) ?: break
                    val take = minOf(inb.remaining(), len - off)
                    inb.put(pcm, off, take)
                    val us = samples * 1_000_000L / RATE
                    codec.queueInputBuffer(i, 0, take, us, if (eos && off + take >= len) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                    samples += take / (2 * channels)
                    off += take
                    if (eos && off >= len) { drain(true); return }
                }
                drain(false)
            }
        }

        private fun drain(end: Boolean) {
            var idle = 0
            while (true) {
                val o = codec.dequeueOutputBuffer(info, if (end) 10_000 else 0)
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    if (track < 0) { track = muxer.addTrack(codec.outputFormat); muxer.start() }
                    continue
                }
                if (o < 0) { if (!end || ++idle > 100) return; continue }
                val out = codec.getOutputBuffer(o)
                val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                if (out != null && track >= 0 && info.size > 0 && !config) muxer.writeSampleData(track, out, info)
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
            }
        }

        fun close(svc: RecordService) {
            runCatching { write(ByteArray(0), 0, eos = true) }
            runCatching { codec.stop() }; codec.release()
            runCatching { if (track >= 0) muxer.stop() }; runCatching { muxer.release() }
            if (track >= 0 && file.length() > 0) {
                Uploader.queue(svc, file, n, startedAt, System.currentTimeMillis(), channels == 2)
                RecordSession.partClosed(file.absolutePath)
            } else file.delete()
        }

        companion object {
            fun open(svc: RecordService, n: Int, channels: Int): Part {
                val dir = File(svc.filesDir, "recorder").apply { mkdirs() }
                val now = System.currentTimeMillis()
                return Part(File(dir, "${stamp(now)}-part$n.m4a"), n, now, channels)
            }
        }
    }

    companion object {
        const val ACTION_START = "ai.amberx.axf.phoneconnect.recorder.START"
        const val ACTION_STOP = "ai.amberx.axf.phoneconnect.recorder.STOP"
        const val EXTRA_CODE = "code"
        const val EXTRA_DATA = "data"
        private const val NOTE = 7311
        const val CH_RECORDER = "phone-connect.recorder"
        private const val RATE = 48_000
        private const val KBPS = 32
        const val PART_SECONDS = 30 * 60

        private fun monoFormat(): AudioFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        private fun minBuf(): Int = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT).coerceAtLeast(4096)

        fun iso(ms: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))
        fun stamp(ms: Long): String = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))
    }
}
