package {{package}}.features.comms.recorder

import android.content.Context
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Values picked in the wizard for Voice recorder. */
object RecorderConfig {
    const val MAX_SECONDS: Int = {{config.maxDurationSeconds}}
    const val QUALITY: String = {{config.quality}}
    const val SCREEN_TITLE: String = {{config.screenTitle}}
    const val KEEP_SCREEN_ON: Boolean = {{config.keepScreenOn}}

    val bitRate: Int get() = if (QUALITY == "high") 128_000 else 48_000
    val sampleRate: Int get() = if (QUALITY == "high") 44_100 else 16_000
    val channels: Int get() = if (QUALITY == "high") 2 else 1
}

data class Recording(val file: File, val createdAt: Long, val millis: Long) {
    val title: String get() = file.nameWithoutExtension
}

sealed interface RecorderState {
    data object Idle : RecorderState
    data class Recording(val startedAt: Long, val file: File) : RecorderState
    data class Error(val message: String) : RecorderState
}

/**
 * AAC (.m4a) voice recording into app-private storage. The microphone is only open between
 * [start] and [stop]; the screen shows a "Microphone on" banner for exactly that span.
 */
class VoiceRecorder(private val context: Context) {
    private val dir = File(context.filesDir, "recordings").apply { mkdirs() }
    private var recorder: MediaRecorder? = null
    private var player: MediaPlayer? = null

    private val _state = MutableStateFlow<RecorderState>(RecorderState.Idle)
    val state: StateFlow<RecorderState> = _state.asStateFlow()

    private val _recordings = MutableStateFlow(scan())
    val recordings: StateFlow<List<Recording>> = _recordings.asStateFlow()

    private val _playing = MutableStateFlow<File?>(null)
    val playing: StateFlow<File?> = _playing.asStateFlow()

    /** Starts recording. The caller has already been granted RECORD_AUDIO. */
    fun start() {
        if (_state.value is RecorderState.Recording) return
        stopPlayback()
        val name = SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.getDefault()).format(Date())
        val file = File(dir, "Recording $name.m4a")
        val mr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
        try {
            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mr.setAudioEncodingBitRate(RecorderConfig.bitRate)
            mr.setAudioSamplingRate(RecorderConfig.sampleRate)
            mr.setAudioChannels(RecorderConfig.channels)
            mr.setMaxDuration(RecorderConfig.MAX_SECONDS * 1000)
            mr.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) stop()
            }
            mr.setOutputFile(file.absolutePath)
            mr.prepare()
            mr.start()
            recorder = mr
            _state.value = RecorderState.Recording(System.currentTimeMillis(), file)
        } catch (e: Exception) {
            mr.release()
            file.delete()
            _state.value = RecorderState.Error(e.message ?: "The microphone is not available")
        }
    }

    /** Stops and keeps the recording. Returns it, or null when nothing was recorded. */
    fun stop(): Recording? {
        val current = _state.value as? RecorderState.Recording ?: return null
        val ok = runCatching { recorder?.stop() }.isSuccess
        recorder?.release()
        recorder = null
        _state.value = RecorderState.Idle
        if (!ok) {
            current.file.delete()
            return null
        }
        _recordings.value = scan()
        return _recordings.value.firstOrNull { it.file == current.file }
    }

    /** Stops and throws the recording away. */
    fun cancel() {
        val current = _state.value as? RecorderState.Recording ?: return
        runCatching { recorder?.stop() }
        recorder?.release()
        recorder = null
        current.file.delete()
        _state.value = RecorderState.Idle
    }

    /** 0..1 input level for the meter while recording. */
    fun level(): Float = (recorder?.maxAmplitude ?: 0) / 32_767f

    fun play(file: File) {
        stopPlayback()
        player = MediaPlayer().apply {
            setDataSource(file.absolutePath)
            setOnCompletionListener { stopPlayback() }
            prepare()
            start()
        }
        _playing.value = file
    }

    fun stopPlayback() {
        player?.release()
        player = null
        _playing.value = null
    }

    fun delete(recording: Recording) {
        if (_playing.value == recording.file) stopPlayback()
        recording.file.delete()
        _recordings.value = scan()
    }

    fun rename(recording: Recording, title: String) {
        val clean = title.replace(Regex("[\\\\/:*?\"<>|]"), " ").trim().ifEmpty { return }
        recording.file.renameTo(File(dir, "$clean.m4a"))
        _recordings.value = scan()
    }

    fun release() {
        cancel()
        stopPlayback()
    }

    private fun scan(): List<Recording> =
        (dir.listFiles { f -> f.extension == "m4a" } ?: emptyArray())
            .map { Recording(it, it.lastModified(), durationOf(it)) }
            .sortedByDescending { it.createdAt }

    private fun durationOf(file: File): Long {
        val retriever = android.media.MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            retriever.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
        } catch (e: RuntimeException) {
            0L
        } finally {
            retriever.release()
        }
    }
}
