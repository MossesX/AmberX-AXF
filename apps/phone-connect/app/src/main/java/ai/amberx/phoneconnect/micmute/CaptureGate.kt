package ai.amberx.phoneconnect.micmute

import java.util.concurrent.CopyOnWriteArraySet

/**
 * The app's own capture sessions (for example the recorder's "Record my mic too" track) register here so the mic
 * mute reaches them too: while muted they write silence for the microphone track and keep every playback / media
 * track untouched. A session reads [muted] when it starts and gets [Listener.onMicMute] on every change.
 */
object CaptureGate {
    fun interface Listener {
        fun onMicMute(muted: Boolean)
    }

    private val listeners = CopyOnWriteArraySet<Listener>()

    @Volatile
    var muted: Boolean = false
        private set

    fun register(listener: Listener) {
        listeners.add(listener)
        listener.onMicMute(muted)
    }

    fun unregister(listener: Listener) {
        listeners.remove(listener)
    }

    internal fun set(value: Boolean) {
        muted = value
        listeners.forEach { runCatching { it.onMicMute(value) } }
    }
}
