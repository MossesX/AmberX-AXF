package {{package}}.features.safety.emergency

import android.content.Context
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import java.io.File

/**
 * The pre-recorded voice message played to emergency contacts. One recording, kept in the app's
 * private storage, replaced each time a new one is made.
 */
class VoiceMessage(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var player: MediaPlayer? = null

    val file: File get() = File(context.filesDir, "emergency/voice-message.m4a")
    val exists: Boolean get() = file.length() > 0
    val isRecording: Boolean get() = recorder != null

    /** Starts recording; stops by itself at the wizard's length limit. Needs the microphone permission. */
    fun startRecording(onStopped: () -> Unit = {}): Boolean {
        stopPlayback()
        file.parentFile?.mkdirs()
        val next = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
        return runCatching {
            next.setAudioSource(MediaRecorder.AudioSource.MIC)
            next.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            next.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            next.setAudioEncodingBitRate(32_000)
            next.setAudioSamplingRate(16_000)
            next.setMaxDuration(EmergencyConfig.MAX_VOICE_SECONDS * 1_000)
            next.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) { stopRecording(); onStopped() }
            }
            next.setOutputFile(file.absolutePath)
            next.prepare()
            next.start()
            recorder = next
        }.onFailure { next.release() }.isSuccess
    }

    fun stopRecording() {
        recorder?.let { runCatching { it.stop() }; it.release() }
        recorder = null
    }

    fun play(onDone: () -> Unit = {}) {
        if (!exists) return
        stopPlayback()
        player = runCatching {
            MediaPlayer().apply {
                setDataSource(file.absolutePath)
                setOnCompletionListener { stopPlayback(); onDone() }
                prepare()
                start()
            }
        }.getOrNull()
    }

    fun stopPlayback() {
        player?.let { runCatching { it.stop() }; it.release() }
        player = null
    }

    fun delete() {
        stopRecording()
        stopPlayback()
        file.delete()
    }
}
