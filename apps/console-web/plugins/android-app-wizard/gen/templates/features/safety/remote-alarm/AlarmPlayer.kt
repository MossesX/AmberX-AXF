package {{package}}.features.safety.alarm

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * Plays the alarm sound until [stop]. It uses the alarm stream, so it sounds even when the phone
 * is on silent, and can also play on the media stream so a connected car or Bluetooth speaker
 * carries it. The volume it changed is put back afterwards.
 */
class AlarmPlayer(private val context: Context) {
    private val players = mutableListOf<MediaPlayer>()
    private val restore = mutableMapOf<Int, Int>()
    private var vibrator: Vibrator? = null

    val isPlaying: Boolean get() = players.isNotEmpty()

    fun start() {
        if (isPlaying) return
        val audio = context.getSystemService(AudioManager::class.java)
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return
        val routes = buildList {
            add(AudioAttributes.USAGE_ALARM to AudioManager.STREAM_ALARM)
            if (AlarmConfig.PLAY_IN_CAR && audio.isBluetoothA2dpOn) add(AudioAttributes.USAGE_MEDIA to AudioManager.STREAM_MUSIC)
        }
        routes.forEach { (usage, stream) ->
            if (AlarmConfig.FULL_VOLUME) runCatching {
                restore[stream] = audio.getStreamVolume(stream)
                audio.setStreamVolume(stream, audio.getStreamMaxVolume(stream), 0)
            }
            runCatching {
                MediaPlayer().apply {
                    setAudioAttributes(AudioAttributes.Builder().setUsage(usage).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    setDataSource(context, uri)
                    isLooping = true
                    prepare()
                    start()
                }
            }.onSuccess { players += it }
        }
        if (AlarmConfig.VIBRATE) {
            vibrator = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(VibratorManager::class.java).defaultVibrator
            else @Suppress("DEPRECATION") (context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator)
            runCatching { vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 400), 0)) }
        }
    }

    fun stop() {
        players.forEach { runCatching { it.stop() }; it.release() }
        players.clear()
        vibrator?.cancel()
        vibrator = null
        val audio = context.getSystemService(AudioManager::class.java)
        restore.forEach { (stream, volume) -> runCatching { audio.setStreamVolume(stream, volume, 0) } }
        restore.clear()
    }
}
