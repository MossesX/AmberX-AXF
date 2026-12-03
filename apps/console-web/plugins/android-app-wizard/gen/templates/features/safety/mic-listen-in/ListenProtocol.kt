package {{package}}.features.safety.listen

/** Message types on the safety channel for Listen in. */
object ListenProtocol {
    const val REQUEST = "listen.request"
    const val STARTED = "listen.started"
    const val DECLINED = "listen.declined"
    const val AUDIO = "listen.audio"
    const val STOP = "listen.stop"
    const val ENDED = "listen.ended"

    const val FIELD_REASON = "reason"
    const val FIELD_PCM = "pcm"
    const val FIELD_SEQ = "seq"

    /** 100 ms of 16-bit mono audio per message. */
    fun frameBytes(sampleRate: Int): Int = sampleRate / 10 * 2
}

/** Everything that must be true before the microphone opens. Checked at the start and again while running. */
data class ListenChecks(
    val fromLinkedParent: Boolean,
    val consented: Boolean,
    val noticeVisible: Boolean,
    val microphoneGranted: Boolean,
    val endToEnd: Boolean,
    val alreadyListening: Boolean = false,
)

object ListenRules {
    /** Null when listening may start; otherwise the reason it may not, in words the parent can read. */
    fun refusal(checks: ListenChecks): String? = when {
        !checks.fromLinkedParent -> "Only a linked parent can ask to listen."
        !checks.consented -> "The family has not agreed to listening on this phone."
        !checks.endToEnd -> "End-to-end encryption is not active, so audio is not sent."
        !checks.noticeVisible -> "Notifications are off on that phone, so it cannot show that someone is listening."
        !checks.microphoneGranted -> "The microphone permission is off on that phone."
        checks.alreadyListening -> "Someone is already listening."
        else -> null
    }

    /** Auto start is only used while the app is open; Android does not let a hidden app open the microphone. */
    fun shouldAsk(startMode: String, appVisible: Boolean): Boolean = startMode != "auto" || !appVisible

    fun timeLimitReached(startedAt: Long, now: Long, maxMinutes: Int): Boolean = now - startedAt >= maxMinutes * 60_000L
}
