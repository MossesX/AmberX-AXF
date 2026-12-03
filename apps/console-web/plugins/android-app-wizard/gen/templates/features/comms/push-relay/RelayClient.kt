package {{package}}.features.comms.relay

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable

/**
 * One opaque unit of delivery. The relay routes on [to] / [groupId] and [kind] only;
 * [body] is whatever the sender put there (ciphertext when End-to-end encryption is on).
 */
@Serializable
data class Envelope(
    val id: String,
    val kind: String,
    val from: String,
    val to: String? = null,
    val groupId: String? = null,
    val sentAt: Long,
    val body: String,
)

/** Envelope kinds used by the Communication features. Other features may add their own. */
object EnvelopeKind {
    const val MESSAGE = "msg"
    const val RECEIPT = "receipt"
    const val TYPING = "typing"
    const val VOICE_NOTE = "voice"
    const val SIGNAL = "rtc-signal"
    const val KEY = "key"
}

sealed interface RelayState {
    data object Disconnected : RelayState
    data class Connecting(val attempt: Int) : RelayState
    data object Connected : RelayState
    data class Waiting(val retryInSeconds: Int, val reason: String) : RelayState
}

/**
 * Real-time delivery through the app's relay server.
 *
 * Every Communication feature talks to the network only through this interface, so the
 * transport can be swapped (another relay, a test fake) without touching the screens.
 */
interface RelayClient {
    /** Connection state for status chips and the "Relay connection" data view. */
    val state: StateFlow<RelayState>

    /** Every envelope addressed to this device or to a group it belongs to. */
    val incoming: Flow<Envelope>

    /** Opens the connection for [selfId] and keeps it open until [disconnect]. Safe to call twice. */
    fun connect(selfId: String)

    fun disconnect()

    /**
     * Queues [envelope] for delivery. Returns false only when the outbox is full;
     * envelopes sent while offline are flushed after the next reconnect.
     */
    fun send(envelope: Envelope): Boolean

    /** Joins [groupId] so its envelopes are routed here. The relay enforces the group size limit. */
    fun joinGroup(groupId: String)

    fun leaveGroup(groupId: String)
}
