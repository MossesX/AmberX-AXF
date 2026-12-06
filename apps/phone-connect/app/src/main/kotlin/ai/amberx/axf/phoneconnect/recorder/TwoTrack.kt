package ai.amberx.axf.phoneconnect.recorder

/**
 * The "Record my mic too" mix of the audio output recorder (port of AmberX's TwoTrack): one stereo stream on one
 * timeline, left = the owner's mic, right = phone playback. Each source fills its own [Ring]; the pump takes blocks on
 * one source's clock (the mic's while it delivers, playback's otherwise), pads the other side with silence and drops
 * its backlog past [MAX_LAG_FRAMES] so the two sides never drift apart.
 */
object TwoTrack {
    const val RATE = 48_000
    const val BLOCK = 2048
    const val MAX_LAG_FRAMES = RATE / 2
    const val RING_FRAMES = RATE * 2
    const val LEFT = "mic"
    const val RIGHT = "playback"

    class Ring(frames: Int) {
        private val buf = ShortArray(maxOf(1, frames))
        private var head = 0
        private var size = 0
        private val lock = Object()

        fun write(src: ShortArray, n: Int) = synchronized(lock) {
            for (i in 0 until n) {
                if (size == buf.size) { head = (head + 1) % buf.size; size-- }
                buf[(head + size) % buf.size] = src[i]
                size++
            }
            lock.notifyAll()
        }

        fun read(dst: ShortArray, n: Int): Int = synchronized(lock) {
            val k = minOf(n, size)
            for (i in 0 until k) dst[i] = buf[(head + i) % buf.size]
            head = (head + k) % buf.size
            size -= k
            k
        }

        fun trimTo(keep: Int) = synchronized(lock) {
            val drop = maxOf(0, size - maxOf(0, keep))
            head = (head + drop) % buf.size
            size -= drop
        }

        /** Waits up to [ms] for [n] frames; false on timeout (the caller re-checks whether the source is still alive). */
        fun await(n: Int, ms: Long): Boolean = synchronized(lock) {
            val until = System.currentTimeMillis() + ms
            while (size < n) {
                val left = until - System.currentTimeMillis()
                if (left <= 0) return false
                lock.wait(left)
            }
            true
        }
    }

    /** One block of [frames] stereo frames into [out] (16-bit little-endian, L = mic, R = playback); returns bytes written. */
    fun mixBlock(mic: Ring, playback: Ring, micClock: Boolean, frames: Int, micBuf: ShortArray, playBuf: ShortArray, out: ByteArray): Int {
        val clock = if (micClock) mic else playback
        val other = if (micClock) playback else mic
        val cb = if (micClock) micBuf else playBuf
        val ob = if (micClock) playBuf else micBuf
        val got = clock.read(cb, frames)
        for (i in got until frames) cb[i] = 0
        other.trimTo(MAX_LAG_FRAMES + frames)
        val o = other.read(ob, frames)
        for (i in o until frames) ob[i] = 0
        for (i in 0 until frames) {
            val at = i * 4
            val l = micBuf[i].toInt(); val r = playBuf[i].toInt()
            out[at] = l.toByte(); out[at + 1] = (l shr 8).toByte()
            out[at + 2] = r.toByte(); out[at + 3] = (r shr 8).toByte()
        }
        return frames * 4
    }
}
